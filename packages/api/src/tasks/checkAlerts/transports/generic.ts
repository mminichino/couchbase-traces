import { objectHash } from '@couchbase-traces/common-utils/dist/core/utils';
import {
  getDefaultWebhookBody,
  WebhookService,
  WebhookTemplateVariable,
} from '@couchbase-traces/common-utils/dist/types';
import crypto from 'crypto';
import Handlebars from 'handlebars';
import _ from 'lodash';
import { performance } from 'perf_hooks';
import { serializeError } from 'serialize-error';
import { Agent, fetch } from 'undici';

import type { IWebhook } from '@/metadata/schemas/webhook';
import {
  WebhookRedirectError,
  WebhookResponseError,
} from '@/tasks/checkAlerts/errors';
import type {
  Message,
  WebhookChannel,
} from '@/tasks/checkAlerts/transports/types';
import { escapeJsonString } from '@/tasks/util';
import { getCounter, getHistogram } from '@/utils/instrumentation';
import logger from '@/utils/logger';
import { withRetry } from '@/utils/retry';
import {
  validateWebhookUrl,
  webhookLookup,
  WebhookUrlValidationError,
} from '@/utils/validators';

const webhookDispatcher = new Agent({ connect: { lookup: webhookLookup } });

// Webhook delivery is the last (and most failure-prone) hop of an alert. It
// happens in the background task, so failures only show up in logs today.
// `service` and `outcome` are bounded enums (see agent_docs/observability.md).
export const webhookDeliveryCounter = getCounter(
  'cbt.alerts.webhook_deliveries',
  {
    description:
      'Count of alert webhook delivery attempts, labeled by service (slack, generic, incidentio) and outcome (success, error).',
  },
);
export const webhookDeliveryDuration = getHistogram(
  'cbt.alerts.webhook_delivery.duration_ms',
  {
    description:
      'Duration of an alert webhook delivery attempt, labeled by service.',
    unit: 'ms',
  },
);

export const logBlockedWebhookDelivery = (
  error: unknown,
  webhook: IWebhook,
) => {
  if (error instanceof WebhookUrlValidationError) {
    logger.warn(
      {
        error: serializeError(error),
        webhook: {
          id: webhook._id.toString(),
          team: webhook.team.toString(),
        },
      },
      'Blocked alert webhook delivery',
    );
  }
};

// Renders a Unix-ms timestamp as an ISO-8601 string, or '' if it isn't a valid
// time (so a template slot never becomes the literal "Invalid Date").
const toIsoTimestamp = (t: number): string => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
};

/**
 * The variable set exposed to user-editable webhook body templates. Strings
 * are JSON-escaped; numbers are emitted raw for unquoted JSON slots.
 * `startTime`/`endTime` are raw Unix ms; `startTimeISO`/`endTimeISO` are ISO
 * strings for human-readable time ranges. The enriched variables (status,
 * comparator, sourceQuery, …) enable routing/dedup in receivers without
 * parsing the message body.
 */
// `satisfies` rather than a return type, so callers keep the precise value
// types while the published variable list stays enforced in both directions: a
// name added there must be built here, and one built here must be published.
export const buildWebhookTemplateVariables = (message: Message) =>
  ({
    body: escapeJsonString(message.body),
    endTime: message.endTime,
    endTimeISO: escapeJsonString(toIsoTimestamp(message.endTime)),
    eventId: message.eventId,
    link: escapeJsonString(message.cbtLink),
    startTime: message.startTime,
    startTimeISO: escapeJsonString(toIsoTimestamp(message.startTime)),
    state: message.state,
    title: escapeJsonString(message.title),
    alertId: escapeJsonString(message.alertId ?? ''),
    alertType: escapeJsonString(message.alertType ?? ''),
    comparator: escapeJsonString(message.comparator ?? ''),
    groupKey: escapeJsonString(message.groupKey ?? ''),
    var: _.mapValues(message.groupValues ?? {}, v => escapeJsonString(v)),
    note: escapeJsonString(message.note ?? ''),
    sourceQuery: escapeJsonString(message.sourceQuery ?? ''),
    status: escapeJsonString(message.status ?? ''),
    // An array so `{{tags}}` renders comma-joined and `{{#each tags}}` works.
    tags: (message.tags ?? []).map(escapeJsonString),
    teamId: escapeJsonString(message.teamId ?? ''),
    threshold: message.threshold,
    thresholdMax: message.thresholdMax,
    value: message.value,
  }) satisfies Record<
    WebhookTemplateVariable,
    string | number | undefined | string[] | Record<string, string>
  >;

