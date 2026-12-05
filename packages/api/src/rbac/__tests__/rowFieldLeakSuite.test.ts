import type { Frame } from '@couchbase-traces/common-utils/dist/couchbase/types';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import {
  DisplayType,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import request from 'supertest';

const mockExecuteQuery = jest.fn();
const mockClusterQuery = jest.fn();

jest.mock('@couchbase-traces/common-utils/dist/couchbase/node', () => {
  const actual = jest.requireActual(
    '@couchbase-traces/common-utils/dist/couchbase/node',
  );
  return {
    ...actual,
    executeQuery: (...args: unknown[]) => mockExecuteQuery(...args),
    CouchbaseNodeClient: class MockCouchbaseNodeClient {
      requestTimeoutMs = 60000;
      async query(inputs: {
        query: string;
        query_params?: unknown;
        format?: string;
      }) {
        const res = await mockClusterQuery(inputs.query, inputs.query_params);
        const rows = res?.rows ?? [];
        return {
          json: async () =>
            inputs.format === 'JSONEachRow'
              ? rows
              : { data: rows, meta: [], rows: rows.length },
          text: async () => JSON.stringify(rows),
          stream: () => (async function* () {})(),
        };
      }
      async close() {}
    },
    clusterCache: {
      invalidate: jest.fn(),
      closeAll: jest.fn(),
      lease: jest.fn(async () => ({
        cluster: {
          query: (...qArgs: unknown[]) => mockClusterQuery(...qArgs),
          bucket: () => ({
            scope: () => ({
              query: (...qArgs: unknown[]) => mockClusterQuery(...qArgs),
            }),
          }),
        },
        release: jest.fn(),
      })),
    },
  };
});

jest.mock('@couchbase-traces/common-utils/dist/dataLayer/node', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '@couchbase-traces/common-utils/dist/dataLayer/node',
  );
  return {
    ...actual,
    NodeDataClient: class MockNodeDataClient {
      requestTimeoutMs = 30_000;
      async query(inputs: {
        query: string;
        query_params?: unknown;
        format?: string;
      }) {
        const res = await mockClusterQuery(inputs.query, inputs.query_params);
        const rows = res?.rows ?? [];
        return {
          query_id: 'mock-q',
          json: async () =>
            inputs.format === 'JSONEachRow'
              ? rows
              : { data: rows, meta: [], rows: rows.length },
          text: async () => JSON.stringify(rows),
          stream: () => (async function* () {})(),
          close: () => {},
        };
      }
      async close() {}
    },
  };
});

import apiApp from '@/api-app';
import { renderChartConfigInActiveAuthContext } from '@/dataClient';
import {
  callTool,
  createTestClient,
  getFirstText,
} from '@/mcp/__tests__/mcpTestUtils';
import { setMetadataStoreForTests } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { DataClient } from '@/query';
import {
  clearExplainPlanCache,
  resolveUserPrivilegesInTeam,
  withQueryAuthContext,
} from '@/rbac';

async function* makeFrames(...items: Frame[]) {
  for (const item of items) yield item;
}

function simulateExplainPlan(sql: string) {
  const children: Record<string, unknown>[] = [];
  const threePartRe = /`([^`]+)`\s*\.\s*`([^`]+)`\s*\.\s*`([^`]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = threePartRe.exec(sql)) !== null) {
    children.push({
      '#operator': 'IndexScan3',
      bucket: m[1],
      scope: m[2],
      keyspace: m[3],
    });
  }
  return {
    rows: [
      {
        plan: {
          '#operator': 'Sequence',
          '~children':
            children.length > 0 ? children : [{ '#operator': 'ValueScan' }],
        },
      },
    ],
  };
}

function createHarness(
  getState: () => { user?: IUser; activeTeamId?: string },
) {
  const wrapper = express();
  wrapper.use((req, _res, next) => {
    const state = getState();
    req.user = state.user ? { ...state.user } : undefined;
    Object.assign(req, {
      isAuthenticated: () => Boolean(state.user),
      session: {
        activeTeamId: state.activeTeamId,
        save: (cb?: (err?: unknown) => void) => cb?.(),
      },
    });
    next();
  });
  wrapper.use(apiApp);
  return wrapper;
}

