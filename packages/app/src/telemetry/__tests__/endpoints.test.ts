import {
  hasSignalPath,
  resolveEndpoints,
  resolveUrl,
  signalUrl,
} from '@/telemetry/endpoints';

describe('collector endpoints', () => {
  it.each([
    ['https://c.example:4318', 'https://c.example:4318/v1/traces'],
    ['https://c.example:4318/', 'https://c.example:4318/v1/traces'],
    ['https://c.example/otel', 'https://c.example/otel/v1/traces'],
    ['https://c.example/otel/v1/logs', 'https://c.example/otel/v1/traces'],
    ['https://c.example/v1/traces//', 'https://c.example/v1/traces'],
  ])('builds the traces URL from %s', (endpoint, expected) => {
    expect(signalUrl(endpoint, 'traces')).toBe(expected);
  });

  it('resolves a relative proxy path against the page', () => {
    expect(resolveEndpoints({ endpoint: '/otel' }).logs).toBe(
      `${location.origin}/otel/v1/logs`,
    );
  });

  it.each([undefined, '', '   ', 'ftp://c.example', 'http://[bad'])(
    'rejects %p',
    value => {
      expect(resolveUrl(value)).toBeUndefined();
      expect(resolveEndpoints({ endpoint: value })).toEqual({
        traces: undefined,
        logs: undefined,
      });
    },
  );

  it('drops the fragment', () => {
    expect(resolveUrl('https://c.example/v1/logs#x')).toBe(
      'https://c.example/v1/logs',
    );
  });

  it('lets per-signal URLs win and use them as given', () => {
    expect(
      resolveEndpoints({
        endpoint: 'https://base.example',
        tracesEndpoint: 'https://t.example/custom',
        logsEndpoint: '',
      }),
    ).toEqual({
      traces: 'https://t.example/custom',
      logs: 'https://base.example/v1/logs',
    });
  });

  it('detects an endpoint that already names a signal', () => {
    expect(hasSignalPath('https://c.example/v1/logs')).toBe(true);
    expect(hasSignalPath('https://c.example/otel')).toBe(false);
  });
});
