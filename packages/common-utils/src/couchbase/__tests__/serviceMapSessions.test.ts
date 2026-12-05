import { MetadataCache } from '@/core/metadata';
import { Metadata } from '@/couchbase/metadata';
import { getServiceMapQueryCouchbase } from '@/couchbase/serviceMap';
import {
  assembleSessionsListQueryCouchbase,
  ifNonEmptyCouchbase,
  rrwebBodyTypeExpr,
  toUInt64OrZeroCouchbase,
  unionSessionIdsCouchbase,
} from '@/couchbase/sessionsList';
import type {
  DataClient,
  RemoteMetadataClient,
  RemoteMetadataOp,
} from '@/couchbase/types';
import { SourceKind, type TTraceSource } from '@/types';

const traceSource: TTraceSource = {
  id: 'src-trace',
  name: 'Traces',
  kind: SourceKind.Trace,
  connection: 'c1',
  from: {
    databaseName: 'otel',
    scopeName: 'default',
    tableName: 'otel_traces',
  },
  timestampValueExpression: 'Timestamp',
  defaultTableSelectExpression: 'Timestamp, ServiceName, SpanName',
  traceIdExpression: 'TraceId',
  spanIdExpression: 'SpanId',
  parentSpanIdExpression: 'ParentSpanId',
  spanNameExpression: 'SpanName',
  spanKindExpression: 'SpanKind',
  serviceNameExpression: 'ServiceName',
  statusCodeExpression: 'StatusCode',
  durationExpression: 'Duration',
  durationPrecision: 9,
};

