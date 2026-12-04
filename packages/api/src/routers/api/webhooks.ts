import type {
  WebhookApiData,
  WebhookCreateApiResponse,
  WebhooksApiResponse,
  WebhookTestApiResponse,
  WebhookUpdateApiResponse,
} from '@couchbase-traces/common-utils/dist/types';
import { AlertThresholdType } from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import ms from 'ms';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import { FRONTEND_URL } from '@/config';
import { createWebhook, deleteWebhook } from '@/controllers/webhook';
import { getMetadataStore } from '@/metadata';
import { isValidId } from '@/metadata/ids';
import { AlertSource, AlertState } from '@/metadata/schemas/alert';
import { type IWebhook, WebhookService } from '@/metadata/schemas/webhook';
import {
  ALERT_STATUS_BY_STATE,
  ALERT_TYPE_BY_SOURCE,
  COMPARATOR_BY_THRESHOLD_TYPE,
} from '@/tasks/checkAlerts/template';
import {
  handleSendGenericWebhook,
  handleSendSlackWebhook,
} from '@/tasks/checkAlerts/transports';
import type { Message } from '@/tasks/checkAlerts/transports/types';
import { isDuplicateKeyError } from '@/utils/errors';
import {
  isWebhookValidationError,
  validateWebhookConfig,
} from '@/utils/validators';
import {
  webhookHeaderNameSchema,
  webhookHeaderValueSchema,
  webhookQueryParamKeySchema,
  webhookQueryParamValueSchema,
  webhookSecretValueSchema,
} from '@/utils/zod';

const router = express.Router();

// -- Redaction protocol --
// API responses replace sensitive values with a sentinel so clients can see
// which fields are configured without exposing the real secrets.
//   URL  →  <origin>/****          (hides path that may embed tokens)
//   header / queryParam values  →  ****   (keys are preserved)
// On PUT and POST /test the server recognises these sentinels and resolves
// them back to the stored values.  The assumption is that literal "****" is
// never a legitimate secret value.
const REDACTED_VALUE = '****';