/**
 * Creates a Handlebars instance with common helpers registered.
 * Use this to ensure consistent helper availability across all template rendering.
 */
export const createHandlebarsWithHelpers = () => {
  const hb = Handlebars.create();
  // Register eq helper for conditional checks (e.g., {{#if (eq state "ALERT")}})
  hb.registerHelper('eq', (a, b) => a === b);
  return hb;
};

/**
 * Bounds a single attempt so a black-holed receiver releases its socket. Read
 * lazily, not as a module const, so integration tests can override per suite.
 *
 * Wired into the `fetch()` call below as an `AbortSignal.timeout()`. No caller
 * supplies a signal today -- `deliverNotification` only passes `{ group }` --
 * so the `AbortSignal.any()` combination is dead in practice. The `signal`
 * parameter (see `ChannelTransport`) stays for a future queued dispatcher that
 * needs to cancel in-flight deliveries, e.g. on shutdown.
 */
export const getWebhookFetchTimeoutMs = () => {
  const parsed = Number(process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30_000;
};

export const handleSendGenericWebhook = async (
  channel: WebhookChannel,
  message: Message,
  signal?: AbortSignal,
) => {
  const webhook = channel.channel;
  const startedAt = performance.now();
  // webhook.service is an enum, so it is safe as a low-cardinality label.
  const service = webhook.service ?? WebhookService.Generic;
  try {
    await sendGenericWebhook(webhook, message, signal);
    webhookDeliveryCounter.add(1, { service, outcome: 'success' });
  } catch (e) {
    logBlockedWebhookDelivery(e, webhook);
    webhookDeliveryCounter.add(1, { service, outcome: 'error' });
    throw e;
  } finally {
    webhookDeliveryDuration.record(performance.now() - startedAt, { service });
  }
};

export const WEBHOOK_SIGNATURE_HEADER = 'X-CBT-Signature';

/**
 * Builds the `X-CBT-Signature` header (`t=<unix_sec>,v1=<hex>[,v1=<prevHex>]`)
 * by computing HMAC-SHA256 over `<unix_sec>.<rawBody>`.
 */
export function computeWebhookSignatureHeader(
  rawBody: string,
  secret: string,
  previousSecret?: string,
  timestampSec: number = Math.floor(Date.now() / 1000),
): string {
  const signedPayload = `${timestampSec}.${rawBody}`;
  const primary = crypto
    .createHmac('sha256', secret)
    .update(signedPayload, 'utf8')
    .digest('hex');
  const parts = [`t=${timestampSec}`, `v1=${primary}`];
  if (previousSecret != null && previousSecret.length > 0) {
    const rotated = crypto
      .createHmac('sha256', previousSecret)
      .update(signedPayload, 'utf8')
      .digest('hex');
    parts.push(`v1=${rotated}`);
  }
  return parts.join(',');
}

/**
 * Verifies an `X-CBT-Signature` header against one or more candidate secrets
 * using constant-time comparison and a bounded replay window.
 */
export function verifyWebhookSignatureHeader({
  header,
  rawBody,
  secret,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
}: {
  header: string;
  rawBody: string;
  secret: string;
  toleranceSec?: number;
  nowSec?: number;
}): boolean {
  if (!header || !secret) return false;
  let timestampSec: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') {
      const parsed = Number(val);
      if (Number.isInteger(parsed) && parsed > 0) {
        timestampSec = parsed;
      }
    } else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }
  if (timestampSec == null || signatures.length === 0) return false;
  if (toleranceSec >= 0 && Math.abs(nowSec - timestampSec) > toleranceSec) {
    return false;
  }
  const expectedBuf = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest();
  return signatures.some(sigHex => {
    const candidateBuf = Buffer.from(sigHex, 'hex');
    return (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    );
  });
}

