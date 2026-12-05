import {
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import {
  AlertErrorType,
  AlertThresholdType,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import request from 'supertest';

import apiApp from '@/api-app';
import { createOrgApiKey } from '@/controllers/orgApiKey';
import { DataClient } from '@/dataClient';
import { setMetadataStoreForTests } from '@/metadata';
import { newId } from '@/metadata/ids';
import { AlertSource, AlertState } from '@/metadata/schemas/alert';
import type { ISource } from '@/metadata/schemas/source';
import type { IUser } from '@/metadata/schemas/user';
import { runPendingMigrations } from '@/metadata/schemaVersion';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { recordAudit } from '@/rbac';
import { processAlert } from '@/tasks/checkAlerts';
import type {
  AlertDetails,
  AlertProvider,
} from '@/tasks/checkAlerts/providers';
import { AlertTaskType } from '@/tasks/checkAlerts/providers';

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

describe('Phase A2: RBAC enforcement, security admin, guards, alert run-as & audit', () => {
  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('enforces the role × route matrix across viewer, editor, admin, superuser, custom role, and scoped org API key', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const appTeam = await store.teams.create({ name: 'Product', roleIds: [] });

    const customRole = await store.roles.create({
      name: 'Dashboards Only',
      description: 'Read dashboards only',
      features: buildFeaturesMap('none', { dashboards: 'read' }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: ['logs-*'], privileges: ['read'] }],
      systemKeyspaces: false,
    });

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
      teamId: appTeam._id,
      userId: superuser._id,
      roleIds: ['admin'],
    });

    const teamAdmin = await store.users.register(
      {
        email: 'admin@acme.io',
        team: appTeam._id,
        isSuperuser: false,
        roleIds: ['admin'],
      },
      'Password123!',
    );
    const editor = await store.users.register(
      {
        email: 'editor@acme.io',
        team: appTeam._id,
        isSuperuser: false,
        roleIds: ['editor'],
      },
      'Password123!',
    );
    const viewer = await store.users.register(
      {
        email: 'viewer@acme.io',
        team: appTeam._id,
        isSuperuser: false,
        roleIds: ['viewer'],
      },
      'Password123!',
    );
    const customUser = await store.users.register(
      {
        email: 'custom@acme.io',
        team: appTeam._id,
        isSuperuser: false,
        roleIds: [customRole._id],
      },
      'Password123!',
    );

    const state: { user?: IUser; activeTeamId?: string } = {
      activeTeamId: appTeam._id,
    };
    const app = createSessionHarness(() => state);

    // 1. Viewer: can read dashboards/sources/webhooks, CANNOT create dashboards, rotate team key, manage org keys, or access /security/users
    state.user = viewer;
    await request(app).get('/dashboards').expect(200);
    await request(app).get('/sources').expect(200);
    await request(app).get('/webhooks').query({ service: 'slack' }).expect(200);
    await request(app)
      .post('/dashboards')
      .send({ name: 'Blocked', tiles: [], tags: [] })
      .expect(403);
    await request(app).patch('/team/apiKey').expect(403);
    await request(app).get('/team/api-keys').expect(403);
    await request(app).get('/security/users').expect(403);

    // 2. Editor: can create dashboards, CANNOT create connections/sources or manage team/security
    state.user = editor;
    const dashRes = await request(app)
      .post('/dashboards')
      .send({ name: 'Team Dash', tiles: [], tags: [] })
      .expect(200);
    expect(dashRes.body.name).toBe('Team Dash');
    await request(app)
      .post('/connections')
      .send({
        name: 'Cluster',
        host: 'couchbase://localhost',
        username: 'u',
        password: 'p',
      })
      .expect(403);
    await request(app)
      .patch('/team/name')
      .send({ name: 'Renamed' })
      .expect(403);
    await request(app).get('/team/api-keys').expect(403);
    await request(app).get('/security/users').expect(403);

    // 3. Team Admin: can manage team name, team API key, org API keys, CANNOT manage global security (/security/users, POST /security/roles)
    state.user = teamAdmin;
    await request(app)
      .patch('/team/name')
      .send({ name: 'Product Ops' })
      .expect(200);
    await request(app).get('/team/api-keys').expect(200);
    await request(app).get('/security/roles').expect(200); // allowed for role picker
    await request(app).get('/security/users').expect(403);
    await request(app)
      .post('/security/roles')
      .send({ name: 'Escalated', features: {} })
      .expect(403);

    // Privilege escalation refusal: teamAdmin CANNOT mint an org API key with `superuser`
    await request(app)
      .post('/team/api-keys')
      .send({
        description: 'Escalation attempt',
        expiry: 'never',
        roleIds: ['superuser'],
      })
      .expect(403);

    // Team Admin CAN mint an org API key scoped to `viewer`
    const keyRes = await request(app)
      .post('/team/api-keys')
      .send({
        description: 'Read-only CI key',
        expiry: 'never',
        roleIds: ['viewer'],
      })
      .expect(200);
    expect(keyRes.body.roleIds).toEqual(['viewer']);
    const viewerOrgKey: string = keyRes.body.key;

    // 4. Custom role: can GET /dashboards, CANNOT GET /sources or /webhooks
    state.user = customUser;
    await request(app).get('/dashboards').expect(200);
    await request(app).get('/sources').expect(403);
    await request(app).get('/webhooks').query({ service: 'slack' }).expect(403);

    // 5. Superuser: full access to /security/users, /security/roles, /security/audit-logs
    state.user = superuser;
    const usersRes = await request(app).get('/security/users').expect(200);
    expect(usersRes.body.data.length).toBeGreaterThanOrEqual(5);

    // 6. Scoped Org API key on External API v2: GET /api/v2/dashboards -> 200, POST /api/v2/dashboards -> 403
    await request(apiApp)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${viewerOrgKey}`)
      .expect(200);
    await request(apiApp)
      .post('/api/v2/dashboards')
      .set('Authorization', `Bearer ${viewerOrgKey}`)
      .send({ name: 'Denied via org key', tiles: [], tags: [] })
      .expect(403);

    // Runtime intersection: if creator (`teamAdmin`) loses access to `dashboards` (e.g. switched to empty role),
    // the org API key immediately loses `dashboards: read` too!
    const emptyRole = await store.roles.create({
      name: 'No Access',
      description: 'Zero features',
      features: buildFeaturesMap('none'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [],
      systemKeyspaces: false,
    });
    await store.memberships.setRoles(appTeam._id, teamAdmin._id, [
      emptyRole._id,
    ]);

    await request(apiApp)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${viewerOrgKey}`)
      .expect(403);
  });

  it('protects built-in roles, Admin team, and the last superuser, and records redacted audit events', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const founder = await store.users.register(
      {
        email: 'founder@acme.io',
        team: adminTeam._id,
        isSuperuser: true,
        roleIds: ['superuser'],
      },
      'Password123!',
    );

    const app = createSessionHarness(() => ({
      user: founder,
      activeTeamId: adminTeam._id,
    }));

    // Built-in roles are immutable
    await request(app)
      .put('/security/roles/viewer')
      .send({ name: 'Hacked Viewer' })
      .expect(403);
    await request(app).delete('/security/roles/viewer').expect(403);

    // Custom role CRUD works and emits audit logs
    const createdRole = await request(app)
      .post('/security/roles')
      .send({
        name: 'Triage Engineer',
        description: 'Search and traces',
        features: buildFeaturesMap('none', { search: 'read', traces: 'read' }),
        sourceGrants: [{ sourcePatterns: ['otel-*'], privileges: ['read'] }],
      })
      .expect(201);
    expect(createdRole.body.data.name).toBe('Triage Engineer');

    const roleId: string = createdRole.body.data.id;
    await request(app)
      .put(`/security/roles/${roleId}`)
      .send({ description: 'Updated description' })
      .expect(200);
    await request(app).delete(`/security/roles/${roleId}`).expect(204);

    // Admin team cannot lose `superuser` or be deleted
    await request(app)
      .patch(`/security/teams/${adminTeam._id}`)
      .send({ roleIds: ['viewer'] })
      .expect(409);
    await request(app).delete(`/security/teams/${adminTeam._id}`).expect(409);

    // Self-disable and self-delete are blocked (400)
    await request(app)
      .patch(`/security/users/${founder._id}`)
      .send({ isDisabled: true })
      .expect(400);
    await request(app).delete(`/security/users/${founder._id}`).expect(400);

    // Delegated security admin (manageSecurity without superuser) cannot disable, delete, or remove the last superuser (409)
    const secTeam = await store.teams.create({ name: 'SecOps', roleIds: [] });
    const secRole = await store.roles.create({
      name: 'Security Admin',
      description: 'Manage security without superuser',
      features: buildFeaturesMap('none'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: true },
      sourceGrants: [],
      systemKeyspaces: false,
    });
    const secAdmin = await store.users.register(
      {
        email: 'secops@acme.io',
        team: secTeam._id,
        isSuperuser: false,
        roleIds: [secRole._id],
      },
      'Password123!',
    );
    const secApp = createSessionHarness(() => ({
      user: secAdmin,
      activeTeamId: secTeam._id,
    }));

    await request(secApp)
      .patch(`/security/users/${founder._id}`)
      .send({ isDisabled: true })
      .expect(409);
    await request(secApp).delete(`/security/users/${founder._id}`).expect(409);
    await request(secApp)
      .delete(`/security/teams/${adminTeam._id}/members/${founder._id}`)
      .expect(409);

    // Audit log redacts sensitive fields and filters by action
    await recordAudit({
      action: 'test.secret_check',
      outcome: 'allow',
      actorType: 'user',
      actorId: founder._id,
      actorEmail: founder.email,
      details: {
        password: 'SuperSecretPassword!',
        token: 'secret-token-value',
        safeNote: 'kept',
      },
    });

    const auditRes = await request(app)
      .get('/security/audit-logs')
      .query({ action: 'test.secret_check' })
      .expect(200);
    expect(auditRes.body.data).toHaveLength(1);
    expect(auditRes.body.data[0].details).toEqual({
      password: '[REDACTED]',
      token: '[REDACTED]',
      safeNote: 'kept',
    });
  });

  it('transitions alerts to INVALID_ALERT error state when the runAs user loses access', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.create({ name: 'Alerts Team', roleIds: [] });
    const author = await store.users.register(
      {
        email: 'oncall@acme.io',
        team: team._id,
        isSuperuser: false,
        roleIds: ['editor'],
      },
      'Password123!',
    );

    const alert = await store.alerts.create(team._id, {
      channel: { type: 'webhook', webhookId: newId() },
      channels: [{ type: 'webhook', webhookId: newId() }],
      interval: '5m',
      source: AlertSource.SAVED_SEARCH,
      savedSearch: newId(),
      threshold: 5,
      thresholdType: AlertThresholdType.ABOVE,
      createdBy: author._id,
      runAs: author._id,
    });

    // Disable the runAs user so they lose access
    await store.users.setDisabled(author._id, true);

    const recordedErrors: { alertId: string; errors: unknown[] }[] = [];
    const stubDataClient = new DataClient({});
    const queryChartConfigMock = jest
      .spyOn(stubDataClient, 'queryChartConfig')
      .mockRejectedValue(new Error('should not execute query'));

    const stubSource: ISource = {
      id: newId(),
      team: team._id,
      kind: SourceKind.Log,
      name: 'app-logs',
      connection: newId(),
      from: { databaseName: 'b', scopeName: '_default', tableName: 'logs' },
      timestampValueExpression: 'TimestampTime',
      defaultTableSelectExpression: 'Body',
    };

    const details: AlertDetails = {
      taskType: AlertTaskType.SAVED_SEARCH,
      alert: { ...alert, state: AlertState.OK },
      previousMap: new Map(),
      source: stubSource,
      savedSearch: {
        _id: newId(),
        id: newId(),
        team: team._id,
        name: 'Errors',
        where: 'SeverityText:ERROR',
        whereLanguage: 'lucene',
        select: 'Body',
        orderBy: 'TimestampTime DESC',
        tags: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    };

    const stubProvider: AlertProvider = {
      init: async () => {},
      asyncDispose: async () => {},
      getAlertTasks: async () => [],
      buildLogSearchLink: () => 'http://localhost/search',
      buildChartLink: () => 'http://localhost/dashboards',
      buildChartExplorerLink: () => 'http://localhost/chart',
      updateAlertState: async () => {},
      recordAlertErrors: async (alertId, errors) => {
        recordedErrors.push({ alertId, errors });
      },
      getWebhooks: async () => new Map(),
      getDataClient: async () => {
        throw new Error('not called');
      },
    };

    await processAlert(
      new Date('2026-12-04T12:10:00.000Z'),
      details,
      stubDataClient,
      stubSource.connection,
      stubProvider,
      new Map(),
    );

    expect(queryChartConfigMock).not.toHaveBeenCalled();
    expect(recordedErrors).toHaveLength(1);
    expect(recordedErrors[0]).toMatchObject({
      alertId: alert.id,
      errors: [
        expect.objectContaining({
          type: AlertErrorType.INVALID_ALERT,
          message: expect.stringContaining('run-as principal'),
        }),
      ],
    });
  });

  it('migrates v2 metadata role names and org API key roles to v3 idempotently', async () => {
    const now = () => new Date('2026-12-04T12:00:00.000Z');
    const store = createMemoryStore({ now });
    setMetadataStoreForTests(store);

    await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
      schemaVersion: 2,
      provisionedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const secondTeam = await store.teams.create({
      name: 'Platform',
      roleIds: ['member'],
    });

    const ownerUser = await store.users.register(
      {
        email: 'owner@acme.io',
        team: secondTeam._id,
        roleIds: ['owner'],
      },
      'Password123!',
    );
    const memberUser = await store.users.register(
      {
        email: 'dev@acme.io',
        team: secondTeam._id,
        roleIds: ['member'],
      },
      'Password123!',
    );

    const orgKey = await createOrgApiKey(secondTeam._id, ownerUser._id, {
      description: 'Legacy v2 org key',
      expiry: 'never',
      roleIds: [],
    });

    const v = await runPendingMigrations(store, { now, appVersion: '1.2.0' });
    expect(v).toBe(METADATA_SCHEMA_VERSION);

    expect((await store.teams.getById(adminTeam._id))?.roleIds).toContain(
      'superuser',
    );
    expect((await store.teams.getById(secondTeam._id))?.roleIds).toEqual([
      'editor',
    ]);
    expect(
      (await store.memberships.get(secondTeam._id, ownerUser._id))?.roleIds,
    ).toEqual(['admin']);
    expect(
      (await store.memberships.get(secondTeam._id, memberUser._id))?.roleIds,
    ).toEqual(['editor']);
    expect((await store.users.getById(orgKey.doc._id))?.roleIds).toEqual([
      'editor',
      'admin',
    ]);

    // Idempotent re-run
    await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
      schemaVersion: 2,
      provisionedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    await runPendingMigrations(store, { now, appVersion: '1.2.0' });
    expect(
      (await store.memberships.get(secondTeam._id, ownerUser._id))?.roleIds,
    ).toEqual(['admin']);
  });
});