describe('serviceMap, sessionsList, and remote Metadata branches', () => {
  it('builds serviceMap SQL++ with sampling, traceId, serviceNames, and optional duration', async () => {
    const fakeClient: DataClient = {
      requestTimeoutMs: 1000,
      close: async () => {},
      query: async () => {
        throw new Error('unexpected');
      },
    };
    const meta = new Metadata(fakeClient, new MetadataCache());
    jest.spyOn(meta, 'getColumns').mockResolvedValue([]);

    const dateRange: [Date, Date] = [
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-01-01T01:00:00Z'),
    ];

    const withFilters = await getServiceMapQueryCouchbase({
      source: traceSource,
      dateRange,
      traceId: 'trace-abc',
      metadata: meta,
      samplingFactor: 10,
      where: 'ServiceName:api',
      whereLanguage: 'lucene',
      serviceNames: ['api', 'checkout'],
    });
    expect(withFilters.sql).toContain('ServerSpans');
    expect(withFilters.sql).toContain('"api", "checkout"');
    expect(withFilters.params.serviceMapP95).toBe(0.95);

    const sampledNoDuration = await getServiceMapQueryCouchbase({
      source: { ...traceSource, durationExpression: '' },
      dateRange,
      metadata: meta,
      samplingFactor: 5,
    });
    expect(sampledNoDuration.sql).toContain('MOD(');
    expect(sampledNoDuration.sql).not.toContain('serviceMapP50');
  });

  it('assembles sessionsList SQL++ across where and no-where configurations', () => {
    const spans = { sql: 'SELECT 1 AS sessionId', params: { p0: 'a' } };
    const recordings = { sql: 'SELECT 2 AS sessionId', params: { p1: 'b' } };
    const recIds = { sql: "SELECT 'r1' AS sessionId", params: {} };
    const otelIds = { sql: "SELECT 'o1' AS sessionId", params: {} };
    const actIds = { sql: "SELECT 'u1' AS sessionId", params: {} };

    const withWhere = assembleSessionsListQueryCouchbase({
      spans,
      recordings,
      sessionIdsWithRecordings: recIds,
      otelSessionIdsWithRecordings: otelIds,
      sessionIdsWithUserActivity: actIds,
      hasWhere: true,
    });
    expect(withWhere.sql).toContain('sessionIdsWithRecordings');
    expect(withWhere.sql).toContain('sessionIdsWithUserActivity');
    expect(withWhere.sql).toContain('WHERE sessions.sessionId IN');

    const withoutWhere = assembleSessionsListQueryCouchbase({
      spans,
      hasWhere: false,
    });
    expect(withoutWhere.sql).toContain('SELECT sessions.*');
    expect(withoutWhere.sql).not.toContain('WHERE sessions.sessionId IN');

    expect(unionSessionIdsCouchbase(recIds, undefined).sql).toBe(recIds.sql);
    expect(rrwebBodyTypeExpr('Body')).toContain('DECODE_JSON(Body)');
    expect(toUInt64OrZeroCouchbase('Val')).toBe('IFNULL(TONUMBER(Val), 0)');
    expect(ifNonEmptyCouchbase('a', 'b')).toContain('CASE WHEN');
  });

  it('delegates Metadata calls through RemoteMetadataClient and normalizes responses', async () => {
    const responses = new Map<RemoteMetadataOp, unknown>([
      ['mapKeys', ['k1', 'k2']],
      ['mapValues', ['v1']],
      [
        'keyValues',
        [
          { key: 'ServiceName', value: ['api'] },
          { key: 'StatusCode', value: [200, 500] },
        ],
      ],
      [
        'valuesDistribution',
        [
          ['api', 75],
          ['web', 25],
        ],
      ],
      ['metricNames', { names: ['http.latency'], truncated: false }],
      ['serverVersion', { version: '8.0.2' }],
      [
        'listKeyspaces',
        [{ bucket: 'otel', scope: 'default', collection: 'logs' }],
      ],
      ['validateExpression', { ok: true }],
      [
        'inferFields',
        [{ path: ['Body'], types: ['string'], samples: ['hi'], percent: 100 }],
      ],
    ]);

    let useRemote = true;
    const remoteClient: DataClient &
      RemoteMetadataClient & { shouldUseRemoteMetadata(): boolean } = {
      requestTimeoutMs: 1000,
      close: async () => {},
      shouldUseRemoteMetadata: () => useRemote,
      query: async () => {
        throw new Error('direct query should not run in remote mode');
      },
      metadataRequest: async op => responses.get(op),
    };

    const meta = new Metadata(remoteClient, new MetadataCache());
    const tc = {
      connectionId: 'c1',
      databaseName: 'otel',
      tableName: 'logs',
    };
    const range: [Date, Date] = [new Date(0), new Date(1000)];

    expect(
      await meta.getMapKeys({ ...tc, column: 'ResourceAttributes' }),
    ).toEqual(['k1', 'k2']);
    expect(
      await meta.getMapValues({
        ...tc,
        column: 'ResourceAttributes',
        key: 'k1',
      }),
    ).toEqual(['v1']);
    expect(
      await meta.getKeyValues({
        chartConfig: {
          connection: 'c1',
          from: tc,
          dateRange: range,
          timestampValueExpression: 'TimestampTime',
        },
        keys: ['ServiceName'],
      }),
    ).toHaveLength(2);
    const dist = await meta.getValuesDistribution({
      chartConfig: {
        connection: 'c1',
        from: tc,
        dateRange: range,
        timestampValueExpression: 'TimestampTime',
      },
      key: 'ServiceName',
    });
    expect(dist.get('api')).toBe(75);
    expect(
      await meta.getMetricNames({
        ...tc,
        dateRange: range,
        timestampValueExpression: 'TimeUnix',
      }),
    ).toEqual({ names: ['http.latency'], truncated: false });
    expect(await meta.getServerVersion({ connectionId: 'c1' })).toEqual([
      8, 0, 2, 0,
    ]);
    expect(await meta.listKeyspaces({ connectionId: 'c1' })).toEqual([
      { bucket: 'otel', scope: 'default', collection: 'logs' },
    ]);
    expect(
      await meta.validateExpression({ ...tc, expression: 'TONUMBER(Body)' }),
    ).toEqual({ ok: true });
    expect(await meta.inferFieldsForServer(tc)).toHaveLength(1);

    responses.set('validateExpression', { ok: false, error: 'bad expr' });
    expect(
      await meta.validateExpression({ ...tc, expression: 'BAD(' }),
    ).toEqual({ ok: false, error: 'bad expr' });

    useRemote = false;
    await expect(meta.listKeyspaces({ connectionId: 'c1' })).rejects.toThrow(
      'direct query should not run in remote mode',
    );
  });
});
