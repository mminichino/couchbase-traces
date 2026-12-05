import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('@couchbase-traces/reporter');

export const rendersCounter = meter.createCounter(
  'cbt.reporter.renders.total',
  {
    description: 'Total dashboard PDF/PNG render attempts by outcome and type.',
  },
);

export const renderDurationHistogram = meter.createHistogram(
  'cbt.reporter.render.duration_ms',
  {
    description: 'End-to-end Chromium render duration in milliseconds.',
    unit: 'ms',
  },
);

export const blockedRequestsCounter = meter.createCounter(
  'cbt.reporter.blocked_requests.total',
  {
    description:
      'Outbound network requests aborted by the Chromium SSRF origin guard.',
  },
);

export const browserRecyclesCounter = meter.createCounter(
  'cbt.reporter.browser_recycles.total',
  {
    description: 'Chromium browser process recycles completed.',
  },
);