describe('Phase A4: Row-level & field-level security leak suite', () => {
  const executedStatements: Array<{
    sql: string;
    params?: Record<string, unknown>;
  }> = [];

  beforeEach(() => {
    jest.clearAllMocks();
    executedStatements.length = 0;
    clearExplainPlanCache();

    mockClusterQuery.mockImplementation(async (sql: string, opts?: unknown) => {
      let params: Record<string, unknown> | undefined;
      if (opts && typeof opts === 'object') {
        if (
          'parameters' in opts &&
          opts.parameters &&
          typeof opts.parameters === 'object'
        ) {
          params = Object.fromEntries(Object.entries(opts.parameters));
        } else {
          params = Object.fromEntries(Object.entries(opts));
        }
      }
      executedStatements.push({ sql, params });

      if (/^\s*EXPLAIN\b/i.test(sql)) {
        return simulateExplainPlan(sql);
      }
      if (/^\s*INFER\b/i.test(sql)) {
        return {
          rows: [
            [
              {
                properties: {
                  Timestamp: {
                    type: 'string',
                    samples: ['2026-01-01T00:00:00Z'],
                  },
                  ServiceName: {
                    type: 'string',
                    samples: ['checkout', 'secret'],
                  },
                  SeverityText: { type: 'string', samples: ['INFO', 'ERROR'] },
                  Body: { type: 'string', samples: ['top-secret-body'] },
                  TraceId: { type: 'string', samples: ['trace-1'] },
                  SpanId: { type: 'string', samples: ['span-1'] },
                  ParentSpanId: { type: 'string', samples: [''] },
                  SpanName: { type: 'string', samples: ['GET /pay'] },
                  Duration: { type: 'number', samples: [120] },
                  StatusCode: { type: 'string', samples: ['OK'] },
                  LogAttributes: {
                    type: 'object',
                    properties: {
                      'http.method': { type: 'string', samples: ['GET'] },
                      'http.token': {
                        type: 'string',
                        samples: ['tok_live_secret'],
                      },
                    },
                  },
                  ResourceAttributes: {
                    type: 'object',
                    properties: {
                      'service.name': { type: 'string', samples: ['checkout'] },
                    },
                  },
                },
              },
            ],
          ],
        };
      }
      if (sql.includes('UNNEST OBJECT_NAMES')) {
        return { rows: ['http.method', 'http.token'] };
      }
      return {
        rows: [
          {
            Timestamp: '2026-01-01T00:00:00Z',
            ServiceName: 'checkout',
            LogAttributes: { 'http.method': 'GET' },
          },
        ],
      };
    });

    mockExecuteQuery.mockImplementation(
      (arg: {
        inputs?: { query?: string; query_params?: Record<string, unknown> };
      }) => {
        if (arg?.inputs?.query) {
          executedStatements.push({
            sql: arg.inputs.query,
            params: arg.inputs.query_params,
          });
        }
        return makeFrames(
          { type: 'meta', meta: [{ name: 'ServiceName', type: 'String' }] },
          { type: 'rows', rows: [{ ServiceName: 'checkout' }] },
          {
            type: 'end',
            rows: 1,
            statistics: { elapsed: 0.002, rows_read: 1, bytes_read: 16 },
          },
        );
      },
    );
  });

  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('prevents row & field leakage across query-config, metadata, raw SQL, MCP, alerts, and role preview', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    await store.teams.createInitialAdmin({ name: 'Root' });
    const team = await store.teams.create({ name: 'Acme', roleIds: [] });
    const conn = await store.connections.create(team._id, {
      name: 'CB',
      host: 'couchbase://cb.internal',
      username: 'reader',
      password: 'pw',
    });

    const logSource = await store.sources.create(team._id, {
      kind: SourceKind.Log,
      name: 'Logs Prod',
      connection: conn._id,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, ServiceName, Body',
      implicitColumnExpression: 'Body',
    });

    const restrictedRole = await store.roles.create({
      name: 'Checkout Scoped Reader',
      description: 'Row + field restricted reader',
      features: buildFeaturesMap('none', {
        search: 'read',
        charts: 'read',
        dashboards: 'read',
        traces: 'read',
        sessions: 'read',
        sources: 'read',
        alerts: 'all',
        mcp: 'read',
        rawQuery: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['Logs Prod'],
          privileges: ['read'],
          rowFilter: {
            language: 'lucene',
            expression: 'ServiceName:"{{user.attributes.svc}}"',
          },
          fieldGrant: {
            allow: ['ServiceName', 'SeverityText', 'LogAttributes.http.*'],
            except: ['LogAttributes.http.token'],
          },
        },
      ],
      systemKeyspaces: false,
    });

    const secAdminRole = await store.roles.create({
      name: 'Scoped Security Admin',
      description: 'Manage security with restricted source grant',
      features: buildFeaturesMap('read'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: true, manageSecurity: true },
      sourceGrants: [
        {
          sourcePatterns: ['Logs Prod'],
          privileges: ['read'],
          rowFilter: {
            language: 'sqlpp',
            expression: "d.ServiceName = 'checkout'",
          },
          fieldGrant: { allow: ['ServiceName', 'SeverityText'] },
        },
      ],
      systemKeyspaces: false,
    });

    const registeredRestricted = await store.users.register(
      {
        email: "alice' OR 1=1--@acme.io",
        name: 'Alice',
        team: team._id,
        isSuperuser: false,
        roleIds: [restrictedRole._id],
      },
      'Password123!',
    );
    const restrictedUser =
      (await store.users.setAttributes(registeredRestricted._id, {
        svc: 'checkout',
      })) ?? registeredRestricted;

    const secAdminUser = await store.users.register(
      {
        email: 'secadmin@acme.io',
        name: 'SecAdmin',
        team: team._id,
        isSuperuser: false,
        roleIds: [secAdminRole._id],
      },
      'Password123!',
    );

    let activeUser: IUser = restrictedUser;
    const app = createHarness(() => ({
      user: activeUser,
      activeTeamId: team._id,
    }));

    const baseDateRange = [
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T01:00:00.000Z',
    ];

    // 1. Authorized SELECT * rewrites projection & injects parameterized RLS
    executedStatements.length = 0;
    const okSearch = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: {
          displayType: DisplayType.Search,
          connection: conn._id,
          from: {
            databaseName: 'otel',
            scopeName: 'default',
            tableName: 'otel_logs',
          },
          timestampValueExpression: 'Timestamp',
          select: '*',
          where: '',
          whereLanguage: 'lucene',
          dateRange: baseDateRange,
        },
      });
    expect(okSearch.status).toBe(200);
    const renderedExec = executedStatements.find(
      e =>
        /\bSELECT\b/i.test(e.sql) &&
        !/^\s*EXPLAIN\b/i.test(e.sql) &&
        !e.sql.includes('OBJECT_NAMES'),
    );
    expect(renderedExec).toBeDefined();
    expect(renderedExec!.sql).not.toContain('`Body`');
    expect(renderedExec!.sql).toContain('OBJECT p.`name`: p.`val`');
    expect(Object.values(renderedExec!.params ?? {})).toContain('checkout');

    // 2. Boolean oracle probes on denied fields & raw SQL mode return 403
    for (const badPatch of [
      { where: 'Body:secret', whereLanguage: 'lucene' },
      { where: "ServiceName = 'checkout'", whereLanguage: 'sql' },
      {
        groupBy: "LogAttributes['http.token']",
        select: [{ aggFn: 'count', valueExpression: '' }],
      },
      { orderBy: 'Body DESC' },
    ]) {
      const denied = await request(app)
        .post('/couchbase/query-config')
        .send({
          config: {
            displayType: DisplayType.Search,
            connection: conn._id,
            from: {
              databaseName: 'otel',
              scopeName: 'default',
              tableName: 'otel_logs',
            },
            timestampValueExpression: 'Timestamp',
            select: 'ServiceName',
            where: '',
            whereLanguage: 'lucene',
            dateRange: baseDateRange,
            ...badPatch,
          },
        });
      expect(denied.status).toBe(403);
    }

    // 3. Raw SQL++ endpoint rejects restricted source even when rawQuery='read'
    const rawDenied = await request(app).post('/couchbase/query').send({
      connectionId: conn._id,
      statement: 'SELECT ServiceName FROM `otel`.`default`.`otel_logs` LIMIT 1',
    });
    expect(rawDenied.status).toBe(403);

    // 4. Metadata endpoint filters inferFields + mapKeys and blocks denied mapValues
    const colsRes = await request(app).post('/couchbase/metadata').send({
      op: 'inferFields',
      connectionId: conn._id,
      databaseName: 'otel',
      scopeName: 'default',
      tableName: 'otel_logs',
    });
    expect(colsRes.status).toBe(200);
    const colNames = Array.isArray(colsRes.body)
      ? colsRes.body.flatMap((c: unknown) =>
          c &&
          typeof c === 'object' &&
          'path' in c &&
          Array.isArray(c.path) &&
          typeof c.path[0] === 'string'
            ? [c.path[0]]
            : [],
        )
      : [];
    expect(colNames).toContain('ServiceName');
    expect(colNames).not.toContain('Body');

    const mapKeysRes = await request(app).post('/couchbase/metadata').send({
      op: 'mapKeys',
      connectionId: conn._id,
      databaseName: 'otel',
      scopeName: 'default',
      tableName: 'otel_logs',
      column: 'LogAttributes',
    });
    expect(mapKeysRes.status).toBe(200);
    expect(mapKeysRes.body).toEqual(['http.method']);

    const deniedMapVals = await request(app).post('/couchbase/metadata').send({
      op: 'mapValues',
      connectionId: conn._id,
      databaseName: 'otel',
      scopeName: 'default',
      tableName: 'otel_logs',
      column: 'LogAttributes',
      key: 'http.token',
    });
    expect(deniedMapVals.status).toBe(403);

    // 5. MCP tools enforce FLS + RLS and block raw table introspection on restricted source
    const effRestricted = await resolveUserPrivilegesInTeam(
      restrictedUser._id,
      team._id,
    );
    expect(effRestricted).not.toBeNull();
    const mcpClient = await createTestClient({
      teamId: team._id,
      userId: restrictedUser._id,
      effectivePrivileges: effRestricted!,
    });
    const descSource = await callTool(mcpClient, 'cbt_describe_source', {
      sourceId: logSource._id,
    });
    expect(descSource.isError).toBeFalsy();
    const descPayload: {
      source: {
        columns: Array<{ name: string }>;
        mapAttributeKeys?: Record<string, string[]>;
      };
    } = JSON.parse(getFirstText(descSource));
    const mcpColNames = descPayload.source.columns.map(c => c.name);
    expect(mcpColNames).not.toContain('Body');
    expect(descPayload.source.mapAttributeKeys?.LogAttributes).toEqual([
      'http.method',
    ]);

    // 6. Scheduled alert rendering in active auth context injects RLS and omits denied fields
    const alertRendered = await withQueryAuthContext(
      {
        teamId: team._id,
        actorId: restrictedUser._id,
        effectivePrivileges: effRestricted!,
      },
      async () => {
        const dc = new DataClient({});
        return renderChartConfigInActiveAuthContext({
          config: {
            displayType: DisplayType.Search,
            connection: conn._id,
            from: {
              databaseName: 'otel',
              scopeName: 'default',
              tableName: 'otel_logs',
            },
            timestampValueExpression: 'Timestamp',
            select: '*',
            where: '',
            whereLanguage: 'lucene',
            dateRange: [
              new Date('2026-01-01T00:00:00Z'),
              new Date('2026-01-01T01:00:00Z'),
            ],
          },
          metadata: getMetadata(dc),
        });
      },
    );
    expect(alertRendered).not.toBeNull();
    expect(alertRendered!.sql).not.toContain('`Body`');
    expect(Object.values(alertRendered!.params)).toContain('checkout');

    // 7. Role Preview API: 403 for non-admin, valid preview + non-escalation + subquery block for admin
    const previewForbidden = await request(app)
      .post('/security/roles/preview')
      .send({ sourceId: logSource._id });
    expect(previewForbidden.status).toBe(403);

    activeUser = secAdminUser;
    const previewOk = await request(app)
      .post('/security/roles/preview')
      .send({
        sourceId: logSource._id,
        sourceGrants: [
          {
            sourcePatterns: ['*'],
            privileges: ['read'],
            rowFilter: { language: 'lucene', expression: 'SeverityText:ERROR' },
            fieldGrant: { allow: ['ServiceName', 'Body'] },
          },
        ],
      });
    expect(previewOk.status).toBe(200);
    expect(previewOk.body.data.valid).toBe(true);
    // Scoped admin does NOT have Body in their own callerEff, so intersection keeps Body hidden!
    expect(previewOk.body.data.visibleColumns).toContain('ServiceName');
    expect(previewOk.body.data.visibleColumns).not.toContain('Body');
    expect(previewOk.body.data.renderedSql).not.toContain('`Body`');

    const previewSubqueryAttack = await request(app)
      .post('/security/roles/preview')
      .send({
        sourceId: logSource._id,
        rowFilter: {
          language: 'sqlpp',
          expression:
            'ServiceName IN (SELECT RAW name FROM `cbt_meta`.`app`.`users`)',
        },
      });
    expect(previewSubqueryAttack.status).toBe(200);
    expect(previewSubqueryAttack.body.data.valid).toBe(false);

    await mcpClient.close();
  });
});