const maskUrl = (url?: string): string | undefined => {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}/${REDACTED_VALUE}`;
  } catch {
    return REDACTED_VALUE;
  }
};

const redactMapValues = (
  map?: Record<string, string>,
): Record<string, string> | undefined => {
  if (!map || Object.keys(map).length === 0) return map;
  return Object.fromEntries(Object.keys(map).map(key => [key, REDACTED_VALUE]));
};

const redactSecret = (secret?: string): string | undefined =>
  secret != null && secret.length > 0 ? REDACTED_VALUE : undefined;

const sanitizeWebhook = (webhook: WebhookApiData): WebhookApiData => ({
  ...webhook,
  url: maskUrl(webhook.url),
  headers: redactMapValues(webhook.headers),
  queryParams: redactMapValues(webhook.queryParams),
  secret: redactSecret(webhook.secret),
  previousSecret: redactSecret(webhook.previousSecret),
});

const isMaskedUrl = (url: string, existingUrl?: string): boolean =>
  !!existingUrl && url === maskUrl(existingUrl);

type WebhookPlain = Pick<
  WebhookApiData,
  'url' | 'headers' | 'queryParams' | 'service' | 'secret' | 'previousSecret'
>;

const toWebhookPlain = (doc: IWebhook): WebhookPlain => doc;

// `team` and the internal `id` never went out on the wire.
const serializeWebhook = (doc: IWebhook): WebhookApiData => {
  const { team: _team, id: _id, ...data } = doc;
  return {
    ...data,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
};

const mergeRedactedMap = (
  existing: Record<string, string> | undefined,
  incoming: Record<string, string> | undefined,
): Record<string, string> | undefined => {
  if (incoming == null) return existing;
  if (Object.keys(incoming).length === 0) return undefined;

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (value === REDACTED_VALUE) {
      if (existing != null && key in existing) {
        result[key] = existing[key];
      }
    } else {
      result[key] = value;
    }
  }
  // When result is empty because all incoming keys were orphaned redacted
  // values (key sent as **** but doesn't exist in stored data), preserve
  // existing entries rather than wiping via $unset. Only an explicit empty
  // object ({}) — caught above — should clear everything.
  return Object.keys(result).length > 0 ? result : existing;
};

const mapHasRedactedValues = (map?: Record<string, string>): boolean =>
  map != null && Object.values(map).some(v => v === REDACTED_VALUE);

const emptyToUndefined = (
  map?: Record<string, string>,
): Record<string, string> | undefined =>
  map && Object.keys(map).length > 0 ? map : undefined;

const resolveRedactedSecret = (
  existing: string | undefined,
  incoming: string | undefined,
  urlChanged: boolean,
): string | undefined => {
  if (urlChanged) {
    return incoming != null && incoming.length > 0 ? incoming : undefined;
  }
  if (incoming === REDACTED_VALUE) {
    return existing;
  }
  return incoming != null && incoming.length > 0 ? incoming : undefined;
};

const handleWebhookValidationError = (
  err: unknown,
  res: express.Response,
): boolean => {
  if (!isWebhookValidationError(err)) return false;
  res.status(400).json({ message: err.message });
  return true;
};

router.get(
  '/',
  validateRequest({
    query: z.object({
      service: z.union([
        z.nativeEnum(WebhookService),
        z.nativeEnum(WebhookService).array(),
      ]),
    }),
  }),
  async (req, res: express.Response<WebhooksApiResponse>, next) => {
    try {
      const teamId = req.user?.team;
      if (teamId == null) {
        return res.sendStatus(403);
      }
      const { service } = req.query;
      const webhooks = await getMetadataStore().webhooks.listByService(
        teamId.toString(),
        service,
      );
      res.json({
        data: webhooks.map(w => sanitizeWebhook(serializeWebhook(w))),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/',
  validateRequest({
    body: z.object({
      body: z.string().optional(),
      description: z.string().optional(),
      titleEmoji: z.boolean().optional(),
      headers: z
        .record(webhookHeaderNameSchema, webhookHeaderValueSchema)
        .optional(),
      name: z.string(),
      queryParams: z
        .record(webhookQueryParamKeySchema, webhookQueryParamValueSchema)
        .optional(),
      secret: webhookSecretValueSchema.optional(),
      previousSecret: webhookSecretValueSchema.optional(),
      service: z.nativeEnum(WebhookService),
      url: z.string().url(),
    }),
  }),
  async (
    req,
    res: express.Response<WebhookCreateApiResponse | { message: string }>,
    next,
  ) => {
    try {
      const teamId = req.user?.team;
      if (teamId == null) {
        return res.sendStatus(403);
      }
      const {
        name,
        service,
        url,
        description,
        titleEmoji,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
      } = req.body;
      if (secret === REDACTED_VALUE || previousSecret === REDACTED_VALUE) {
        return res.status(400).json({
          message: 'Webhook signing secret cannot be the masked placeholder',
        });
      }
      // The unique index is on (team, service, name), so the pre-flight check
      // must query the same fields — otherwise a name+service collision slips
      // past this guard and surfaces as an uncaught duplicate-key 500 below.
      if (
        await getMetadataStore().webhooks.findByName(
          teamId.toString(),
          service,
          name,
        )
      ) {
        return res.status(400).json({
          message: 'Webhook already exists',
        });
      }
      const webhook = await createWebhook(teamId, {
        name,
        service,
        url,
        description,
        titleEmoji,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
      });
      res.json({
        data: sanitizeWebhook(serializeWebhook(webhook)),
      });
    } catch (err) {
      if (handleWebhookValidationError(err, res)) return;
      // Backstop the pre-flight check against a concurrent create racing on the
      // same (team, service, name): the unique index rejects it as a duplicate.
      if (isDuplicateKeyError(err)) {
        return res.status(400).json({ message: 'Webhook already exists' });
      }
      next(err);
    }
  },
);

router.put(
  '/:id',
  validateRequest({
    params: z.object({
      id: z.string().refine(val => isValidId(val)),
    }),
    body: z.object({
      body: z.string().optional(),
      description: z.string().optional(),
      titleEmoji: z.boolean().optional(),
      headers: z
        .record(webhookHeaderNameSchema, webhookHeaderValueSchema)
        .optional(),
      name: z.string(),
      queryParams: z
        .record(webhookQueryParamKeySchema, webhookQueryParamValueSchema)
        .optional(),
      secret: webhookSecretValueSchema.optional(),
      previousSecret: webhookSecretValueSchema.optional(),
      service: z.nativeEnum(WebhookService),
      url: z.string().url(),
    }),
  }),
  async (
    req,
    res: express.Response<WebhookUpdateApiResponse | { message: string }>,
    next,
  ) => {
    try {
      const teamId = req.user?.team;
      if (teamId == null) {
        return res.sendStatus(403);
      }
      const {
        name,
        service,
        url,
        description,
        titleEmoji,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
      } = req.body;
      const { id } = req.params;

      const existingWebhook = await getMetadataStore().webhooks.get(
        teamId.toString(),
        id,
      );
      if (!existingWebhook) {
        return res.status(404).json({
          message: 'Webhook not found',
        });
      }

      const existingPlain = toWebhookPlain(existingWebhook);

      // Resolve masked/redacted fields against stored values
      const resolvedUrl = isMaskedUrl(url, existingPlain.url)
        ? existingPlain.url
        : url;
      const urlChanged = resolvedUrl !== existingPlain.url;

      // Prevent secret exfiltration: if the URL is changing, reject any
      // masked header/queryParam/secret values — they would attach stored
      // secrets to the new (potentially attacker-controlled) destination.
      if (
        urlChanged &&
        (mapHasRedactedValues(headers) ||
          mapHasRedactedValues(queryParams) ||
          secret === REDACTED_VALUE ||
          previousSecret === REDACTED_VALUE)
      ) {
        return res.status(400).json({
          message:
            'Cannot preserve masked secrets when changing the webhook URL. Re-enter all secret values.',
        });
      }

      const resolvedSecret = resolveRedactedSecret(
        existingPlain.secret,
        secret,
        urlChanged,
      );
      const resolvedPreviousSecret = resolveRedactedSecret(
        existingPlain.previousSecret,
        previousSecret,
        urlChanged,
      );

      validateWebhookConfig({
        service,
        url: resolvedUrl,
        body,
        secret: resolvedSecret,
        previousSecret: resolvedPreviousSecret,
      });

      // When the URL is changing, use submitted values as-is (no merge).
      // An omitted field becomes undefined → $unset, so stored secrets
      // are never silently carried over to a new destination.
      // Normalize {} → undefined so both branches converge on $unset for empty maps.
      const resolvedHeaders = urlChanged
        ? emptyToUndefined(headers)
        : mergeRedactedMap(existingPlain.headers, headers);
      const resolvedQueryParams = urlChanged
        ? emptyToUndefined(queryParams)
        : mergeRedactedMap(existingPlain.queryParams, queryParams);

      // Match the unique index (team, service, name) so a rename onto an
      // existing (service, name) is caught here rather than as a 500 below.
      const duplicateWebhook = await getMetadataStore().webhooks.findByName(
        teamId.toString(),
        service,
        name,
      );
      if (duplicateWebhook && duplicateWebhook._id !== id.toLowerCase()) {
        return res.status(400).json({
          message: 'A webhook with this service and name already exists',
        });
      }

      // Omitted maps and cleared signing secrets are removed, never carried
      // over (see above). Undefined `description`/`titleEmoji`/`body` leave
      // the stored value alone, as `$set` with undefined always did.
      const unset: ('headers' | 'queryParams' | 'secret' | 'previousSecret')[] =
        [];
      if (resolvedHeaders === undefined) unset.push('headers');
      if (resolvedQueryParams === undefined) unset.push('queryParams');
      if (resolvedSecret === undefined) unset.push('secret');
      if (resolvedPreviousSecret === undefined) unset.push('previousSecret');

      // Conditioned on the stored destination so a concurrent PUT that moves
      // it between read and write is detected (TOCTOU guard).
      const updated = await getMetadataStore().webhooks.update(
        teamId.toString(),
        id,
        {
          set: {
            name,
            service,
            url: resolvedUrl,
            description,
            titleEmoji,
            body,
            headers: resolvedHeaders,
            queryParams: resolvedQueryParams,
            secret: resolvedSecret,
            previousSecret: resolvedPreviousSecret,
          },
          unset,
          ifDestination: {
            url: existingWebhook.url,
            service: existingWebhook.service,
          },
        },
      );

      if (updated.status !== 'ok') {
        return res.status(409).json({
          message: 'Webhook was modified concurrently. Please retry.',
        });
      }

      res.json({
        data: sanitizeWebhook(serializeWebhook(updated.webhook)),
      });
    } catch (err) {
      if (handleWebhookValidationError(err, res)) return;
      // Backstop the pre-flight check against a concurrent rename racing onto
      // the same (team, service, name): the unique index rejects it.
      if (isDuplicateKeyError(err)) {
        return res.status(400).json({
          message: 'A webhook with this service and name already exists',
        });
      }
      next(err);
    }
  },
);

router.delete(
  '/:id',
  validateRequest({
    params: z.object({
      id: z.string().refine(val => isValidId(val)),
    }),
  }),
  async (req, res, next) => {
    try {
      const teamId = req.user?.team;
      if (teamId == null) {
        return res.sendStatus(403);
      }

      const result = await deleteWebhook(teamId, req.params.id);
      if (result.status === 'referenced') {
        return res.status(409).json({
          message: `Cannot delete webhook: ${result.alertCount} alert(s) still reference it. Please update or remove those alerts first.`,
        });
      }
      // Respond 200 even on a missing id, preserving the prior behavior here.
      res.json({});
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/test',
  validateRequest({
    body: z.object({
      body: z.string().optional(),
      headers: z
        .record(webhookHeaderNameSchema, webhookHeaderValueSchema)
        .optional(),
      queryParams: z
        .record(webhookQueryParamKeySchema, webhookQueryParamValueSchema)
        .optional(),
      secret: webhookSecretValueSchema.optional(),
      previousSecret: webhookSecretValueSchema.optional(),
      service: z.nativeEnum(WebhookService),
      url: z.string().url(),
      webhookId: z
        .string()
        .refine(val => isValidId(val))
        .optional(),
    }),
  }),
  async (req, res: express.Response<WebhookTestApiResponse>, next) => {
    try {
      const teamId = req.user?.team;
      if (teamId == null) {
        return res.sendStatus(403);
      }

      const { service, webhookId, body } = req.body;
      let { url, queryParams, headers, secret, previousSecret } = req.body;

      // When testing an existing webhook, resolve masked/redacted values
      // only when the submitted URL still points at the stored destination.
      // This prevents exfiltrating stored secrets to an attacker-controlled URL.
      if (webhookId) {
        const existing = await getMetadataStore().webhooks.get(
          teamId.toString(),
          webhookId,
        );
        if (!existing) {
          return res.status(404).json({ message: 'Webhook not found' });
        }
        const plain = toWebhookPlain(existing);
        const urlMatchesStored =
          url === plain.url || isMaskedUrl(url, plain.url);
        if (urlMatchesStored) {
          url = plain.url ?? url;
          headers = mergeRedactedMap(plain.headers, headers) ?? headers;
          queryParams =
            mergeRedactedMap(plain.queryParams, queryParams) ?? queryParams;
          secret = resolveRedactedSecret(plain.secret, secret, false);
          previousSecret = resolveRedactedSecret(
            plain.previousSecret,
            previousSecret,
            false,
          );
        } else {
          secret = secret && secret !== REDACTED_VALUE ? secret : undefined;
          previousSecret =
            previousSecret && previousSecret !== REDACTED_VALUE
              ? previousSecret
              : undefined;
        }
      } else {
        secret = secret && secret !== REDACTED_VALUE ? secret : undefined;
        previousSecret =
          previousSecret && previousSecret !== REDACTED_VALUE
            ? previousSecret
            : undefined;
      }

      validateWebhookConfig({
        service,
        url,
        body,
        secret,
        previousSecret,
      });

      // Create a temporary webhook object for testing
      const testWebhook: IWebhook = {
        _id: '',
        id: '',
        team: teamId.toString(),
        service,
        name: 'Test webhook',
        url,
        queryParams,
        headers,
        body,
        secret,
        previousSecret,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      // Every field a real firing sends, so a body written against the
      // documented variables renders here exactly as it will in production.
      // The enriched variables especially: `threshold`, `thresholdMax` and
      // `value` are emitted raw, so leaving them unset renders `"value": `
      // and the receiver rejects a template that would have worked.
      // A range comparator is the useful sample — it is the one case where
      // `thresholdMax` is populated.
      const now = Date.now();
      const testMessage: Message = {
        cbtLink: FRONTEND_URL,
        title: 'Test Webhook from Couchbase Traces',
        body: 'This is a test message to verify your webhook configuration is working correctly.',
        startTime: now - ms('5m'),
        endTime: now,
        state: AlertState.ALERT,
        eventId: 'test-event-id',
        alertId: 'test-alert-id',
        status: ALERT_STATUS_BY_STATE[AlertState.ALERT],
        alertType: ALERT_TYPE_BY_SOURCE[AlertSource.SAVED_SEARCH],
        comparator: COMPARATOR_BY_THRESHOLD_TYPE[AlertThresholdType.BETWEEN],
        threshold: 5,
        thresholdMax: 10,
        value: 7,
        groupKey: 'test-group',
        groupValues: { group: 'test-group' },
        sourceQuery: 'SeverityText: "error"',
        teamId: teamId.toString(),
        note: 'Test webhook — no runbook',
        tags: ['test-tag'],
      };

      const testChannel = { type: 'webhook' as const, channel: testWebhook };

      if (service === WebhookService.Slack) {
        await handleSendSlackWebhook(testChannel, testMessage);
      } else if (
        service === WebhookService.Generic ||
        service === WebhookService.IncidentIO
      ) {
        await handleSendGenericWebhook(testChannel, testMessage);
      } else {
        return res.status(400).json({
          message: 'Unsupported webhook service type',
        });
      }

      res.json({
        message: 'Test webhook sent successfully',
      });
    } catch (err) {
      if (handleWebhookValidationError(err, res)) return;
      next(err);
    }
  },
);

export default router;