// Stored headers are validated as strings on read. The narrowing stays so a
// stray non-string value is dropped rather than sent as `[object Object]`.
const toStringHeaderRecord = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== 'object') {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
};

const sendGenericWebhook = async (
  webhook: IWebhook,
  message: Message,
  signal?: AbortSignal,
) => {
  validateWebhookUrl(webhook);

  let url: string;
  // user input of queryParams is disabled on the frontend for now
  if (webhook.queryParams) {
    // user may have included params in both the url and the query params
    // so they should be merged
    const tmpURL = new URL(webhook.url);
    for (const [key, value] of Object.entries(webhook.queryParams)) {
      tmpURL.searchParams.append(key, value);
    }

    url = tmpURL.toString();
  } else {
    // if there are no query params given, just use the url
    url = webhook.url;
  }

  // Strip any case-insensitive X-CBT-Signature entry from custom headers so a
  // user header cannot spoof or collide with the server-computed HMAC header.
  const customHeaders = Object.fromEntries(
    Object.entries(toStringHeaderRecord(webhook.headers)).filter(
      ([k]) => k.toLowerCase() !== WEBHOOK_SIGNATURE_HEADER.toLowerCase(),
    ),
  );

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json', // default, will be overwritten if user has set otherwise
    ...customHeaders,
    // Stable per-alert key for receivers that honour Idempotency-Key; delivery is at-least-once.
    'Idempotency-Key': objectHash({
      eventId: message.eventId,
      startTime: message.startTime,
      endTime: message.endTime,
      state: message.state,
    }),
  };
  // BODY
  let body = '';
  try {
    const handlebars = createHandlebarsWithHelpers();

    // Handlebars.compile throws on undefined; the API/MCP create paths allow an
    // absent body (the UI form applies the same default). An explicit "" is
    // honored. The default is per service: incident.io rejects the generic
    // {"text": ...} payload.
    const bodyTemplate =
      webhook.body == null
        ? getDefaultWebhookBody(webhook.service ?? WebhookService.Generic)
        : webhook.body;

    body = handlebars.compile(bodyTemplate, {
      noEscape: true,
    })(buildWebhookTemplateVariables(message));
  } catch (e) {
    logger.error(
      {
        error: serializeError(e),
      },
      'Failed to compile generic webhook body',
    );
    throw new Error('Failed to build webhook request body', { cause: e });
  }

  try {
    await withRetry(async () => {
      // Created fresh inside the retried callback: a signal built once outside
      // withRetry would already be aborted by the time a later attempt runs,
      // failing every retry after the first timeout instead of bounding each
      // attempt independently.
      const attemptSignal = signal
        ? AbortSignal.any([
            signal,
            AbortSignal.timeout(getWebhookFetchTimeoutMs()),
          ])
        : AbortSignal.timeout(getWebhookFetchTimeoutMs());

      const headers: Record<string, string> =
        webhook.secret != null && webhook.secret.length > 0
          ? {
              ...baseHeaders,
              [WEBHOOK_SIGNATURE_HEADER]: computeWebhookSignatureHeader(
                body,
                webhook.secret,
                webhook.previousSecret,
              ),
            }
          : baseHeaders;

      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers,
        body,
        signal: attemptSignal,
        dispatcher: webhookDispatcher,
      }).catch(e => {
        // Surface a connect-time block as the validation error (a 400), not "fetch failed".
        for (let c = e; c; c = c.cause) {
          if (c instanceof WebhookUrlValidationError) throw c;
        }
        throw e;
      });

      // Disallow redirects to avoid redirect-based SSRF.
      if (res.status >= 300 && res.status < 400) {
        logger.error(
          { webhookId: webhook._id.toString(), teamId: webhook.team },
          'Webhook request was redirected, which is not allowed',
        );
        throw new WebhookRedirectError(res.status);
      }

      if (!res.ok) {
        const errorText = await res.text();
        throw new WebhookResponseError(errorText, res.status);
      }

      return res;
    });
  } catch (e) {
    logger.error(
      {
        error: serializeError(e),
      },
      'Failed to send generic webhook message',
    );
    // rethrow so that it can be recorded in alert errors
    throw e;
  }
};
