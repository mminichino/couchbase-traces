import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import {
  DisplayType,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import request from 'supertest';

import apiApp from '@/api-app';
import { setMetadataStoreForTests } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';
import { isUserAuthenticated } from '@/middleware/auth';
import { clearExplainPlanCache } from '@/rbac';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';
import {
  isAllowedRenderSessionRequest,
  type RenderSessionScope,
} from '@/reporting/renderSession';
import {
  consumeRenderToken,
  hashRenderToken,
  mintRenderToken,
  renderTokenStorageKey,
} from '@/reporting/renderTokens';

type SessionHolder = {
  renderSession?: RenderSessionScope;
  activeTeamId?: string;
};

function createHarness(
  getState: () => {
    user?: IUser;
    activeTeamId?: string;
    sessionState: SessionHolder;
  },
) {
  const wrapper = express();
  wrapper.use((req, _res, next) => {
    const state = getState();
    req.user = state.user ? { ...state.user } : undefined;
    const sessionObj = {
      get renderSession() {
        return state.sessionState.renderSession;
      },
      set renderSession(v: RenderSessionScope | undefined) {
        state.sessionState.renderSession = v;
      },
      get activeTeamId() {
        return state.sessionState.activeTeamId ?? state.activeTeamId;
      },
      set activeTeamId(v: string | undefined) {
        state.sessionState.activeTeamId = v;
      },
      cookie: {
        domain: undefined as string | undefined,
        secure: false,
        maxAge: 60_000,
      },
      regenerate: (cb: (err?: unknown) => void) => {
        state.sessionState.renderSession = undefined;
        cb();
      },
      save: (cb?: (err?: unknown) => void) => cb?.(),
      destroy: (cb?: (err?: unknown) => void) => {
        state.sessionState.renderSession = undefined;
        cb?.();
      },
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

describe('Phase A8: Render tokens, read-only render sessions, and reporter worker API', () => {
  let store: MemoryStore;
  let teamId: string;
  let sourceId: string;
  let dashboardAId: string;
  let dashboardBId: string;
  let pdfRoleId: string;
  let pdfUser: IUser;
  let noPdfUser: IUser;
  let activeState: {
    user?: IUser;
    activeTeamId?: string;
    sessionState: SessionHolder;
  };
  let app: express.Express;

  const REPORTER_TOKEN = 'test-reporter-token-0123456789abcdef0123456789';
  const DATE_RANGE: [string, string] = [
    '2026-12-05T00:00:00.000Z',
    '2026-12-05T01:00:00.000Z',
  ];

  beforeEach(async () => {
    clearExplainPlanCache();
    process.env.CBT_REPORTER_TOKEN = REPORTER_TOKEN;
    process.env.CBT_RENDER_TOKEN_TTL_SECONDS = '120';
    process.env.CBT_REPORT_RENDER_TIMEOUT_MS = '60000';

    store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.create({
      name: 'Visual Export Team',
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

    const dashA = await store.dashboards.create(teamId, {
      name: 'Latency Overview',
      tiles: [
        {
          id: 'tile-1',
          x: 0,
          y: 0,
          w: 12,
          h: 8,
          config: {
            name: 'Error Count',
            source: sourceId,
            displayType: DisplayType.Line,
            select: [
              {
                aggFn: 'count',
                aggCondition: '',
                aggConditionLanguage: 'lucene',
                valueExpression: '',
              },
            ],
            where: '',
            whereLanguage: 'lucene',
            groupBy: '',
          },
        },
      ],
      tags: ['prod'],
    });
    dashboardAId = dashA._id;

    const dashB = await store.dashboards.create(teamId, {
      name: 'Confidential Billing Dashboard',
      tiles: [],
      tags: ['finance'],
    });
    dashboardBId = dashB._id;

    const pdfRole = await store.roles.create({
      name: 'pdf-exporter-role',
      description: 'Can export dashboard PDF and PNG',
      features: buildFeaturesMap('none', { dashboards: 'read' }),
      subFeatures: {
        dashboardsExportData: false,
        dashboardsExportPdf: true,
        searchExportData: false,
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
    pdfRoleId = pdfRole._id;

    const noPdfRole = await store.roles.create({
      name: 'viewer-no-pdf-role',
      description: 'Viewer without PDF export',
      features: buildFeaturesMap('none', { dashboards: 'read' }),
      subFeatures: {
        dashboardsExportData: false,
        dashboardsExportPdf: false,
        searchExportData: false,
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

    pdfUser = await store.users.register(
      {
        email: 'pdf@cbt.test',
        name: 'PDF Exporter',
        team: teamId,
        isSuperuser: false,
        roleIds: [pdfRoleId],
      },
      'Password123!',
    );

    noPdfUser = await store.users.register(
      {
        email: 'viewer@cbt.test',
        name: 'Viewer Only',
        team: teamId,
        isSuperuser: false,
        roleIds: [noPdfRole._id],
      },
      'Password123!',
    );

    activeState = {
      user: pdfUser,
      activeTeamId: teamId,
      sessionState: {},
    };
    app = createHarness(() => activeState);
  });

  afterEach(() => {
    delete process.env.CBT_REPORTER_TOKEN;
    delete process.env.CBT_RENDER_TOKEN_TTL_SECONDS;
    delete process.env.CBT_REPORT_RENDER_TIMEOUT_MS;
  });

  describe('Render token lifetime, hashing, binding, and single-use CAS', () => {
    it('stores only SHA-256 digest at rest, caps TTL at <= 300s, and rejects replay', async () => {
      const now = new Date();
      const { token, expiresAt } = await mintRenderToken(
        {
          jobId: 'job-123',
          userId: pdfUser._id,
          teamId,
          dashboardId: dashboardAId,
          ttlSeconds: 9999, // must clamp to 300s
          now,
        },
        store.kv,
      );

      expect(token.length).toBeGreaterThanOrEqual(32);
      expect(Date.parse(expiresAt) - now.getTime()).toBe(300_000);

      // Raw token must never exist as a KV key; only SHA-256 digest key exists
      const rawLookup = await store.kv.get('system', `render_tok::${token}`);
      expect(rawLookup).toBeNull();
      const hashedLookup = await store.kv.get(
        'system',
        renderTokenStorageKey(token),
      );
      expect(hashedLookup).not.toBeNull();
      expect(renderTokenStorageKey(token)).toContain(hashRenderToken(token));

      // First consumption succeeds and returns bound metadata
      const consumed = await consumeRenderToken(token, {
        kv: store.kv,
        now: new Date(now.getTime() + 60_000),
      });
      expect(consumed).toMatchObject({
        type: 'render_token',
        jobId: 'job-123',
        userId: pdfUser._id,
        teamId,
        dashboardId: dashboardAId,
      });

      // Replay (second consumption) must return null
      const replay = await consumeRenderToken(token, {
        kv: store.kv,
        now: new Date(now.getTime() + 61_000),
      });
      expect(replay).toBeNull();
    });

    it('rejects expired and malformed render tokens', async () => {
      const mintedAt = new Date();
      const { token } = await mintRenderToken(
        {
          jobId: 'job-exp',
          userId: pdfUser._id,
          teamId,
          dashboardId: dashboardAId,
          ttlSeconds: 60,
          now: mintedAt,
        },
        store.kv,
      );

      const expiredResult = await consumeRenderToken(token, {
        kv: store.kv,
        now: new Date(mintedAt.getTime() + 61_000),
      });
      expect(expiredResult).toBeNull();

      expect(await consumeRenderToken('short', { kv: store.kv })).toBeNull();
    });
  });

  describe('Read-only render session request guard', () => {
    const scope: RenderSessionScope = {
      jobId: 'job-1',
      userId: 'user-1',
      teamId: 'team-1',
      dashboardId: 'dash-allowed',
      expiresAt: Date.now() + 60_000,
    };

    it('permits only read-only endpoints for the scoped dashboard', () => {
      expect(
        isAllowedRenderSessionRequest(
          { method: 'GET', baseUrl: '/dashboards', path: '/dash-allowed' },
          scope,
        ),
      ).toBe(true);
      expect(
        isAllowedRenderSessionRequest(
          { method: 'GET', baseUrl: '/dashboards', path: '/' },
          scope,
        ),
      ).toBe(true);
      expect(
        isAllowedRenderSessionRequest(
          { method: 'POST', baseUrl: '/couchbase', path: '/query' },
          scope,
        ),
      ).toBe(true);
      expect(
        isAllowedRenderSessionRequest(
          { method: 'POST', baseUrl: '/couchbase', path: '/query-config' },
          scope,
        ),
      ).toBe(true);

      // Refuses reading another dashboard
      expect(
        isAllowedRenderSessionRequest(
          { method: 'GET', baseUrl: '/dashboards', path: '/dash-other' },
          scope,
        ),
      ).toBe(false);

      // Refuses team member enumeration
      expect(
        isAllowedRenderSessionRequest(
          { method: 'GET', baseUrl: '/team', path: '/members' },
          scope,
        ),
      ).toBe(false);

      // Refuses every write/mutation endpoint
      for (const reqSpec of [
        { method: 'POST', baseUrl: '/dashboards', path: '/' },
        { method: 'PUT', baseUrl: '/dashboards', path: '/dash-allowed' },
        { method: 'DELETE', baseUrl: '/dashboards', path: '/dash-allowed' },
        { method: 'POST', baseUrl: '/alerts', path: '/' },
        { method: 'POST', baseUrl: '/reports', path: '/' },
        { method: 'POST', baseUrl: '/couchbase', path: '/drop' },
      ]) {
        expect(isAllowedRenderSessionRequest(reqSpec, scope)).toBe(false);
      }
    });
  });

  describe('End-to-end worker claim, session exchange, security gates, and resilience', () => {
    it('enforces dashboardsExportPdf privilege when queueing PDF/PNG jobs', async () => {
      activeState.user = noPdfUser;
      const denied = await request(app)
        .post('/reports')
        .send({
          type: 'pdf',
          sourceObject: {
            kind: 'dashboard',
            dashboardId: dashboardAId,
            dateRange: DATE_RANGE,
            layout: 'print',
            paperFormat: 'A4',
            landscape: false,
          },
        });
      expect(denied.status).toBe(403);
    });

    it('rejects worker requests without valid CBT_REPORTER_TOKEN', async () => {
      const noAuth = await request(app)
        .post('/internal/reporter/claim')
        .send({ workerId: 'worker-1' });
      expect(noAuth.status).toBe(401);

      const wrongAuth = await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', 'Bearer wrong-token-value')
        .send({ workerId: 'worker-1' });
      expect(wrongAuth.status).toBe(401);
    });

    it('claims queued PDF job, exchanges one-time render token into a read-only session, blocks cross-dashboard & write attempts, uploads chunks, and streams PDF', async () => {
      // 1. Queue PDF job as pdfUser
      const createRes = await request(app)
        .post('/reports')
        .send({
          type: 'pdf',
          sourceObject: {
            kind: 'dashboard',
            dashboardId: dashboardAId,
            dashboardName: 'Latency Overview',
            dateRange: DATE_RANGE,
            layout: 'print',
            paperFormat: 'A4',
            landscape: false,
          },
        });
      expect(createRes.status).toBe(202);
      const jobId: string = createRes.body.job.id;

      // 2. Worker claims job
      const claimRes = await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({ workerId: 'reporter-pod-1' });
      expect(claimRes.status).toBe(200);
      expect(claimRes.body.job.id).toBe(jobId);
      expect(claimRes.body.ownerDisplay).toBe('PDF Exporter');
      const renderToken: string = claimRes.body.renderToken;
      expect(renderToken.length).toBeGreaterThanOrEqual(32);

      // 3. Headless Chromium (unauthenticated) exchanges renderToken for session
      activeState = {
        user: undefined,
        activeTeamId: undefined,
        sessionState: {},
      };

      const exchangeRes = await request(app)
        .post('/reports/render-session')
        .send({ token: renderToken });
      expect(exchangeRes.status).toBe(200);
      expect(exchangeRes.body.dashboardId).toBe(dashboardAId);
      expect(activeState.sessionState.renderSession?.dashboardId).toBe(
        dashboardAId,
      );

      // 4. Token replay is immediately refused with 401
      const replayRes = await request(app)
        .post('/reports/render-session')
        .send({ token: renderToken });
      expect(replayRes.status).toBe(401);

      // 5. Render session can read scoped dashboard A, and GET /dashboards lists ONLY dashboard A
      const listRes = await request(app).get('/dashboards');
      expect(listRes.status).toBe(200);
      expect(listRes.body).toHaveLength(1);
      expect(listRes.body[0].id).toBe(dashboardAId);

      const getARes = await request(app).get(`/dashboards/${dashboardAId}`);
      expect(getARes.status).toBe(200);
      expect(getARes.body.name).toBe('Latency Overview');

      // 6. Render session is refused access to dashboard B (403)
      const getBRes = await request(app).get(`/dashboards/${dashboardBId}`);
      expect(getBRes.status).toBe(403);

      // 7. Render session is refused write mutations (403)
      const writeRes = await request(app)
        .post('/dashboards')
        .send({ name: 'Injected Dashboard', tiles: [], tags: [] });
      expect(writeRes.status).toBe(403);

      const deleteRes = await request(app).delete(
        `/dashboards/${dashboardAId}`,
      );
      expect(deleteRes.status).toBe(403);

      // 8. Worker uploads PDF binary chunk and completes job
      const fakePdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
      const chunkRes = await request(app)
        .put(`/internal/reporter/jobs/${jobId}/chunks/0`)
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .set('X-CBT-Worker-Id', 'reporter-pod-1')
        .set('Content-Type', 'application/octet-stream')
        .send(fakePdf);
      expect(chunkRes.status).toBe(200);

      const completeRes = await request(app)
        .post(`/internal/reporter/jobs/${jobId}/complete`)
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({
          workerId: 'reporter-pod-1',
          chunkCount: 1,
          sizeBytes: fakePdf.length,
        });
      expect(completeRes.status).toBe(200);
      expect(completeRes.body.job.status).toBe('completed');

      // 9. Owner downloads completed PDF artifact
      activeState = {
        user: pdfUser,
        activeTeamId: teamId,
        sessionState: {},
      };
      const downloadRes = await request(app)
        .get(`/reports/${jobId}/download`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('application/pdf');
      expect(Buffer.isBuffer(downloadRes.body)).toBe(true);
      if (Buffer.isBuffer(downloadRes.body)) {
        expect(Buffer.compare(downloadRes.body, fakePdf)).toBe(0);
      }
    });

    it('fails queued job at claim time if owner privileges were revoked after queueing', async () => {
      const createRes = await request(app)
        .post('/reports')
        .send({
          type: 'png',
          sourceObject: {
            kind: 'dashboard',
            dashboardId: dashboardAId,
            dateRange: DATE_RANGE,
            layout: 'preserve',
            paperFormat: 'A4',
            landscape: false,
          },
        });
      expect(createRes.status).toBe(202);
      const jobId: string = createRes.body.job.id;

      // Revoke pdfUser's role membership before worker claims the job
      await store.memberships.setRoles(teamId, pdfUser._id, []);

      const claimRes = await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({ workerId: 'reporter-pod-1' });
      // No valid runnable job left -> 204
      expect(claimRes.status).toBe(204);

      const failedJob = await store.reportJobs.get(teamId, jobId);
      expect(failedJob?.status).toBe('failed');
      expect(failedJob?.error).toMatch(/privilege|permission|export/i);
    });

    it('recovers crashed worker render once (attempts 1 -> 2) and fails permanently on second crash or timeout', async () => {
      // Queue job (maxAttempts = 2 for PDF/PNG)
      const createRes = await request(app)
        .post('/reports')
        .send({
          type: 'pdf',
          sourceObject: {
            kind: 'dashboard',
            dashboardId: dashboardAId,
            dateRange: DATE_RANGE,
            layout: 'preserve',
            paperFormat: 'Letter',
            landscape: true,
          },
        });
      expect(createRes.status).toBe(202);
      const jobId: string = createRes.body.job.id;

      // Attempt 1 claimed by worker-a
      const claim1 = await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({ workerId: 'worker-a' });
      expect(claim1.status).toBe(200);
      expect(claim1.body.job.attempts).toBe(1);

      // Simulate worker-a crash mid-render with retryable failure
      const fail1 = await request(app)
        .post(`/internal/reporter/jobs/${jobId}/fail`)
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({
          workerId: 'worker-a',
          error: 'Browser process exited unexpectedly',
          retryable: true,
        });
      expect(fail1.status).toBe(200);
      expect(fail1.body.requeued).toBe(true);

      // Attempt 2 claimed by worker-b
      const claim2 = await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({ workerId: 'worker-b' });
      expect(claim2.status).toBe(200);
      expect(claim2.body.job.id).toBe(jobId);
      expect(claim2.body.job.attempts).toBe(2);

      // Second crash exceeds maxAttempts (2) -> permanently failed with message
      const fail2 = await request(app)
        .post(`/internal/reporter/jobs/${jobId}/fail`)
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({
          workerId: 'worker-b',
          error: 'Browser process exited unexpectedly again',
          retryable: true,
        });
      expect(fail2.status).toBe(200);
      expect(fail2.body.requeued).toBe(false);

      const finalJob = await store.reportJobs.get(teamId, jobId);
      expect(finalJob?.status).toBe('failed');
      expect(finalJob?.error).toContain(
        'Browser process exited unexpectedly again',
      );
    });

    it('fails immediately without retry on non-retryable render timeout', async () => {
      const createRes = await request(app)
        .post('/reports')
        .send({
          type: 'pdf',
          sourceObject: {
            kind: 'dashboard',
            dashboardId: dashboardAId,
            dateRange: DATE_RANGE,
            layout: 'print',
            paperFormat: 'A4',
            landscape: false,
          },
        });
      const jobId: string = createRes.body.job.id;

      await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({ workerId: 'worker-timeout' });

      const failTimeout = await request(app)
        .post(`/internal/reporter/jobs/${jobId}/fail`)
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({
          workerId: 'worker-timeout',
          error:
            'Dashboard render timed out after 60000ms waiting for tile queries to settle.',
          retryable: false,
        });
      expect(failTimeout.status).toBe(200);
      expect(failTimeout.body.requeued).toBe(false);

      const job = await store.reportJobs.get(teamId, jobId);
      expect(job?.status).toBe('failed');
      expect(job?.error).toContain('timed out');
    });

    it('preserves rowFilter and fieldGrant on the render session for row-filtered users', async () => {
      const rlsRole = await store.roles.create({
        name: 'rls-pdf-exporter',
        description: 'Row-filtered PDF exporter',
        features: buildFeaturesMap('none', { dashboards: 'read' }),
        subFeatures: {
          dashboardsExportData: false,
          dashboardsExportPdf: true,
          searchExportData: false,
        },
        teamAdmin: { manageTeam: false, manageSecurity: false },
        sourceGrants: [
          {
            sourcePatterns: ['App Logs'],
            privileges: ['read'],
            rowFilter: {
              language: 'sqlpp',
              expression: "d.ResourceAttributes.`tenant.id` = 'acme'",
            },
            fieldGrant: {
              allow: ['Timestamp', 'SeverityText'],
            },
          },
        ],
        systemKeyspaces: false,
      });
      const rlsUser = await store.users.register(
        {
          email: 'rls-pdf@cbt.test',
          name: 'RLS PDF User',
          team: teamId,
          isSuperuser: false,
          roleIds: [rlsRole._id],
        },
        'Password123!',
      );

      activeState = {
        user: rlsUser,
        activeTeamId: teamId,
        sessionState: {},
      };
      const createRes = await request(app)
        .post('/reports')
        .send({
          type: 'pdf',
          sourceObject: {
            kind: 'dashboard',
            dashboardId: dashboardAId,
            dateRange: DATE_RANGE,
            layout: 'print',
            paperFormat: 'A4',
            landscape: false,
          },
        });
      expect(createRes.status).toBe(202);

      const claimRes = await request(app)
        .post('/internal/reporter/claim')
        .set('Authorization', `Bearer ${REPORTER_TOKEN}`)
        .send({ workerId: 'worker-rls' });
      expect(claimRes.status).toBe(200);

      // Exchange render token into unauthenticated browser session
      activeState = {
        user: undefined,
        activeTeamId: undefined,
        sessionState: {},
      };
      const exchangeRes = await request(app)
        .post('/reports/render-session')
        .send({ token: claimRes.body.renderToken });
      expect(exchangeRes.status).toBe(200);

      // Verify any request hydrated by isUserAuthenticated carries the owner's RLS + FLS grants
      const captured: Array<
        NonNullable<
          Awaited<ReturnType<typeof resolveRequestEffectivePrivileges>>
        >
      > = [];
      const probeRouter = express.Router();
      probeRouter.get('/:id', async (req, res) => {
        const eff = await resolveRequestEffectivePrivileges(req);
        if (eff) captured.push(eff);
        res.json({ ok: true });
      });
      const probeApp = express();
      probeApp.use((req, _res, next) => {
        Object.assign(req, {
          isAuthenticated: () => false,
          session: { renderSession: activeState.sessionState.renderSession },
        });
        next();
      });
      probeApp.use('/dashboards', isUserAuthenticated, probeRouter);

      const probeRes = await request(probeApp).get(
        `/dashboards/${dashboardAId}`,
      );
      expect(probeRes.status).toBe(200);
      expect(captured).toHaveLength(1);
      expect(captured[0]?.sourceGrants).toHaveLength(1);
      expect(captured[0]?.sourceGrants[0]?.rowFilter?.expression).toBe(
        "d.ResourceAttributes.`tenant.id` = 'acme'",
      );
      expect(captured[0]?.sourceGrants[0]?.fieldGrant?.allow).toEqual([
        'Timestamp',
        'SeverityText',
      ]);
    });
  });
});
