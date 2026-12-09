import {
  DEFAULT_INCIDENT_IO_WEBHOOK_BODY,
  WebhookService,
} from '@couchbase-traces/common-utils/dist/types';
import dns from 'dns';

import { newId } from '@/metadata/ids';
import { AlertState } from '@/metadata/schemas/alert';
import {
  buildWebhookTemplateVariables,
  computeWebhookSignatureHeader,
  createHandlebarsWithHelpers,
  getWebhookFetchTimeoutMs,
  handleSendGenericWebhook,
  verifyWebhookSignatureHeader,
  WEBHOOK_SIGNATURE_HEADER,
} from '@/tasks/checkAlerts/transports/generic';
import type { Message } from '@/tasks/checkAlerts/transports/types';
import { WebhookUrlValidationError } from '@/utils/validators';

const message: Message = {
  cbtLink: 'https://example.test/alert',
  title: 'title',
  body: 'body',
  state: AlertState.ALERT,
  startTime: 0,
  endTime: 1,
  eventId: 'evt-1',
};

const webhook: any = {
  _id: newId(),
  team: newId(),
  service: WebhookService.Generic,
  name: 'hanging-receiver',
  url: 'https://webhook.site/hang',
  createdAt: new Date(),
  updatedAt: new Date(),
};

const channel: any = { type: 'webhook', channel: webhook };

describe('getWebhookFetchTimeoutMs', () => {
  const originalEnv = process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS;

  afterEach(() => {
    process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS = originalEnv;
  });

  it('defaults to 30s when unset', () => {
    delete process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS;
    expect(getWebhookFetchTimeoutMs()).toBe(30_000);
  });

  it('defaults to 30s when the env var is not a positive number', () => {
    process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS = 'not-a-number';
    expect(getWebhookFetchTimeoutMs()).toBe(30_000);
  });

  it('reads the configured override', () => {
    process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS = '5000';
    expect(getWebhookFetchTimeoutMs()).toBe(5000);
  });
});

describe('handleSendGenericWebhook — per-attempt timeout', () => {
  const originalFetch = global.fetch;
  const originalEnv = process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS;

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS = originalEnv;
  });

  it('aborts a receiver that accepts the connection and never responds', async () => {
    process.env.ALERT_NOTIFICATION_FETCH_TIMEOUT_MS = '50';

    // Real fetch implementations reject once the passed-in `signal` fires;
    // a mock that just returns a promise that never settles would pass
    // this test even if the send path never wired up a signal at all. This
    // mock only rejects via the signal, so the test actually proves the
    // code passes an AbortSignal that gets triggered by the timeout.
    const fetchMock: any = jest.fn(
      (_url: string, init: any) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal.reason);
          });
        }),
    );
    global.fetch = fetchMock;

    await expect(handleSendGenericWebhook(channel, message)).rejects.toThrow();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 2000); // short test-level timeout: a regression here should fail fast, not stall on Jest's default 30s
});

describe('handleSendGenericWebhook — DNS resolution', () => {
  afterEach(() => jest.restoreAllMocks());

  it('blocks a public hostname that resolves to loopback, without retrying', async () => {
    // The real undici fetch + Agent pair that production uses.
    jest
      .mocked(global.fetch)
      .mockImplementationOnce(jest.requireActual('undici').fetch);
    const lookupSpy = jest
      .spyOn(dns, 'lookup')
      .mockImplementation((...args: any[]) =>
        args[2](null, [{ address: '127.0.0.1', family: 4 }]),
      );
    const loopbackChannel: any = {
      type: 'webhook',
      channel: { ...webhook, url: 'http://127-0-0-1.nip.io/' },
    };

    await expect(
      handleSendGenericWebhook(loopbackChannel, message),
    ).rejects.toThrow(WebhookUrlValidationError);
    expect(lookupSpy).toHaveBeenCalledTimes(1);
  }, 2000);

  it('unwraps a block nested deeper in the cause chain, without retrying', async () => {
    const blocked = new WebhookUrlValidationError('blocked');
    jest
      .mocked(global.fetch)
      .mockClear()
      .mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: new Error('connect failed', { cause: blocked }),
        }),
      );

    await expect(handleSendGenericWebhook(channel, message)).rejects.toBe(
      blocked,
    );
    expect(global.fetch).toHaveBeenCalledTimes(1);
  }, 2000);
});

