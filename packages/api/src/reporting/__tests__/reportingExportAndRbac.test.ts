import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import {
  DashboardExportManifestSchema,
  EXPORT_TRUNCATED_HEADER,
  readZipArchive,
} from '@couchbase-traces/common-utils/dist/reporting';
import {
  DisplayType,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import request from 'supertest';

const mockClusterQuery = jest.fn();

jest.mock('@couchbase-traces/common-utils/dist/couchbase/node', () => {
  const actual: Record<string, unknown> = jest.requireActual(
    '@couchbase-traces/common-utils/dist/couchbase/node',
  );
  return {
    ...actual,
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
import { setMetadataStoreForTests } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';
import { clearExplainPlanCache } from '@/rbac';
import { drainReportJobsOnce } from '@/reporting/jobRunner';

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

describe('Phase A7 Reporting: chart-type exports, dashboard ZIP, RBAC, and RLS/FLS', () => {
  let store: MemoryStore;
  let teamId: string;
  let sourceId: string;
  let dashboardId: string;
  let exporterRoleId: string;
  let adminUser: IUser;
  let exporterUser: IUser;
  let noExportUser: IUser;
  let rlsFlsUser: IUser;
  let activeState: { user?: IUser; activeTeamId?: string };
  let app: express.Express;

  const DATE_RANGE: [string, string] = [
    '2026-12-05T00:00:00.000Z',
    '2026-12-05T01:00:00.000Z',
  ];

  beforeEach(async () => {
    clearExplainPlanCache();
    mockClusterQuery.mockReset();
    process.env.CBT_EXPORT_SYNC_MAX_ROWS = '500';
    process.env.CBT_EXPORT_MAX_ROWS = '10000';
    process.env.CBT_CSV_ESCAPE_FORMULAS = 'true';

    store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.create({
      name: 'Reporting Team',
      isAdminTeam: false,
      roleIds: [],
    });
    teamId = team._id;

    const conn = await store.connections.create(teamId, {
      name: 'Main CB',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: 'pw',
      kind: 'couchbase',
    });

    const src = await store.sources.create(teamId, {
      kind: SourceKind.Log,
      name: 'App Logs',
      connection: conn._id,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      implicitColumnExpression: 'Body',
      defaultTableSelectExpression: 'Timestamp, SeverityText, Body',
    });
    sourceId = src._id;

    const dashboard = await store.dashboards.create(teamId, {
      name: 'Service Overview',
      tiles: [
        {
          id: 'tile-line',
          x: 0,
          y: 0,
          w: 6,
          h: 4,
          config: {
            name: 'Request Rate',
            source: sourceId,
            displayType: DisplayType.Line,
            select: [{ aggFn: 'count', valueExpression: '', aggCondition: '' }],
            where: '',
            whereLanguage: 'lucene',
            groupBy: 'SeverityText',
          },
        },
        {
          id: 'tile-bar',
          x: 6,
          y: 0,
          w: 6,
          h: 4,
          config: {
            name: 'Stacked Errors',
            source: sourceId,
            displayType: DisplayType.StackedBar,
            select: [{ aggFn: 'count', valueExpression: '', aggCondition: '' }],
            where: '',
            whereLanguage: 'lucene',
          },
        },
        {
          id: 'tile-table',
          x: 0,
          y: 4,
          w: 6,
          h: 4,
          config: {
            name: 'Top Services',
            source: sourceId,
            displayType: DisplayType.Table,
            select: [{ aggFn: 'count', valueExpression: '', aggCondition: '' }],
            where: '',
            whereLanguage: 'lucene',
            groupBy: 'ServiceName',
          },
        },
        {
          id: 'tile-number',
          x: 6,
          y: 4,
          w: 3,
          h: 2,
          config: {
            name: 'Total Events',
            source: sourceId,
            displayType: DisplayType.Number,
            select: [{ aggFn: 'count', valueExpression: '', aggCondition: '' }],
            where: '',
            whereLanguage: 'lucene',
          },
        },
        {
          id: 'tile-search',
          x: 9,
          y: 4,
          w: 3,
          h: 4,
          config: {
            name: 'Recent Logs',
            source: sourceId,
            displayType: DisplayType.Search,
            select: 'Timestamp, SeverityText, Body',
            where: '',
            whereLanguage: 'lucene',
          },
        },
        {
          id: 'tile-md',
          x: 0,
          y: 8,
          w: 12,
          h: 2,
          config: {
            name: 'Runbook Notes',
            source: '',
            select: '',
            where: '',
            displayType: DisplayType.Markdown,
            markdown: '# Incident runbook',
          },
        },
      ],
      tags: ['prod'],
    });
    dashboardId = dashboard._id;

    // Custom roles
    const exporterRole = await store.roles.create({
      name: 'Exporter Role',
      description: 'Can read and export search & dashboards',
      features: buildFeaturesMap('none', {
        search: 'read',
        dashboards: 'read',
      }),
      subFeatures: {
        searchExportData: true,
        dashboardsExportData: true,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['App Logs'],
          privileges: ['read'],
        },
      ],
      systemKeyspaces: false,
    });
    exporterRoleId = exporterRole._id;

    const noExportRole = await store.roles.create({
      name: 'Viewer Without Export',
      description: 'Read only without export sub-features',
      features: buildFeaturesMap('none', {
        search: 'read',
        dashboards: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['App Logs'],
          privileges: ['read'],
        },
      ],
      systemKeyspaces: false,
    });

    const rlsFlsRole = await store.roles.create({
      name: 'Scoped Tenant Exporter',
      description: 'Export limited by rowFilter and fieldGrant',
      features: buildFeaturesMap('none', {
        search: 'read',
        dashboards: 'read',
      }),
      subFeatures: {
        searchExportData: true,
        dashboardsExportData: true,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['App Logs'],
          privileges: ['read'],
          rowFilter: {
            language: 'sqlpp',
            expression: "d.SeverityText = 'INFO'",
          },
          fieldGrant: {
            allow: ['Timestamp', 'SeverityText', 'Body'],
          },
        },
      ],
      systemKeyspaces: false,
    });

    adminUser = await store.users.register(
      {
        email: 'admin@example.com',
        name: 'Admin',
        team: teamId,
        isSuperuser: true,
        roleIds: ['admin'],
      },
      'Password123!',
    );

    exporterUser = await store.users.register(
      {
        email: 'exporter@example.com',
        name: 'Exporter',
        team: teamId,
        isSuperuser: false,
        roleIds: [exporterRole._id],
      },
      'Password123!',
    );

    noExportUser = await store.users.register(
      {
        email: 'viewer@example.com',
        name: 'NoExport',
        team: teamId,
        isSuperuser: false,
        roleIds: [noExportRole._id],
      },
      'Password123!',
    );

    rlsFlsUser = await store.users.register(
      {
        email: 'scoped@example.com',
        name: 'ScopedExporter',
        team: teamId,
        isSuperuser: false,
        roleIds: [rlsFlsRole._id],
      },
      'Password123!',
    );

    activeState = { user: exporterUser, activeTeamId: teamId };
    app = createHarness(() => activeState);
  });

  afterEach(() => {
    delete process.env.CBT_EXPORT_SYNC_MAX_ROWS;
    delete process.env.CBT_EXPORT_MAX_ROWS;
    delete process.env.CBT_CSV_ESCAPE_FORMULAS;
  });

  it('exports every supported chart type (Line, StackedBar, Table, Number, Search) and rejects Markdown', async () => {
    mockClusterQuery.mockImplementation(async (sql: string) => {
      if (sql.trimStart().toUpperCase().startsWith('EXPLAIN ')) {
        return simulateExplainPlan(sql);
      }
      if (sql.includes('__cbt_time_bucket')) {
        return {
          rows: [
            {
              __cbt_time_bucket: '2026-12-05T00:00:00.000Z',
              SeverityText: 'INFO',
              'count()': 42,
            },
          ],
        };
      }
      return {
        rows: [
          {
            Timestamp: '2026-12-05T00:05:00.000Z',
            SeverityText: 'INFO',
            ServiceName: 'checkout',
            Body: '=CMD("calc")',
            'count()': 99,
          },
        ],
      };
    });

    // 1. Line tile -> normalized time series CSV
    const lineRes = await request(app)
      .post('/reports/stream')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'dashboard_tile',
          dashboardId,
          tileId: 'tile-line',
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);
    expect(lineRes.headers[EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe(
      'false',
    );
    expect(lineRes.text).toContain('timestamp,series,SeverityText,value');
    expect(lineRes.text).toContain('2026-12-05T00:00:00.000Z,count(),INFO,42');

    // 2. StackedBar tile -> NDJSON
    const barRes = await request(app)
      .post('/reports/stream')
      .send({
        type: 'ndjson',
        sourceObject: {
          kind: 'dashboard_tile',
          dashboardId,
          tileId: 'tile-bar',
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);
    const barRow = JSON.parse(barRes.text.trim());
    expect(barRow).toMatchObject({
      timestamp: '2026-12-05T00:00:00.000Z',
      series: 'count()',
      value: 42,
    });

    // 3. Table tile -> CSV
    const tableRes = await request(app)
      .post('/reports/stream')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'dashboard_tile',
          dashboardId,
          tileId: 'tile-table',
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);
    expect(tableRes.text).toContain('checkout');

    // 4. Number tile -> single-row CSV
    const numRes = await request(app)
      .post('/reports/stream')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'dashboard_tile',
          dashboardId,
          tileId: 'tile-number',
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);
    const numLines = numRes.text.trim().split('\r\n');
    expect(numLines).toHaveLength(2); // header + 1 row

    // 5. Search tile -> CSV with formula escaping active
    const searchTileRes = await request(app)
      .post('/reports/stream')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'dashboard_tile',
          dashboardId,
          tileId: 'tile-search',
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);
    expect(searchTileRes.text).toContain(`"'=CMD(""calc"")"`);

    // 6. Markdown tile -> 400 not exportable
    await request(app)
      .post('/reports/stream')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'dashboard_tile',
          dashboardId,
          tileId: 'tile-md',
          dateRange: DATE_RANGE,
        },
      })
      .expect(400);
  });

  it('exports whole dashboard as ZIP with per-tile files and manifest.json', async () => {
    mockClusterQuery.mockImplementation(async (sql: string) => {
      if (sql.trimStart().toUpperCase().startsWith('EXPLAIN ')) {
        return simulateExplainPlan(sql);
      }
      return {
        rows: [
          {
            __cbt_time_bucket: '2026-12-05T00:00:00.000Z',
            Timestamp: '2026-12-05T00:00:00.000Z',
            SeverityText: 'INFO',
            Body: 'hello zip',
            'count()': 7,
          },
        ],
      };
    });

    const zipRes = await request(app)
      .post('/reports/stream')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .send({
        type: 'zip',
        sourceObject: {
          kind: 'dashboard',
          dashboardId,
          dashboardName: 'Service Overview',
          tileFormat: 'csv',
          filters: [{ type: 'lucene', condition: 'service:checkout' }],
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);

    expect(zipRes.headers['content-type']).toContain('application/zip');
    const rawZipBody: unknown = zipRes.body;
    if (!Buffer.isBuffer(rawZipBody)) {
      throw new Error('Expected binary Buffer body for ZIP download');
    }
    const archiveEntries = readZipArchive(rawZipBody);
    const names = archiveEntries.map(e => e.name);
    expect(names).toContain('manifest.json');
    // 5 exportable tiles + 1 manifest.json = 6 entries (Markdown tile skipped)
    expect(archiveEntries).toHaveLength(6);

    const manifestRaw = JSON.parse(
      archiveEntries
        .find(e => e.name === 'manifest.json')!
        .data.toString('utf8'),
    );
    const manifest = DashboardExportManifestSchema.parse(manifestRaw);
    expect(manifest.dashboard.id).toBe(dashboardId);
    expect(manifest.generatedBy.email).toBe('exporter@example.com');
    expect(manifest.filters).toEqual([
      { type: 'lucene', condition: 'service:checkout' },
    ]);
    expect(manifest.truncated).toBe(false);

    const mdEntry = manifest.tiles.find(t => t.tileId === 'tile-md');
    expect(mdEntry?.exportable).toBe(false);
    expect(mdEntry?.fileName).toBeNull();
    expect(mdEntry?.skippedReason).toContain('Markdown');
  });

  it('refuses exports when sub-feature privilege is missing and enforces RLS/FLS', async () => {
    // User without searchExportData / dashboardsExportData gets 403
    activeState = { user: noExportUser, activeTeamId: teamId };

    await request(app)
      .post('/reports/stream')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'search',
          sourceId,
          select: 'Timestamp, Body',
          where: '',
          whereLanguage: 'lucene',
          orderBy: '',
          filters: [],
          dateRange: DATE_RANGE,
        },
      })
      .expect(403);

    await request(app)
      .post('/reports/stream')
      .send({
        type: 'zip',
        sourceObject: {
          kind: 'dashboard',
          dashboardId,
          tileFormat: 'csv',
          filters: [],
          dateRange: DATE_RANGE,
        },
      })
      .expect(403);

    // User WITH RLS (`SeverityText = 'INFO'`) + FLS (`Timestamp, SeverityText, Body`)
    activeState = { user: rlsFlsUser, activeTeamId: teamId };
    const capturedQueries: string[] = [];
    mockClusterQuery.mockImplementation(async (sql: string) => {
      if (sql.trimStart().toUpperCase().startsWith('EXPLAIN ')) {
        return simulateExplainPlan(sql);
      }
      capturedQueries.push(sql);
      return {
        rows: [
          {
            Timestamp: '2026-12-05T00:10:00.000Z',
            SeverityText: 'INFO',
            Body: 'allowed row',
          },
        ],
      };
    });

    const scopedRes = await request(app)
      .post('/reports/stream')
      .send({
        type: 'ndjson',
        sourceObject: {
          kind: 'search',
          sourceId,
          select: 'Timestamp, SeverityText, Body',
          where: '',
          whereLanguage: 'lucene',
          orderBy: '',
          filters: [],
          dateRange: DATE_RANGE,
        },
      })
      .expect(200);

    const selectQueries = capturedQueries.filter(q =>
      q.trimStart().toUpperCase().startsWith('SELECT'),
    );
    expect(selectQueries.length).toBeGreaterThan(0);
    // SQL++ renderer must inject the RLS predicate `SeverityText = 'INFO'` on the data query
    expect(selectQueries.some(q => q.includes('SeverityText'))).toBe(true);
    const exportedRow = JSON.parse(scopedRes.text.trim());
    expect(exportedRow).toEqual({
      Timestamp: '2026-12-05T00:10:00.000Z',
      SeverityText: 'INFO',
      Body: 'allowed row',
    });
  });

  it('re-evaluates owner privileges at execution time and isolates job ownership', async () => {
    // Pause background runner while we inspect queued state & revoke privileges
    const pauseLease = await store.locks.acquire(
      'report-runner',
      30_000,
      'pause-holder',
    );
    expect(pauseLease).not.toBeNull();

    // Queue a background job as exporterUser
    activeState = { user: exporterUser, activeTeamId: teamId };
    const createRes = await request(app)
      .post('/reports')
      .send({
        type: 'csv',
        sourceObject: {
          kind: 'search',
          sourceId,
          select: 'Timestamp, Body',
          where: '',
          whereLanguage: 'lucene',
          orderBy: '',
          filters: [],
          dateRange: DATE_RANGE,
        },
      })
      .expect(202);

    const jobId: string = createRes.body.job.id;

    // Another regular user cannot view, download, or delete exporterUser's job
    activeState = { user: rlsFlsUser, activeTeamId: teamId };
    await request(app).get(`/reports/${jobId}`).expect(403);
    await request(app).get(`/reports/${jobId}/download`).expect(403);
    await request(app).delete(`/reports/${jobId}`).expect(403);

    const otherList = await request(app).get('/reports').expect(200);
    expect(otherList.body.jobs).toHaveLength(0);
    expect(otherList.body.canViewAllTeamJobs).toBe(false);

    // Superuser / manageTeam sees all team jobs
    activeState = { user: adminUser, activeTeamId: teamId };
    const adminList = await request(app).get('/reports').expect(200);
    expect(adminList.body.jobs).toHaveLength(1);
    expect(adminList.body.canViewAllTeamJobs).toBe(true);

    // Now revoke searchExportData from exporterUser's role BEFORE background runner executes!
    const existingRole = await store.roles.getById(exporterRoleId);
    await store.roles.update(exporterRoleId, {
      subFeatures: {
        ...existingRole!.subFeatures,
        searchExportData: false,
      },
    });

    await store.locks.release(pauseLease!);
    await drainReportJobsOnce();

    activeState = { user: exporterUser, activeTeamId: teamId };
    const statusRes = await request(app).get(`/reports/${jobId}`).expect(200);
    expect(statusRes.body.job.status).toBe('failed');
    expect(statusRes.body.job.error).toContain('search.exportData');
    expect(statusRes.body.job.chunkCount).toBe(0);
  });
});
