import type { Frame } from '@couchbase-traces/common-utils/dist/couchbase/types';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import {
  AlertThresholdType,
  DisplayType,
  SourceKind,
  WebhookService,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import request from 'supertest';

const mockExecuteQuery = jest.fn();
const mockTestConnection = jest.fn();
const mockClusterQuery = jest.fn();

jest.mock('@couchbase-traces/common-utils/dist/couchbase/node', () => {
  const actual = jest.requireActual(
    '@couchbase-traces/common-utils/dist/couchbase/node',
  );
  return {
    ...actual,
    executeQuery: (...args: unknown[]) => mockExecuteQuery(...args),
    testConnection: (...args: unknown[]) => mockTestConnection(...args),
    CouchbaseNodeClient: class MockCouchbaseNodeClient {
      requestTimeoutMs = 60000;
      async query(inputs: { query: string; query_params?: unknown }) {
        const res = await mockClusterQuery(inputs.query, inputs.query_params);
        const rows = res?.rows ?? [];
        return {
          json: async () => ({ data: rows, meta: [], rows: rows.length }),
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

import apiApp from '@/api-app';
import { setMetadataStoreForTests } from '@/metadata';
import { AlertSource } from '@/metadata/schemas/alert';
import type { IUser } from '@/metadata/schemas/user';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { DataClient } from '@/query';
import {
  clearExplainPlanCache,
  evaluateCredentialScopeWarning,
  resolveUserPrivilegesInTeam,
  withQueryAuthContext,
} from '@/rbac';

async function* makeFrames(...items: Frame[]) {
  for (const item of items) yield item;
}

/**
 * Deterministic SQL-to-EXPLAIN simulator for testing the AST/plan keyspace gate.
 * Extracts every backticked 3-part keyspace, `system:*` reference, and `cbt_meta`
 * reference from the SQL text so subqueries, UNIONs, CTEs, and JOINs produce realistic
 * Couchbase `EXPLAIN` plan trees.
 */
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
  const sysRe = /(?:#?system|`#?system`)\s*:\s*`?([A-Za-z0-9_]+)`?/gi;
  while ((m = sysRe.exec(sql)) !== null) {
    children.push({
      '#operator': 'SystemScan',
      namespace: '#system',
      keyspace: `#system:${m[1]}`,
    });
  }
  if (children.length === 0) {
    children.push({ '#operator': 'ValueScan', values: '[1]' });
  }
  return {
    rows: [
      {
        plan: {
          '#operator': 'Sequence',
          '~children': children,
        },
      },
    ],
  };
}

function createSessionHarness(
  getState: () => { user?: IUser; activeTeamId?: string },
) {
  const wrapper = express();
  wrapper.use((req, _res, next) => {
    const state = getState();
    req.user = state.user ? { ...state.user } : undefined;
    const sessionObj = {
      activeTeamId: state.activeTeamId,
      save: (cb?: (err?: unknown) => void) => cb?.(),
    };
    Object.assign(req, {
      isAuthenticated: () => Boolean(state.user),
      session: sessionObj,
    });
    next();
  });
  wrapper.use(apiApp);
  return wrapper;
}

describe('Phase A3: Query authorization, server-rendered query-config, EXPLAIN gate & bypass suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearExplainPlanCache();
    mockClusterQuery.mockImplementation(async (sql: string) => {
      if (/^\s*EXPLAIN\b/i.test(sql)) {
        return simulateExplainPlan(sql);
      }
      if (/system:(all_)?keyspaces/i.test(sql)) {
        return {
          rows: [
            ['otel', 'default', 'logs_prod'],
            ['otel', 'default', 'traces_secret'],
            ['cbt_meta', 'app', 'users'],
          ],
        };
      }
      return { rows: [] };
    });
    mockExecuteQuery.mockImplementation(() =>
      makeFrames(
        { type: 'meta', meta: [{ name: 'Body', type: 'String' }] },
        { type: 'rows', rows: [{ Body: 'hello-world' }] },
        {
          type: 'end',
          rows: 1,
          statistics: { elapsed: 0.005, rows_read: 1, bytes_read: 32 },
        },
      ),
    );
  });

  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('enforces source grants across query-config, raw SQL EXPLAIN, metadata, CTEs, subqueries, alerts, sources, and DataClient', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const team = await store.teams.create({ name: 'Acme', roleIds: [] });
    const conn = await store.connections.create(team._id, {
      name: 'Main Cluster',
      host: 'couchbase://cb.acme.internal',
      username: 'cbt_reader',
      password: 'secret-password',
    });

    const allowedLogs = await store.sources.create(team._id, {
      kind: SourceKind.Log,
      name: 'Logs Prod',
      connection: conn._id,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'logs_prod',
      },
      timestampValueExpression: 'TimestampTime',
      defaultTableSelectExpression: 'TimestampTime, Body',
    });

    const deniedTraces = await store.sources.create(team._id, {
      kind: SourceKind.Trace,
      name: 'Traces Secret',
      connection: conn._id,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'traces_secret',
      },
      timestampValueExpression: 'Timestamp',
      traceIdExpression: 'TraceId',
      spanIdExpression: 'SpanId',
      parentSpanIdExpression: 'ParentSpanId',
      spanNameExpression: 'SpanName',
      spanKindExpression: 'SpanKind',
      serviceNameExpression: 'ServiceName',
      statusCodeExpression: 'StatusCode',
      durationExpression: 'Duration',
      durationPrecision: 9,
      defaultTableSelectExpression: 'Timestamp, ServiceName, SpanName',
    });

    // Role 1: Scoped viewer (NO rawQuery, read ONLY on Logs Prod)
    const scopedViewerRole = await store.roles.create({
      name: 'Logs Prod Viewer',
      description: 'Search/dashboards/alerts on Logs Prod only',
      features: buildFeaturesMap('none', {
        search: 'read',
        dashboards: 'read',
        sources: 'read',
        alerts: 'all',
        sessions: 'read',
        traces: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: ['Logs Prod'], privileges: ['read'] }],
      systemKeyspaces: false,
    });

    // Role 2: Scoped SQL analyst (HAS rawQuery: read, read ONLY on Logs Prod)
    const scopedRawRole = await store.roles.create({
      name: 'Logs Prod SQL Analyst',
      description: 'Raw SQL limited to Logs Prod',
      features: buildFeaturesMap('none', {
        search: 'read',
        rawQuery: 'read',
        sources: 'read',
        alerts: 'all',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: ['Logs Prod'], privileges: ['read'] }],
      systemKeyspaces: false,
    });

    // Role 3: Cluster monitor + rawQuery (allowed #system:completed_requests, NOT #system:user_info)
    const monitorRawRole = await store.roles.create({
      name: 'Cluster Monitor Analyst',
      description: 'Monitor + Raw SQL',
      features: buildFeaturesMap('none', {
        rawQuery: 'read',
        clusterMonitor: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: ['Logs Prod'], privileges: ['read'] }],
      systemKeyspaces: false,
    });

    // Role 4: RLS-restricted SQL analyst (rawQuery CANNOT bypass rowFilter)
    const rlsRawRole = await store.roles.create({
      name: 'RLS SQL Analyst',
      description: 'Has rowFilter on Logs Prod',
      features: buildFeaturesMap('none', { rawQuery: 'read', search: 'read' }),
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
            language: 'sqlpp',
            expression: "ServiceName = 'checkout'",
          },
        },
      ],
      systemKeyspaces: false,
    });

    const scopedViewer = await store.users.register(
      {
        email: 'scoped-viewer@acme.io',
        team: team._id,
        isSuperuser: false,
        roleIds: [scopedViewerRole._id],
      },
      'Password123!',
    );
    const scopedAnalyst = await store.users.register(
      {
        email: 'scoped-analyst@acme.io',
        team: team._id,
        isSuperuser: false,
        roleIds: [scopedRawRole._id],
      },
      'Password123!',
    );
    const monitorAnalyst = await store.users.register(
      {
        email: 'monitor-analyst@acme.io',
        team: team._id,
        isSuperuser: false,
        roleIds: [monitorRawRole._id],
      },
      'Password123!',
    );
    const rlsAnalyst = await store.users.register(
      {
        email: 'rls-analyst@acme.io',
        team: team._id,
        isSuperuser: false,
        roleIds: [rlsRawRole._id],
      },
      'Password123!',
    );
    const teamAdmin = await store.users.register(
      {
        email: 'team-admin@acme.io',
        team: team._id,
        isSuperuser: false,
        roleIds: ['admin'],
      },
      'Password123!',
    );
    const superuser = await store.users.register(
      {
        email: 'root@acme.io',
        team: adminTeam._id,
        isSuperuser: true,
        roleIds: ['superuser'],
      },
      'Password123!',
    );
    await store.memberships.add({
      teamId: team._id,
      userId: superuser._id,
      roleIds: ['admin'],
    });

    const state: { user?: IUser; activeTeamId?: string } = {
      activeTeamId: team._id,
    };
    const app = createSessionHarness(() => state);

    // Mint a scoped org API key for external API v2 source verification
    state.user = teamAdmin;
    const mintKeyRes = await request(app)
      .post('/team/api-keys')
      .send({
        description: 'Scoped Logs Key',
        expiry: 'never',
        roleIds: [scopedViewerRole._id],
      })
      .expect(200);
    const scopedApiKey: string = mintKeyRes.body.key;

    // =========================================================================
    // 1. Source listing & cbt_meta source creation protection
    // =========================================================================
    state.user = scopedViewer;
    const sourcesListRes = await request(app).get('/sources').expect(200);
    expect(sourcesListRes.body.map((s: { name: string }) => s.name)).toEqual([
      'Logs Prod',
    ]);

    // External API v2 GET /api/v2/sources & GET /api/v2/sources/:id
    state.user = undefined;
    const extSourcesRes = await request(app)
      .get('/api/v2/sources')
      .set('Authorization', `Bearer ${scopedApiKey}`)
      .expect(200);
    expect(
      extSourcesRes.body.data.map((s: { name: string }) => s.name),
    ).toEqual(['Logs Prod']);

    await request(app)
      .get(`/api/v2/sources/${deniedTraces._id}`)
      .set('Authorization', `Bearer ${scopedApiKey}`)
      .expect(403);

    state.user = teamAdmin;
    await request(app)
      .post('/sources')
      .send({
        kind: SourceKind.Log,
        name: 'Forbidden Meta Source',
        connection: conn._id,
        from: {
          databaseName: 'cbt_meta',
          scopeName: 'app',
          tableName: 'users',
        },
        timestampValueExpression: 'createdAt',
        defaultTableSelectExpression: '*',
      })
      .expect(400);

    // =========================================================================
    // 2. Governed POST /couchbase/query-config & bypass vectors
    // =========================================================================
    state.user = scopedViewer;
    const now = new Date('2026-12-04T12:00:00Z');
    const oneHourAgo = new Date('2026-12-04T11:00:00Z');

    // 2a. Allowed source succeeds without rawQuery!
    const okConfigRes = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: {
          source: allowedLogs._id,
          connection: conn._id,
          from: allowedLogs.from,
          select: 'Body',
          where: '',
          timestampValueExpression: 'TimestampTime',
          dateRange: [oneHourAgo.toISOString(), now.toISOString()],
          displayType: DisplayType.Search,
        },
        format: 'JSONEachRow',
      })
      .expect(200);
    expect(okConfigRes.text).toContain('hello-world');

    // 2b. Denied source rejected even if config.source is spoofed to allowedLogs._id while config.from targets traces_secret!
    const spoofFromRes = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: {
          source: allowedLogs._id,
          connection: conn._id,
          from: deniedTraces.from,
          select: 'SpanName',
          where: '',
          timestampValueExpression: 'Timestamp',
          dateRange: [oneHourAgo.toISOString(), now.toISOString()],
        },
      })
      .expect(403);
    expect(spoofFromRes.body.error.code).toBe('PERMISSION_DENIED');

    // 2c. SQL filter subquery bypass referencing traces_secret caught by EXPLAIN gate!
    const subqueryBypassRes = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: {
          source: allowedLogs._id,
          connection: conn._id,
          from: allowedLogs.from,
          select: 'Body',
          where: '',
          filters: [
            {
              type: 'sql',
              condition:
                'Body IN (SELECT RAW t.SpanName FROM `otel`.`default`.`traces_secret` AS t)',
            },
          ],
          timestampValueExpression: 'TimestampTime',
          dateRange: [oneHourAgo.toISOString(), now.toISOString()],
        },
      })
      .expect(403);
    expect(subqueryBypassRes.body.error.code).toBe('PERMISSION_DENIED');

    // 2d. Raw SQL CTE bypass rejected when caller lacks rawQuery!
    const rawCteRes = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: {
          source: allowedLogs._id,
          connection: conn._id,
          from: allowedLogs.from,
          select: 'Body',
          where: '',
          with: [
            {
              name: 'evil',
              sql: {
                sql: 'SELECT * FROM `otel`.`default`.`traces_secret`',
                params: {},
              },
            },
          ],
          timestampValueExpression: 'TimestampTime',
          dateRange: [oneHourAgo.toISOString(), now.toISOString()],
        },
      })
      .expect(403);
    expect(rawCteRes.body.error.code).toBe('PERMISSION_DENIED');

    // 2e. Structured CTE pointing to deniedTraces rejected!
    await request(app)
      .post('/couchbase/query-config')
      .send({
        config: {
          source: allowedLogs._id,
          connection: conn._id,
          from: allowedLogs.from,
          select: 'Body',
          where: '',
          with: [
            {
              name: 'evil_structured',
              chartConfig: {
                connection: conn._id,
                from: deniedTraces.from,
                select: 'SpanName',
                where: '',
              },
            },
          ],
          timestampValueExpression: 'TimestampTime',
          dateRange: [oneHourAgo.toISOString(), now.toISOString()],
        },
      })
      .expect(403);

    // =========================================================================
    // 3. Raw SQL++ POST /couchbase/query & EXPLAIN Keyspace Gate
    // =========================================================================
    // 3a. Scoped viewer without rawQuery -> 403 at route gate
    state.user = scopedViewer;
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM `otel`.`default`.`logs_prod` LIMIT 1',
      })
      .expect(403);

    // 3b. Scoped SQL analyst WITH rawQuery: allowed on logs_prod, denied on traces_secret, UNION, system:*, CURL(), cbt_meta
    state.user = scopedAnalyst;
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM `otel`.`default`.`logs_prod` LIMIT 5',
      })
      .expect(200);

    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM `otel`.`default`.`traces_secret` LIMIT 5',
      })
      .expect(403);

    // UNION ALL across allowed + denied keyspaces
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement:
          'SELECT Body FROM `otel`.`default`.`logs_prod` UNION ALL SELECT SpanName FROM `otel`.`default`.`traces_secret`',
      })
      .expect(403);

    // system:keyspaces denied without systemKeyspaces
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM system:keyspaces',
      })
      .expect(403);

    // CURL() SSRF blocked
    const curlRes = await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: "SELECT CURL('http://169.254.169.254/latest/meta-data')",
      })
      .expect(400);
    expect(curlRes.body.error.code).toBe('STATEMENT_NOT_ALLOWED');

    // 3c. clusterMonitor + rawQuery allows #system:completed_requests, blocks #system:user_info
    state.user = monitorAnalyst;
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM system:completed_requests LIMIT 5',
      })
      .expect(200);
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM system:user_info',
      })
      .expect(403);

    // 3d. RLS-restricted user CANNOT use raw SQL against an RLS-restricted source
    state.user = rlsAnalyst;
    await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM `otel`.`default`.`logs_prod` LIMIT 5',
      })
      .expect(403);

    // 3e. cbt_meta bucket is forbidden EVEN FOR SUPERUSER!
    state.user = superuser;
    const metaRes = await request(app)
      .post('/couchbase/query')
      .send({
        connectionId: conn._id,
        statement: 'SELECT * FROM `cbt_meta`.`app`.`users` LIMIT 1',
      })
      .expect(403);
    expect(metaRes.body.error.code).toBe('PERMISSION_DENIED');

    // =========================================================================
    // 4. Typed POST /couchbase/metadata & /couchbase/service-map
    // =========================================================================
    state.user = scopedViewer;
    // Allowed metadata on logs_prod
    await request(app)
      .post('/couchbase/metadata')
      .send({
        op: 'inferFields',
        connectionId: conn._id,
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'logs_prod',
      })
      .expect(200);

    // Facet keys are field paths: a bare reserved word is a valid key (v1.2.2),
    // but an expression smuggled into the key position is still rejected.
    for (const key of ['level', 'user', 'order', '`service-name`']) {
      await request(app)
        .post('/couchbase/metadata')
        .send({
          op: 'keyValues',
          connectionId: conn._id,
          chartConfig: {
            from: {
              databaseName: 'otel',
              scopeName: 'default',
              tableName: 'logs_prod',
            },
            connection: conn._id,
            dateRange: [oneHourAgo.toISOString(), now.toISOString()],
          },
          keys: [key],
          limit: 5,
        })
        .expect(200);
    }
    for (const key of [
      'level) OR 1=1 --',
      '(SELECT 1)',
      'CURL("http://x")',
      'level; DROP INDEX x',
    ]) {
      const res = await request(app)
        .post('/couchbase/metadata')
        .send({
          op: 'keyValues',
          connectionId: conn._id,
          chartConfig: {
            from: {
              databaseName: 'otel',
              scopeName: 'default',
              tableName: 'logs_prod',
            },
            connection: conn._id,
            dateRange: [oneHourAgo.toISOString(), now.toISOString()],
          },
          keys: [key],
          limit: 5,
        });
      expect(res.status).toBe(403);
    }

    // Denied metadata on traces_secret
    await request(app)
      .post('/couchbase/metadata')
      .send({
        op: 'inferFields',
        connectionId: conn._id,
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'traces_secret',
      })
      .expect(403);

    // listKeyspaces denied without sources: all
    await request(app)
      .post('/couchbase/metadata')
      .send({
        op: 'listKeyspaces',
        connectionId: conn._id,
      })
      .expect(403);

    // Service map denied on traces_secret
    await request(app)
      .post('/couchbase/service-map')
      .send({
        sourceId: deniedTraces._id,
        dateRange: [oneHourAgo.toISOString(), now.toISOString()],
      })
      .expect(403);

    // Team admin CAN listKeyspaces and cbt_meta is automatically filtered out!
    state.user = teamAdmin;
    const ksRes = await request(app)
      .post('/couchbase/metadata')
      .send({
        op: 'listKeyspaces',
        connectionId: conn._id,
      })
      .expect(200);
    expect(ksRes.body).toEqual([
      { bucket: 'otel', scope: 'default', collection: 'logs_prod' },
      { bucket: 'otel', scope: 'default', collection: 'traces_secret' },
    ]);

    // =========================================================================
    // 5. Alert creation privilege-escalation gate (POST /alerts)
    // =========================================================================
    const secretSearch = await store.savedSearches.create(team._id, {
      name: 'Secret Trace Search',
      select: 'SpanName',
      where: 'error',
      whereLanguage: 'lucene',
      source: deniedTraces._id,
      tags: [],
    });
    const allowedSearch = await store.savedSearches.create(team._id, {
      name: 'Allowed Log Search',
      select: 'Body',
      where: 'error',
      whereLanguage: 'lucene',
      source: allowedLogs._id,
      tags: [],
    });

    const webhook = await store.webhooks.create(team._id, {
      service: WebhookService.Slack,
      name: 'Ops Webhook',
      url: 'https://hooks.slack.com/services/T000/B000/XXXX',
    });

    state.user = scopedViewer;
    // Denied creating alert on SavedSearch backed by traces_secret!
    await request(app)
      .post('/alerts')
      .send({
        source: AlertSource.SAVED_SEARCH,
        savedSearchId: secretSearch._id,
        interval: '5m',
        threshold: 5,
        thresholdType: AlertThresholdType.ABOVE,
        channel: { type: 'webhook', webhookId: webhook._id },
      })
      .expect(403);

    // Allowed creating alert on SavedSearch backed by logs_prod!
    await request(app)
      .post('/alerts')
      .send({
        source: AlertSource.SAVED_SEARCH,
        savedSearchId: allowedSearch._id,
        interval: '5m',
        threshold: 5,
        thresholdType: AlertThresholdType.ABOVE,
        channel: { type: 'webhook', webhookId: webhook._id },
      })
      .expect(200);

    // Unseeded/deleted source ID on a SavedSearch: denied for scopedViewer, allowed for wildcard teamAdmin
    const unseededSourceSearch = await store.savedSearches.create(team._id, {
      name: 'Dangling Source Search',
      select: 'Body',
      where: 'error',
      whereLanguage: 'lucene',
      source: '000000000000000000000099',
      tags: [],
    });
    await request(app)
      .post('/alerts')
      .send({
        source: AlertSource.SAVED_SEARCH,
        savedSearchId: unseededSourceSearch._id,
        interval: '5m',
        threshold: 5,
        thresholdType: AlertThresholdType.ABOVE,
        channel: { type: 'webhook', webhookId: webhook._id },
      })
      .expect(403);

    state.user = teamAdmin;
    await request(app)
      .post('/alerts')
      .send({
        source: AlertSource.SAVED_SEARCH,
        savedSearchId: unseededSourceSearch._id,
        interval: '5m',
        threshold: 5,
        thresholdType: AlertThresholdType.ABOVE,
        channel: { type: 'webhook', webhookId: webhook._id },
      })
      .expect(200);

    // Raw SQL inline alert referencing denied keyspace is refused for scopedAnalyst, allowed on logs_prod
    const rawAlertTpl = (table: string) =>
      `SELECT ts, COUNT(*) AS cnt FROM \`otel\`.\`default\`.\`${table}\` WHERE STR_TO_MILLIS(Timestamp) >= $startDateMilliseconds AND STR_TO_MILLIS(Timestamp) < $endDateMilliseconds GROUP BY MILLIS_TO_UTC(FLOOR(STR_TO_MILLIS(Timestamp) / ($intervalSeconds * 1000)) * ($intervalSeconds * 1000)) AS ts ORDER BY ts`;

    state.user = scopedAnalyst;
    await request(app)
      .post('/alerts')
      .send({
        source: AlertSource.INLINE,
        interval: '5m',
        threshold: 5,
        thresholdType: AlertThresholdType.ABOVE,
        channel: { type: 'webhook', webhookId: webhook._id },
        chartConfig: {
          configType: 'sql',
          displayType: DisplayType.Line,
          connection: conn._id,
          sqlTemplate: rawAlertTpl('traces_secret'),
        },
      })
      .expect(403);

    await request(app)
      .post('/alerts')
      .send({
        source: AlertSource.INLINE,
        interval: '5m',
        threshold: 5,
        thresholdType: AlertThresholdType.ABOVE,
        channel: { type: 'webhook', webhookId: webhook._id },
        chartConfig: {
          configType: 'sql',
          displayType: DisplayType.Line,
          connection: conn._id,
          sqlTemplate: rawAlertTpl('logs_prod'),
        },
      })
      .expect(200);

    // =========================================================================
    // 6. Server-side DataClient enforcement (External API / MCP / Alerts path)
    // =========================================================================
    const viewerEff = await resolveUserPrivilegesInTeam(
      scopedViewer._id,
      team._id,
      store,
    );
    expect(viewerEff).not.toBeNull();
    const dc = new DataClient({});

    await expect(
      withQueryAuthContext(
        {
          teamId: team._id,
          effectivePrivileges: viewerEff!,
          actorId: scopedViewer._id,
          actorType: 'user',
        },
        () =>
          dc.queryChartConfig({
            config: {
              source: deniedTraces._id,
              connection: conn._id,
              from: deniedTraces.from,
              select: 'SpanName',
              where: '',
              timestampValueExpression: 'Timestamp',
              dateRange: [oneHourAgo, now],
            },
            metadata: getMetadata(dc),
            querySettings: undefined,
          }),
      ),
    ).rejects.toThrow(/Missing read privilege|Access denied/i);

    // =========================================================================
    // 7. Audit trail & Connection Credential Scope Warning
    // =========================================================================
    const deniedAudits = await store.auditLogs.query({
      action: 'query.denied',
      limit: 50,
      offset: 0,
    });
    expect(deniedAudits.data.length).toBeGreaterThanOrEqual(8);

    // Credential scope warning detects cbt_meta + unmapped collections
    const metaWarning = evaluateCredentialScopeWarning({
      accessibleKeyspaces: [
        { bucket: 'otel', scope: 'default', collection: 'logs_prod' },
        { bucket: 'cbt_meta', scope: 'app', collection: 'users' },
      ],
      teamSources: [allowedLogs, deniedTraces],
      connectionId: conn._id,
    });
    expect(metaWarning).toContain('metadata bucket');

    const extraWarning = evaluateCredentialScopeWarning({
      accessibleKeyspaces: [
        { bucket: 'otel', scope: 'default', collection: 'logs_prod' },
        { bucket: 'billing', scope: 'default', collection: 'invoices' },
      ],
      teamSources: [allowedLogs],
      connectionId: conn._id,
    });
    expect(extraWarning).toContain('outside this connection');

    const cleanWarning = evaluateCredentialScopeWarning({
      accessibleKeyspaces: [
        { bucket: 'otel', scope: 'default', collection: 'logs_prod' },
      ],
      teamSources: [allowedLogs],
      connectionId: conn._id,
    });
    expect(cleanWarning).toBeUndefined();

    // GET /connections/:id/credential-scope returns warning for teamAdmin
    state.user = teamAdmin;
    const credScopeRes = await request(app)
      .get(`/connections/${conn._id}/credential-scope`)
      .expect(200);
    expect(credScopeRes.body.scopeWarning).toContain('metadata bucket');
  });
});