describe('buildWebhookTemplateVariables', () => {
  it('exposes the enriched variables alongside the original set', () => {
    const vars = buildWebhookTemplateVariables({
      ...message,
      startTime: 1700000000000,
      endTime: 1700000300000,
      alertId: 'alert-1',
      status: 'firing',
      alertType: 'search',
      comparator: 'between',
      threshold: 5,
      thresholdMax: 10,
      value: 42,
      groupKey: 'checkout',
      sourceQuery: 'Body: "error"',
      teamId: 'team-1',
      note: 'Runbook: https://wiki.example/runbook',
    });

    expect(vars).toMatchObject({
      eventId: 'evt-1',
      state: AlertState.ALERT,
      alertId: 'alert-1',
      status: 'firing',
      alertType: 'search',
      comparator: 'between',
      threshold: 5,
      thresholdMax: 10,
      value: 42,
      groupKey: 'checkout',
      teamId: 'team-1',
      startTimeISO: new Date(1700000000000).toISOString(),
      endTimeISO: new Date(1700000300000).toISOString(),
    });
    // Strings destined for JSON template slots are escaped.
    expect(vars.sourceQuery).toBe('Body: \\"error\\"');
  });

  it('exposes group-by values as JSON-escaped var.<column> entries', () => {
    const vars = buildWebhookTemplateVariables({
      ...message,
      groupValues: { customer_id: 'acme "eu"' },
    });
    const rendered = createHandlebarsWithHelpers().compile(
      '{"summary": "{{var.customer_id}} has an elevated error rate"}',
      { noEscape: true },
    )(vars);
    expect(JSON.parse(rendered).summary).toBe(
      'acme "eu" has an elevated error rate',
    );
    expect(buildWebhookTemplateVariables(message).var).toEqual({});
  });

  it('exposes tags as a comma-joined string and as a JSON-escaped list', () => {
    const vars = buildWebhookTemplateVariables({
      ...message,
      tags: ['team-payments', 'say "hi"'],
    });
    const render = (template: string) =>
      JSON.parse(
        createHandlebarsWithHelpers().compile(template, { noEscape: true })(
          vars,
        ),
      );

    expect(render('{"tags": "{{tags}}"}').tags).toBe('team-payments,say "hi"');
    // The array form published in docs/content/use/alert-webhook-template-variables.md.
    expect(
      render(
        '{"tags": [{{#each tags}}"{{this}}"{{#unless @last}}, {{/unless}}{{/each}}]}',
      ).tags,
    ).toEqual(['team-payments', 'say "hi"']);
  });

  it('renders enriched fields as empty strings (never "undefined") when absent', () => {
    const vars = buildWebhookTemplateVariables(message);
    expect(vars.alertId).toBe('');
    expect(vars.status).toBe('');
    expect(vars.note).toBe('');
    expect(vars.tags).toEqual([]);
    expect(vars.startTimeISO).toBe(new Date(0).toISOString());
    // A raw number renders as an empty slot when absent, not "undefined".
    expect(vars.thresholdMax).toBeUndefined();
  });
});

// The guard published in docs/content/use/alert-webhook-template-variables.md is the only
// way a receiver can put an optional number in an unquoted JSON slot, so a
// change to the helper set that breaks it would break every template using it.
describe('the documented guard for an optional numeric variable', () => {
  const render = (thresholdMax?: number) =>
    createHandlebarsWithHelpers().compile(
      '{"threshold": {{threshold}}{{#unless (eq thresholdMax undefined)}}, "threshold_max": {{thresholdMax}}{{/unless}}\n}',
      // Same options as sendGenericWebhook: noEscape is load-bearing, because
      // escapeJsonString already emits \" and HTML-escaping would mangle it.
      { noEscape: true },
    )(
      buildWebhookTemplateVariables({ ...message, threshold: 5, thresholdMax }),
    );

  it.each([
    [undefined, { threshold: 5 }],
    [20, { threshold: 5, threshold_max: 20 }],
    // A range bounded at zero is real, and `{{#if}}` would drop it.
    [0, { threshold: 5, threshold_max: 0 }],
  ])('renders valid JSON for thresholdMax=%s', (thresholdMax, expected) => {
    expect(JSON.parse(render(thresholdMax))).toEqual(expected);
  });
});

describe('the default incident.io body', () => {
  const render = (overrides: Partial<Message>) =>
    JSON.parse(
      createHandlebarsWithHelpers().compile(DEFAULT_INCIDENT_IO_WEBHOOK_BODY, {
        noEscape: true,
      })(
        buildWebhookTemplateVariables({
          ...message,
          alertId: 'alert-1',
          status: 'firing',
          comparator: '>=',
          threshold: 5,
          value: 42,
          groupKey: 'checkout',
          ...overrides,
        }),
      ),
    );

  it('sends a stable deduplication key and a status incident.io accepts', () => {
    const firing = render({ state: AlertState.ALERT });
    const resolved = render({ state: AlertState.OK, status: 'resolved' });

    expect(firing.status).toBe('firing');
    expect(resolved.status).toBe('resolved');
    // Only an OK resolves: a state that never reported recovery must not close
    // the incident.
    expect(render({ state: AlertState.INSUFFICIENT_DATA }).status).toBe(
      'firing',
    );
    // The same key on both is what closes the alert incident.io opened.
    expect(resolved.deduplication_key).toBe(firing.deduplication_key);
    expect(firing.deduplication_key).toBe('evt-1');
    expect(firing.metadata).toMatchObject({
      alert_id: 'alert-1',
      couchbase_traces_status: 'firing',
      comparator: '>=',
      threshold: '5',
      value: '42',
      group_key: 'checkout',
    });
    expect(render({ tags: ['team-payments', 'prod'] }).metadata.tags).toBe(
      'team-payments,prod',
    );
  });

  it('stays valid JSON when the alert carries no optional values', () => {
    const rendered = render({
      alertId: undefined,
      status: 'no_data',
      comparator: undefined,
      threshold: undefined,
      value: undefined,
      groupKey: undefined,
    });

    expect(rendered.status).toBe('firing');
    expect(rendered.metadata).toMatchObject({
      couchbase_traces_status: 'no_data',
      threshold_max: '',
      value: '',
      tags: '',
    });
  });
});

