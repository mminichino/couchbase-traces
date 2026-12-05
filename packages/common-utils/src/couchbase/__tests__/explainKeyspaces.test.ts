import {
  assertSafeRawStatement,
  containsCurlCall,
  extractPlanKeyspaces,
} from '@/couchbase/explainKeyspaces';
import { DataClient } from '@/dataLayer/browser';

describe('explainKeyspaces', () => {
  describe('extractPlanKeyspaces', () => {
    it('extracts user keyspaces across joins, unions, CTEs, subqueries, and FTS scans', () => {
      const planRows = [
        {
          plan: {
            '#operator': 'Sequence',
            '~children': [
              {
                '#operator': 'With',
                bindings: [
                  {
                    expr: {
                      '#operator': 'IndexScan3',
                      bucket: 'otel',
                      scope: 'default',
                      keyspace: 'otel_logs',
                    },
                  },
                ],
                '~child': {
                  '#operator': 'UnionAll',
                  '~children': [
                    {
                      '#operator': 'HashJoin',
                      '~children': [
                        {
                          '#operator': 'Fetch',
                          bucket: 'otel',
                          scope: 'default',
                          keyspace: 'otel_traces',
                        },
                        {
                          '#operator': 'FtsSearch',
                          bucket: 'otel',
                          scope: 'metrics',
                          keyspace: 'otel_gauge',
                        },
                        {
                          '#operator': 'PrimaryScan3',
                          keyspace: 'legacy_bucket_only',
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
      ];

      const res = extractPlanKeyspaces(planRows);
      expect(res.userKeyspaces).toEqual([
        { bucket: 'otel', scope: 'default', collection: 'otel_logs' },
        { bucket: 'otel', scope: 'default', collection: 'otel_traces' },
        { bucket: 'otel', scope: 'metrics', collection: 'otel_gauge' },
        {
          bucket: 'legacy_bucket_only',
          scope: '_default',
          collection: '_default',
        },
      ]);
      expect(res.systemKeyspaces).toEqual([]);
      expect(res.mutatingOperators).toEqual([]);
    });

    it('separates #system:* keyspaces and flags mutating operators', () => {
      const planRows = [
        {
          plan: {
            '#operator': 'Sequence',
            '~children': [
              {
                '#operator': 'SystemScan',
                namespace: '#system',
                keyspace: '#system:keyspaces',
              },
              {
                '#operator': 'SystemScan',
                keyspace: 'system:indexes',
              },
              {
                '#operator': 'Delete',
                bucket: 'otel',
                scope: 'default',
                keyspace: 'otel_logs',
              },
            ],
          },
        },
      ];

      const res = extractPlanKeyspaces(planRows);
      expect(res.systemKeyspaces).toEqual([
        'system:indexes',
        'system:keyspaces',
      ]);
      expect(res.mutatingOperators).toEqual(['Delete']);
    });
  });

  describe('assertSafeRawStatement & containsCurlCall', () => {
    it('allows SELECT, WITH, EXPLAIN, ADVISE INDEX, and INFER', () => {
      expect(
        assertSafeRawStatement('SELECT * FROM `otel`.`default`.`logs` LIMIT 1'),
      ).toEqual({
        explainTarget: 'SELECT * FROM `otel`.`default`.`logs` LIMIT 1',
        leading: 'SELECT',
      });
      expect(
        assertSafeRawStatement(
          '-- leading comment\nEXPLAIN SELECT 1 FROM `otel`.`default`.`logs`',
        ),
      ).toEqual({
        explainTarget: 'SELECT 1 FROM `otel`.`default`.`logs`',
        leading: 'SELECT',
      });
      expect(
        assertSafeRawStatement(
          'ADVISE INDEX SELECT 1 FROM `otel`.`default`.`logs`',
        ),
      ).toEqual({
        explainTarget: 'SELECT 1 FROM `otel`.`default`.`logs`',
        leading: 'SELECT',
      });
      expect(
        assertSafeRawStatement('INFER `otel`.`default`.`logs`'),
      ).toMatchObject({ leading: 'INFER' });
    });

    it('rejects CURL() invocations while ignoring CURL inside quotes, backticks, and comments', () => {
      expect(
        containsCurlCall(
          "SELECT CURL('http://169.254.169.254/latest/meta-data')",
        ),
      ).toBe(true);
      expect(containsCurlCall('SELECT a.curl ( ) FROM b')).toBe(false);
      expect(
        containsCurlCall(
          `-- curl('line')\n/* curl('block') */ SELECT 'it''s curl(safe)', "he\\"s curl(safe)", \`curl(ident)\` FROM b`,
        ),
      ).toBe(false);

      expect(() =>
        assertSafeRawStatement(
          "SELECT CURL('http://169.254.169.254/latest/meta-data')",
        ),
      ).toThrow(/CURL\(\) is not permitted/i);
    });

    it('rejects mutating statements, EXPLAIN DELETE, and multi-statement batches', () => {
      expect(() =>
        assertSafeRawStatement('DELETE FROM `otel`.`default`.`logs`'),
      ).toThrow(/Only read-only statements are allowed/i);
      expect(() =>
        assertSafeRawStatement('EXPLAIN DELETE FROM `otel`.`default`.`logs`'),
      ).toThrow(/EXPLAIN is only allowed on read-only queries/i);
      expect(() => assertSafeRawStatement('SELECT 1; SELECT 2')).toThrow(
        /Only one statement can be executed/i,
      );
    });
  });

  describe('DataClient governed endpoints', () => {
    it('routes queryConfig, queryChartConfig, testChartConfigValidity, metadataRequest, queryServiceMap, and querySessionsList through governed endpoints', async () => {
      const calls: { url: string; body: unknown }[] = [];
      let failNext = false;
      const fetchMock = jest.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const body = init?.body ? JSON.parse(String(init.body)) : undefined;
          calls.push({ url, body });
          if (failNext) {
            failNext = false;
            return new Response(
              JSON.stringify({
                error: {
                  code: 'PARSING_FAILED',
                  message: 'bad sql',
                  sqlppCode: 3000,
                },
              }),
              { status: 400, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url.endsWith('/api/couchbase/metadata')) {
            return new Response(
              JSON.stringify([{ name: 'Body', type: 'String' }]),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              },
            );
          }
          if (url.endsWith('/keyspaces')) {
            return new Response(
              JSON.stringify([
                { bucket: 'otel', scope: 'default', collection: 'logs' },
              ]),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url.endsWith('/version')) {
            return new Response(JSON.stringify({ version: '8.0.0' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          const ndjson = [
            JSON.stringify({
              type: 'meta',
              meta: [{ name: 'Body', type: 'String' }],
            }),
            JSON.stringify({ type: 'rows', rows: [{ Body: 'ok' }] }),
            JSON.stringify({
              type: 'end',
              rows: 1,
              statistics: { elapsed: 0.01, rows_read: 1, bytes_read: 4 },
            }),
          ].join('\n');
          return new Response(ndjson, {
            status: 200,
            headers: { 'content-type': 'application/x-ndjson' },
          });
        },
      ) as unknown as typeof fetch;

      const client = new DataClient({
        baseUrl: 'http://localhost:8000',
        fetchImpl: fetchMock,
      });
      const cols = await client.metadataRequest('inferFields', {
        connectionId: 'c1',
        databaseName: 'otel',
        tableName: 'logs',
      });
      expect(cols).toEqual([{ name: 'Body', type: 'String' }]);

      const ks = await client.metadataRequest('listKeyspaces', {
        connectionId: 'c1',
      });
      expect(ks).toEqual([
        { bucket: 'otel', scope: 'default', collection: 'logs' },
      ]);

      const ver = await client.metadataRequest('serverVersion', {
        connectionId: 'c1',
      });
      expect(ver).toEqual({ version: '8.0.0' });

      const chartJson = await client.queryChartConfig({
        config: {
          connection: 'c1',
          from: { databaseName: 'otel', tableName: 'logs' },
          select: [{ valueExpression: 'Body', alias: 'Body' }],
          where: '',
        },
        metadata: {} as never,
        querySettings: undefined,
      });
      expect(chartJson.data).toEqual([{ Body: 'ok' }]);

      // Also exercise rawSql chart config branch
      const rawChartJson = await client.queryChartConfig({
        config: {
          configType: 'sql',
          connection: 'c1',
          sqlTemplate: 'SELECT 1 AS Body',
        },
        metadata: {} as never,
        querySettings: undefined,
      });
      expect(rawChartJson.data).toEqual([{ Body: 'ok' }]);

      const validRes = await client.testChartConfigValidity({
        config: {
          connection: 'c1',
          from: { databaseName: 'otel', tableName: 'logs' },
          select: [{ valueExpression: 'Body', alias: 'Body' }],
          where: '',
        },
        metadata: {} as never,
        querySettings: undefined,
      });
      expect(validRes).toEqual({ isValid: true });

      failNext = true;
      const invalidRes = await client.testChartConfigValidity({
        config: {
          connection: 'c1',
          from: { databaseName: 'otel', tableName: 'logs' },
          select: [{ valueExpression: 'Body', alias: 'Body' }],
          where: '',
        },
        metadata: {} as never,
        querySettings: undefined,
      });
      expect(invalidRes).toEqual({ isValid: false, error: 'bad sql' });

      const smRes = await client.queryServiceMap({
        sourceId: 's1',
        dateRange: [new Date(0), new Date(1000)],
        samplingFactor: 1,
      });
      expect((await smRes.json()).data).toEqual([{ Body: 'ok' }]);

      const slRes = await client.querySessionsList({
        traceSourceId: 's1',
        sessionSourceId: 's2',
        hasWhere: false,
        spans: {
          connection: 'c1',
          from: { databaseName: 'otel', tableName: 'traces' },
          select: '*',
          where: '',
        },
        sessionIdsWithRecordings: {
          connection: 'c1',
          from: { databaseName: 'otel', tableName: 'sessions' },
          select: '*',
          where: '',
        },
        sessionIdsWithUserActivity: {
          connection: 'c1',
          from: { databaseName: 'otel', tableName: 'traces' },
          select: '*',
          where: '',
        },
      });
      expect((await slRes.json()).data).toEqual([{ Body: 'ok' }]);

      expect(calls.map(c => c.url)).toEqual([
        'http://localhost:8000/api/couchbase/metadata',
        'http://localhost:8000/api/connections/c1/keyspaces',
        'http://localhost:8000/api/connections/c1/version',
        'http://localhost:8000/api/couchbase/query-config',
        'http://localhost:8000/api/couchbase/query-config',
        'http://localhost:8000/api/couchbase/query-config',
        'http://localhost:8000/api/couchbase/query-config',
        'http://localhost:8000/api/couchbase/service-map',
        'http://localhost:8000/api/couchbase/sessions-list',
      ]);
    });
  });
});
