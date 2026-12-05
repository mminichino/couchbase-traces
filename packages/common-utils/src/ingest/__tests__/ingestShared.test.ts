import {
  canonicalJson,
  contentHash,
  contentKey,
  generateDataApiId,
  spanKey,
} from '@/ingest/keys';
import {
  computeDocumentExpiry,
  parseTtl,
  resolveTtlMs,
  ttlEnvForSourceKind,
  ttlSeconds,
} from '@/ingest/ttl';
import {
  classifyKvWriteError,
  ConcurrencyPool,
  isInvalidKvKey,
  Writer,
} from '@/ingest/writer';
import { SourceKind } from '@/types';

describe('shared ingest keys, ttl, and writer utilities', () => {
  it('computes canonical keys and collision-free 20-char Data API IDs', () => {
    expect(canonicalJson({ b: 1, a: [true, Number.NaN, null] })).toBe(
      '{"a":[true,null,null],"b":1}',
    );
    expect(contentHash({ a: 1 })).toHaveLength(32);
    expect(contentKey('2026-01-01T00:00:00Z', { a: 1 })).toMatch(
      /^2026-01-01T00:00:00Z:[0-9a-f]{32}$/,
    );
    expect(spanKey('t1', 's1', 'ts', { a: 1 })).toBe('t1:s1');
    expect(spanKey('', 's1', 'ts', { a: 1 })).toMatch(/^ts:[0-9a-f]{32}$/);

    const id = generateDataApiId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(id.includes(':')).toBe(false);
  });

  it('parses TTL durations and maps SourceKind to TTL env names', () => {
    expect(parseTtl('720h', 'CBT_LOGS_TTL')).toBe(720 * 3_600_000);
    expect(parseTtl('30d', 'CBT_LOGS_TTL')).toBe(30 * 86_400_000);
    expect(parseTtl('1h30m', 'CBT_LOGS_TTL')).toBe(5_400_000);
    expect(ttlSeconds(5_500)).toBe(5);
    expect(() => parseTtl('bad', 'X')).toThrow();

    expect(resolveTtlMs({ CBT_LOGS_TTL: '2h' }, 'CBT_LOGS_TTL')).toBe(
      7_200_000,
    );
    expect(
      resolveTtlMs({ CBT_OTEL_EXPORTER_TABLES_TTL: '1h' }, 'CBT_LOGS_TTL'),
    ).toBe(3_600_000);
    expect(resolveTtlMs({}, 'CBT_LOGS_TTL')).toBe(720 * 3_600_000);

    expect(ttlEnvForSourceKind(SourceKind.Log)).toBe('CBT_LOGS_TTL');
    expect(ttlEnvForSourceKind(SourceKind.Trace)).toBe('CBT_TRACES_TTL');
    expect(ttlEnvForSourceKind(SourceKind.Metric)).toBe('CBT_METRICS_TTL');
    expect(ttlEnvForSourceKind(SourceKind.Session)).toBe('CBT_SESSIONS_TTL');

    const now = 1_000_000;
    expect(computeDocumentExpiry(now - 5000, 1000, now)).toEqual({
      expired: true,
    });
    expect(computeDocumentExpiry(now, 5000, now)).toEqual({
      expired: false,
      expiry: new Date(now + 5000),
    });
  });

  it('serializes same-key operations in ConcurrencyPool while running distinct keys concurrently', async () => {
    const pool = new ConcurrencyPool(4);
    const order: string[] = [];
    await Promise.all([
      pool.run(async () => {
        await new Promise(r => setTimeout(r, 15));
        order.push('k1-first');
      }, 'k1'),
      pool.run(async () => {
        order.push('k1-second');
      }, 'k1'),
      pool.run(async () => {
        order.push('k2-parallel');
      }, 'k2'),
    ]);
    expect(order.indexOf('k1-first')).toBeLessThan(order.indexOf('k1-second'));
    expect(order).toContain('k2-parallel');
  });

  it('writes valid docs and classifies invalid keys, oversized docs, and errors', async () => {
    expect(isInvalidKvKey('')).toBe(true);
    expect(isInvalidKvKey('a\u0000b')).toBe(true);
    expect(isInvalidKvKey('ok')).toBe(false);

    const valTooLarge = Object.assign(new Error('big'), {
      name: 'ValueTooLargeError',
    });
    expect(classifyKvWriteError(valTooLarge)).toEqual({
      kind: 'rejected',
      reason: 'value_too_large',
    });

    const upsert = jest.fn().mockResolvedValue({});
    const writer = new Writer({
      scope: { collection: () => ({ upsert }) },
      concurrency: 2,
      timeoutMs: 1000,
      maxDocBytes: 64,
      ttl: { otel_logs: 60_000 } as never,
      logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
      now: () => 70_000,
    });

    const outcome = await writer.write([
      {
        collection: 'otel_logs',
        key: 'ok-1',
        value: { a: 1 },
        eventTimeMs: 70_000,
      },
      {
        collection: 'otel_logs',
        key: '',
        value: { a: 1 },
        eventTimeMs: 70_000,
      },
      {
        collection: 'otel_logs',
        key: 'too-big',
        value: { a: 'x'.repeat(100) },
        eventTimeMs: 70_000,
      },
      {
        collection: 'otel_logs',
        key: 'expired',
        value: { a: 1 },
        eventTimeMs: 0,
      },
    ]);

    expect(outcome).toEqual({
      written: 1,
      expired: 1,
      rejected: [
        { key: '', reason: 'invalid_key' },
        { key: 'too-big', reason: 'doc_too_large' },
      ],
      retriable: false,
    });

    const invalidArgErr = Object.assign(new Error('bad key'), {
      name: 'InvalidArgumentError',
    });
    expect(classifyKvWriteError(invalidArgErr)).toEqual({
      kind: 'rejected',
      reason: 'invalid_key',
    });
    const timeoutErr = Object.assign(new Error('slow'), {
      name: 'TimeoutError',
    });
    expect(classifyKvWriteError(timeoutErr)).toEqual({
      kind: 'retriable',
      message: 'slow',
      fatal: false,
    });
    expect(classifyKvWriteError(new Error('boom'))).toEqual({
      kind: 'retriable',
      message: 'boom',
      fatal: true,
    });

    const mockUpsert = jest
      .fn()
      .mockRejectedValueOnce(invalidArgErr)
      .mockRejectedValueOnce(new Error('fatal-err'));
    const failingWriter = new Writer({
      scope: {
        collection: () => ({ upsert: mockUpsert }),
      },
      concurrency: 1,
      timeoutMs: 1000,
      maxDocBytes: 1024,
      ttl: { otel_logs: 60_000 } as never,
      logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
      now: () => 10_000,
    });
    const failRes = await failingWriter.write([
      {
        collection: 'otel_logs',
        key: 'k1',
        value: { a: 1 },
        eventTimeMs: 10_000,
      },
      {
        collection: 'otel_logs',
        key: 'k2',
        value: { a: 1 },
        eventTimeMs: 10_000,
      },
    ]);
    expect(failRes.retriable).toBe(true);
    expect(failRes.rejected).toEqual([{ key: 'k1', reason: 'invalid_key' }]);
  });
});