describe('a webhook saved without a body', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const sentBody = async (service: WebhookService) => {
    const fetchMock: any = jest.fn(async () => new Response('ok'));
    global.fetch = fetchMock;
    const bodylessChannel: any = {
      type: 'webhook',
      channel: { ...webhook, service, url: 'https://example.test/hook' },
    };
    await handleSendGenericWebhook(bodylessChannel, message);
    return JSON.parse(fetchMock.mock.calls[0][1].body);
  };

  it('falls back to the body its service expects', async () => {
    expect(await sentBody(WebhookService.Generic)).toHaveProperty('text');
    expect(await sentBody(WebhookService.IncidentIO)).toMatchObject({
      title: 'title',
      status: 'firing',
      deduplication_key: 'evt-1',
    });
  });
});

describe('webhook HMAC-SHA256 signing (X-CBT-Signature)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('computes and verifies a primary signature and rejects tampered bodies or stale timestamps', () => {
    const rawBody = '{"status":"firing","value":42}';
    const header = computeWebhookSignatureHeader(
      rawBody,
      'whsec_primary',
      undefined,
      1_700_000_000,
    );
    expect(header).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
    expect(
      verifyWebhookSignatureHeader({
        header,
        rawBody,
        secret: 'whsec_primary',
        nowSec: 1_700_000_120,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignatureHeader({
        header,
        rawBody: '{"status":"firing","value":43}',
        secret: 'whsec_primary',
        nowSec: 1_700_000_120,
      }),
    ).toBe(false);
    expect(
      verifyWebhookSignatureHeader({
        header,
        rawBody,
        secret: 'whsec_wrong',
        nowSec: 1_700_000_120,
      }),
    ).toBe(false);
    expect(
      verifyWebhookSignatureHeader({
        header,
        rawBody,
        secret: 'whsec_primary',
        toleranceSec: 300,
        nowSec: 1_700_000_301,
      }),
    ).toBe(false);
  });

  it('emits two v1 signatures during key rotation so either secret verifies', () => {
    const rawBody = '{"event":"alert"}';
    const header = computeWebhookSignatureHeader(
      rawBody,
      'whsec_new',
      'whsec_old',
      1_700_000_000,
    );
    expect(header).toMatch(/^t=1700000000,v1=[0-9a-f]{64},v1=[0-9a-f]{64}$/);
    expect(
      verifyWebhookSignatureHeader({
        header,
        rawBody,
        secret: 'whsec_new',
        nowSec: 1_700_000_010,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignatureHeader({
        header,
        rawBody,
        secret: 'whsec_old',
        nowSec: 1_700_000_010,
      }),
    ).toBe(true);
  });

  it('attaches X-CBT-Signature when secret is set, strips spoofed custom headers, and omits it when unset', async () => {
    const fetchMock: jest.Mock = jest.fn(async () => new Response('ok'));
    global.fetch = fetchMock as typeof global.fetch;

    await handleSendGenericWebhook(
      {
        type: 'webhook',
        channel: {
          ...webhook,
          url: 'https://example.test/signed',
          headers: { 'x-cbt-signature': 'spoofed' },
          secret: 'whsec_live',
          previousSecret: 'whsec_prev',
        },
      },
      message,
    );

    const signedOpts = fetchMock.mock.calls[0][1];
    expect(WEBHOOK_SIGNATURE_HEADER).toBe('X-CBT-Signature');
    expect(signedOpts.headers).not.toHaveProperty('x-cbt-signature');
    const sigHeader = signedOpts.headers['X-CBT-Signature'];
    expect(
      verifyWebhookSignatureHeader({
        header: sigHeader,
        rawBody: signedOpts.body,
        secret: 'whsec_live',
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignatureHeader({
        header: sigHeader,
        rawBody: signedOpts.body,
        secret: 'whsec_prev',
      }),
    ).toBe(true);

    fetchMock.mockClear();
    await handleSendGenericWebhook(
      {
        type: 'webhook',
        channel: {
          ...webhook,
          url: 'https://example.test/unsigned',
          headers: { 'X-CBT-Signature': 'spoofed' },
        },
      },
      message,
    );
    const unsignedHeaders = fetchMock.mock.calls[0][1].headers;
    expect(unsignedHeaders['X-CBT-Signature']).toBeUndefined();
  });
});
