import fs from 'node:fs';
import path from 'node:path';

import { COUCHBASE_LOG_SOURCE } from '@couchbase-traces/common-utils/dist/couchbase/defaultSources';
import {
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import {
  PresetDashboard,
  WebhookService,
} from '@couchbase-traces/common-utils/dist/types';
import type { SuperAgentTest } from 'supertest';
import { z } from 'zod';

import {
  getAgent,
  getLoggedInAgent,
  getServer,
  makeAlertInput,
  makeTile,
} from '@/fixtures';
import { getMetadataStore } from '@/metadata';
import { hashPassword } from '@/metadata/auth/password';
import { newId } from '@/metadata/ids';
import { runPendingMigrations } from '@/metadata/schemaVersion';
import { claimUnique, resolveUnique } from '@/metadata/unique';
import { TEAM_HEADER } from '@/middleware/auth';

const PASSWORD = 'TacoCat!2#4X';

type SeededTeamObjects = {
  teamId: string;
  connectionId: string;
  sourceId: string;
  webhookId: string;
  savedSearchId: string;
  dashboardId: string;
  alertId: string;
  presetFilterId: string;
  inviteId: string;
  orgKeyId: string;
  orgKeyToken: string;
};

async function seedIdenticalTeamObjects(
  agent: SuperAgentTest,
  teamId: string,
  inviteEmail: string,
  securityAdminAgent: SuperAgentTest = agent,
): Promise<SeededTeamObjects> {
  const connRes = await agent
    .post('/connections')
    .send({
      name: 'Shared Connection',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: 'dev-query-password',
      kind: 'couchbase',
    })
    .expect(200);

  const sourceRes = await agent
    .post('/sources')
    .send({
      ...COUCHBASE_LOG_SOURCE,
      name: 'Shared Logs',
      connection: connRes.body.id,
      from: { ...COUCHBASE_LOG_SOURCE.from, databaseName: 'otel' },
    })
    .expect(200);

  const webhookRes = await agent
    .post('/webhooks')
    .send({
      name: 'Shared Webhook',
      service: WebhookService.Slack,
      url: 'https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX',
      description: 'Shared team webhook',
      queryParams: {},
      headers: {},
      body: '{"text": "Alert"}',
    })
    .expect(200);
  const webhookId = webhookRes.body.data._id ?? webhookRes.body.data.id;

  const savedSearchRes = await agent
    .post('/saved-search')
    .send({
      name: 'Shared Search',
      select: 'Timestamp, ServiceName, Body',
      where: 'SeverityText:error',
      whereLanguage: 'lucene',
      source: sourceRes.body.id,
      orderBy: 'Timestamp DESC',
      tags: ['shared-tag'],
    })
    .expect(200);
  const savedSearchId = savedSearchRes.body._id ?? savedSearchRes.body.id;

  const tile = makeTile({ sourceId: sourceRes.body.id });
  const dashRes = await agent
    .post('/dashboards')
    .send({
      name: 'Shared Dashboard',
      tiles: [tile],
      tags: ['shared-tag'],
    })
    .expect(200);

  const alertRes = await agent
    .post('/alerts')
    .send(
      makeAlertInput({
        dashboardId: dashRes.body.id,
        tileId: tile.id,
        webhookId,
        displayName: 'Shared Alert',
      }),
    )
    .expect(200);
  const alertId = alertRes.body.data._id ?? alertRes.body.data.id;

  await agent
    .put('/favorites')
    .send({ resourceType: 'dashboard', resourceId: dashRes.body.id })
    .expect(200);

  await agent
    .put('/pinned-filters')
    .send({
      source: sourceRes.body.id,
      fields: ['ServiceName'],
      filters: { ServiceName: ['checkout'] },
    })
    .expect(200);

  const presetRes = await agent
    .post(`/dashboards/preset/${PresetDashboard.Services}/filter`)
    .send({
      filter: {
        id: newId(),
        presetDashboard: PresetDashboard.Services,
        source: sourceRes.body.id,
        name: 'Shared Preset Filter',
        type: 'QUERY_EXPRESSION',
        expression: 'ServiceName',
      },
    })
    .expect(200);

  await securityAdminAgent
    .post(`/security/teams/${teamId}/members`)
    .send({ email: inviteEmail, name: 'Pending Member' })
    .expect(200);
  const invList = await agent.get('/team/invitations').expect(200);
  const inviteId = invList.body.data.find(
    (i: { email: string }) => i.email === inviteEmail,
  )._id;

  const orgKeyRes = await agent
    .post('/team/api-keys')
    .send({ description: 'Shared Org Key', expiry: 'never' })
    .expect(200);

  return {
    teamId,
    connectionId: connRes.body.id,
    sourceId: sourceRes.body.id,
    webhookId,
    savedSearchId,
    dashboardId: dashRes.body.id,
    alertId,
    presetFilterId: presetRes.body.id ?? presetRes.body._id,
    inviteId,
    orgKeyId: orgKeyRes.body.id,
    orgKeyToken: orgKeyRes.body.key,
  };
}

function parseMcpToolText(rawBody: string, jsonBody: unknown): string {
  if (
    jsonBody &&
    typeof jsonBody === 'object' &&
    'result' in jsonBody &&
    jsonBody.result
  ) {
    return JSON.stringify(jsonBody.result);
  }
  const dataLine = rawBody
    .split('\n')
    .find(l => l.startsWith('data: '))
    ?.slice('data: '.length);
  if (dataLine) {
    return dataLine;
  }
  return rawBody;
}

describe('Phase A1: multi-team isolation across internal API, external v2, MCP, and lifecycle', () => {
  const server = getServer();

  beforeAll(async () => {
    await server.start();
  });

  afterEach(async () => {
    await server.clearDBs();
  });

  afterAll(async () => {
    await server.stop();
  });

  it('enforces complete isolation across internal routes, external API v2, and MCP tools for identically named objects', async () => {
    const {
      agent: adminAgent,
      team: teamA,
      user: adminUser,
    } = await getLoggedInAgent(server);

    // Create Team B via /security/teams and invite a Team-B-only user.
    const createTeamB = await adminAgent
      .post('/security/teams')
      .send({
        name: 'Payments',
        seedDefaults: false,
        memberUserIds: [adminUser._id],
      })
      .expect(201);
    const teamBId: string = createTeamB.body.id;

    const inviteBRes = await adminAgent
      .post(`/security/teams/${teamBId}/members`)
      .send({ email: 'bob@payments.example.com', name: 'Bob' })
      .expect(200);
    const inviteToken = new URL(inviteBRes.body.url).searchParams.get('token')!;

    const agentB = getAgent(server);
    await agentB
      .post(`/team/setup/${inviteToken}`)
      .send({ password: PASSWORD })
      .expect(303);

    // Non-admin user in Team B cannot access /security/teams.
    await agentB.get('/security/teams').expect(403);
    await agentB
      .post('/security/teams')
      .send({ name: 'Unauthorized' })
      .expect(403);

    // Seed IDENTICAL object names in Team A (via adminAgent) and Team B (via agentB).
    const objectsA = await seedIdenticalTeamObjects(
      adminAgent,
      teamA._id,
      'pending-a@example.com',
    );
    const objectsB = await seedIdenticalTeamObjects(
      agentB,
      teamBId,
      'pending-b@example.com',
      adminAgent,
    );

    // --- 1. Internal API isolation: agentB cannot list, read, update, or delete Team A objects ---
    const bConns = await agentB.get('/connections').expect(200);
    expect(bConns.body.map((c: { id: string }) => c.id)).toEqual([
      objectsB.connectionId,
    ]);
    await agentB
      .put(`/connections/${objectsA.connectionId}`)
      .send({
        id: objectsA.connectionId,
        name: 'Hijack',
        host: 'couchbase://127.0.0.1',
        username: 'u',
        password: 'p',
        kind: 'couchbase',
      })
      .expect(404);
    const store = getMetadataStore();

    await agentB.delete(`/connections/${objectsA.connectionId}`).expect(200);
    expect(
      await store.connections.get(teamA._id, objectsA.connectionId),
    ).not.toBeNull();

    const bSources = await agentB.get('/sources').expect(200);
    expect(bSources.body.map((s: { id: string }) => s.id)).toEqual([
      objectsB.sourceId,
    ]);
    await agentB.delete(`/sources/${objectsA.sourceId}`).expect(200);
    expect(
      await store.sources.get(teamA._id, objectsA.sourceId),
    ).not.toBeNull();

    const bDashboards = await agentB.get('/dashboards').expect(200);
    expect(bDashboards.body.map((d: { id: string }) => d.id)).toEqual([
      objectsB.dashboardId,
    ]);
    await agentB
      .patch(`/dashboards/${objectsA.dashboardId}`)
      .send({ name: 'Hijack' })
      .expect(404);
    await agentB.delete(`/dashboards/${objectsA.dashboardId}`).expect(204);
    expect(
      await store.dashboards.get(teamA._id, objectsA.dashboardId),
    ).not.toBeNull();

    const bSearches = await agentB.get('/saved-search').expect(200);
    expect(
      bSearches.body.map((s: { _id?: string; id?: string }) => s._id ?? s.id),
    ).toEqual([objectsB.savedSearchId]);
    await agentB
      .patch(`/saved-search/${objectsA.savedSearchId}`)
      .send({ name: 'Hijack' })
      .expect(404);
    await agentB.delete(`/saved-search/${objectsA.savedSearchId}`).expect(204);
    expect(
      await store.savedSearches.get(teamA._id, objectsA.savedSearchId),
    ).not.toBeNull();

    const bWebhooks = await agentB.get('/webhooks?service=slack').expect(200);
    expect(
      bWebhooks.body.data.map(
        (w: { _id?: string; id?: string }) => w._id ?? w.id,
      ),
    ).toEqual([objectsB.webhookId]);
    await agentB.delete(`/webhooks/${objectsA.webhookId}`).expect(200);
    expect(
      await store.webhooks.get(teamA._id, objectsA.webhookId),
    ).not.toBeNull();

    const bAlerts = await agentB.get('/alerts').expect(200);
    expect(
      bAlerts.body.data.map(
        (a: { _id?: string; id?: string }) => a._id ?? a.id,
      ),
    ).toEqual([objectsB.alertId]);
    await agentB.get(`/alerts/${objectsA.alertId}`).expect(404);
    await agentB.delete(`/alerts/${objectsA.alertId}`).expect(200);
    expect(await store.alerts.get(teamA._id, objectsA.alertId)).not.toBeNull();

    const bFavs = await agentB.get('/favorites').expect(200);
    expect(bFavs.body.map((f: { resourceId: string }) => f.resourceId)).toEqual(
      [objectsB.dashboardId],
    );

    await agentB.get(`/pinned-filters?source=${objectsA.sourceId}`).expect(404);
    const bPinnedOwn = await agentB
      .get(`/pinned-filters?source=${objectsB.sourceId}`)
      .expect(200);
    expect(bPinnedOwn.body.team).not.toBeNull();

    const bPresets = await agentB
      .get(
        `/dashboards/preset/${PresetDashboard.Services}/filters?sourceId=${objectsA.sourceId}`,
      )
      .expect(200);
    expect(bPresets.body).toEqual([]);
    await agentB
      .delete(
        `/dashboards/preset/${PresetDashboard.Services}/filter/${objectsA.presetFilterId}`,
      )
      .expect(404);

    const bInvites = await agentB.get('/team/invitations').expect(200);
    expect(bInvites.body.data.map((i: { _id: string }) => i._id)).toEqual([
      objectsB.inviteId,
    ]);
    await agentB
      .post('/team/invitation')
      .send({ email: 'denied@payments.example.com', name: 'Denied' })
      .expect(403);
    await agentB.delete(`/team/invitation/${objectsA.inviteId}`).expect(403);
    expect(await store.teamInvites.getById(objectsA.inviteId)).not.toBeNull();

    const bKeys = await agentB.get('/team/api-keys').expect(200);
    expect(bKeys.body.data.map((k: { id: string }) => k.id)).toEqual([
      objectsB.orgKeyId,
    ]);
    await agentB.delete(`/team/api-keys/${objectsA.orgKeyId}`).expect(404);

    // Non-member switching via POST /me/active-team is rejected with 403.
    await agentB
      .post('/me/active-team')
      .send({ teamId: teamA._id })
      .expect(403);

    // Admin user (member of BOTH Team A and Team B) switches active team in session.
    await adminAgent
      .post('/me/active-team')
      .send({ teamId: teamBId })
      .expect(200);
    await adminAgent
      .delete(`/team/invitation/${objectsA.inviteId}`)
      .expect(404);
    expect(await store.teamInvites.getById(objectsA.inviteId)).not.toBeNull();
    const switchedDashboards = await adminAgent.get('/dashboards').expect(200);
    expect(switchedDashboards.body.map((d: { id: string }) => d.id)).toEqual([
      objectsB.dashboardId,
    ]);
    await adminAgent
      .post('/me/active-team')
      .send({ teamId: teamA._id })
      .expect(200);

    // --- 2. External API v2 + X-CBT-Team isolation ---
    const ext = getAgent(server);
    const adminKey = String(adminUser.accessKey);
    const bobUser = (await getMetadataStore().users.getByEmail(
      'bob@payments.example.com',
    ))!;
    const bobKey = String(bobUser.accessKey);

    // Admin personal key without header -> Team A (defaultTeam); with X-CBT-Team -> Team B.
    const v2DefaultDash = await ext
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${adminKey}`)
      .expect(200);
    expect(v2DefaultDash.body.data.map((d: { id: string }) => d.id)).toEqual([
      objectsA.dashboardId,
    ]);

    const v2SwitchedDash = await ext
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${adminKey}`)
      .set(TEAM_HEADER, teamBId)
      .expect(200);
    expect(v2SwitchedDash.body.data.map((d: { id: string }) => d.id)).toEqual([
      objectsB.dashboardId,
    ]);

    // Bob's personal key cannot switch to Team A (403) and gets 404 on every Team A object ID!
    await ext
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${bobKey}`)
      .set(TEAM_HEADER, teamA._id)
      .expect(403);

    await ext
      .get(`/api/v2/connections/${objectsA.connectionId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(404);
    await ext
      .get(`/api/v2/sources/${objectsA.sourceId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(404);
    await ext
      .get(`/api/v2/dashboards/${objectsA.dashboardId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(404);
    await ext
      .delete(`/api/v2/dashboards/${objectsA.dashboardId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(200);
    expect(
      await store.dashboards.get(teamA._id, objectsA.dashboardId),
    ).not.toBeNull();
    await ext
      .get(`/api/v2/saved-searches/${objectsA.savedSearchId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(404);
    await ext
      .delete(`/api/v2/webhooks/${objectsA.webhookId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(404);
    await ext
      .get(`/api/v2/alerts/${objectsA.alertId}`)
      .set('Authorization', `Bearer ${bobKey}`)
      .expect(404);

    // Org API key bound to Team B sees Team B and rejects X-CBT-Team: Team A (403).
    const v2OrgDash = await ext
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${objectsB.orgKeyToken}`)
      .expect(200);
    expect(v2OrgDash.body.data.map((d: { id: string }) => d.id)).toEqual([
      objectsB.dashboardId,
    ]);
    await ext
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${objectsB.orgKeyToken}`)
      .set(TEAM_HEADER, teamA._id)
      .expect(403);

    // --- 3. MCP over HTTP (/mcp) + X-CBT-Team isolation ---
    const callMcp = (
      bearer: string,
      toolName: string,
      args: Record<string, unknown>,
      teamHeader?: string,
    ) => {
      let req = ext
        .post('/mcp')
        .set('Authorization', `Bearer ${bearer}`)
        .set('Accept', 'application/json, text/event-stream')
        .set('Content-Type', 'application/json');
      if (teamHeader) {
        req = req.set(TEAM_HEADER, teamHeader);
      }
      return req.send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      });
    };

    // Admin personal key with X-CBT-Team: teamBId sees ONLY Team B dashboards/sources.
    const mcpSearchB = await callMcp(
      adminKey,
      'cbt_search_dashboards',
      { query: 'Shared' },
      teamBId,
    ).expect(200);
    const mcpSearchBText = parseMcpToolText(mcpSearchB.text, mcpSearchB.body);
    expect(mcpSearchBText).toContain(objectsB.dashboardId);
    expect(mcpSearchBText).not.toContain(objectsA.dashboardId);

    // Bob's key via MCP cannot read or delete Team A's dashboard, saved search, or alert!
    const mcpGetADash = await callMcp(bobKey, 'cbt_get_dashboard', {
      id: objectsA.dashboardId,
    }).expect(200);
    expect(parseMcpToolText(mcpGetADash.text, mcpGetADash.body)).toMatch(
      /not found|isError/i,
    );

    await callMcp(bobKey, 'cbt_delete_dashboard', {
      id: objectsA.dashboardId,
    }).expect(200);
    // Verify Team A's dashboard still exists untouched!
    expect(
      await getMetadataStore().dashboards.get(teamA._id, objectsA.dashboardId),
    ).not.toBeNull();

    // Non-member X-CBT-Team header on /mcp returns 403!
    await callMcp(bobKey, 'cbt_list_sources', {}, teamA._id).expect(403);
  });

  it('supports existing-user invitations, protects Admin from deletion, and completes cascade delete', async () => {
    const { agent: adminAgent, team: adminTeam } =
      await getLoggedInAgent(server);

    // Deleting Admin team is refused with 409.
    await adminAgent.delete(`/security/teams/${adminTeam._id}`).expect(409);

    // Create Team C, invite existing user (`adminAgent`'s email) into Team C, and accept while signed in!
    const createC = await adminAgent
      .post('/security/teams')
      .send({ name: 'Platform', seedDefaults: false })
      .expect(201);
    const teamCId: string = createC.body.id;

    // Rename Team C.
    const renamed = await adminAgent
      .patch(`/security/teams/${teamCId}`)
      .send({ name: 'Platform Core' })
      .expect(200);
    expect(renamed.body.name).toBe('Platform Core');

    // Invite an existing user into Team C and accept via /team/setup/:token!
    const meBefore = await adminAgent.get('/me').expect(200);
    const invRes = await adminAgent
      .post(`/security/teams/${teamCId}/members`)
      .send({ email: meBefore.body.email })
      .expect(200);
    expect(invRes.body.invited).toBe(true);
    const token = new URL(invRes.body.url).searchParams.get('token')!;

    const preview = await adminAgent.get(`/team/invite/${token}`).expect(200);
    expect(preview.body).toMatchObject({
      teamId: teamCId,
      teamName: 'Platform Core',
      existingUser: true,
      isLoggedInAsInvitee: true,
    });

    await adminAgent.post(`/team/setup/${token}`).send({}).expect(303);
    const meAfter = await adminAgent.get('/me').expect(200);
    expect(meAfter.body.team.id).toBe(teamCId);

    // Create a dashboard in Team C, then cascade-delete Team C.
    await adminAgent
      .post('/dashboards')
      .send({ name: 'Platform Dash', tiles: [], tags: [] })
      .expect(200);

    await adminAgent.delete(`/security/teams/${teamCId}`).expect(202);

    // Poll delete-status until completed.
    let state = 'running';
    for (let i = 0; i < 30 && state === 'running'; i++) {
      const statusRes = await adminAgent
        .get(`/security/teams/${teamCId}/delete-status`)
        .expect(200);
      state = statusRes.body.state;
      if (state === 'running') {
        await new Promise(r => setTimeout(r, 50));
      }
    }
    expect(state).toBe('completed');
    expect(await getMetadataStore().dashboards.list(teamCId)).toHaveLength(0);

    // Admin agent's stale activeTeamId automatically falls back to Admin!
    const meFallback = await adminAgent.get('/me').expect(200);
    expect(meFallback.body.team.id).toBe(adminTeam._id);
  });

  it('migrates a v1.1.x cbt_meta fixture snapshot on Couchbase and serves upgraded users and dashboards', async () => {
    const fixturePath = path.resolve(
      __dirname,
      '../metadata/__tests__/fixtures/v1_1_cbt_meta.json',
    );
    const snapshot = z
      .object({
        system: z.object({
          'meta::schema': z.record(z.string(), z.unknown()),
        }),
        teams: z.record(z.string(), z.record(z.string(), z.unknown())),
        users: z.record(z.string(), z.record(z.string(), z.unknown())),
        dashboards: z.record(z.string(), z.record(z.string(), z.unknown())),
      })
      .parse(JSON.parse(fs.readFileSync(fixturePath, 'utf8')));

    const store = getMetadataStore();
    const [teamId, teamDoc] = Object.entries(snapshot.teams)[0];

    // Seed v1.1.x state directly into Couchbase KV.
    await store.kv.upsert(
      'system',
      METADATA_SCHEMA_KEY,
      snapshot.system['meta::schema'],
    );
    await claimUnique(store.kv, 'team_singleton', [], teamId);
    await claimUnique(
      store.kv,
      'team_api_key',
      [String(teamDoc.apiKey)],
      teamId,
    );
    await store.kv.insert('teams', teamId, teamDoc);

    const founderHash = await hashPassword(PASSWORD);
    for (const [userId, userDoc] of Object.entries(snapshot.users)) {
      await claimUnique(
        store.kv,
        'user_email',
        [String(userDoc.email)],
        userId,
      );
      await claimUnique(
        store.kv,
        'user_access_key',
        [String(userDoc.accessKey)],
        userId,
      );
      await store.kv.insert('users', userId, {
        ...userDoc,
        ...(userDoc.isVirtual ? {} : { hash: founderHash }),
      });
    }

    for (const [dashId, dashDoc] of Object.entries(snapshot.dashboards)) {
      await store.kv.insert('dashboards', dashId, dashDoc);
    }

    try {
      const migratedVersion = await runPendingMigrations(store, {
        appVersion: '1.2.0',
      });
      expect(migratedVersion).toBe(METADATA_SCHEMA_VERSION);
      expect(await resolveUnique(store.kv, 'team_singleton', [])).toBeNull();

      // Founder browser session login works and lands in upgraded Admin team!
      const founderAgent = getAgent(server);
      await founderAgent
        .post('/login/password')
        .send({ email: 'founder@acme.io', password: PASSWORD })
        .expect(303);
      const meRes = await founderAgent.get('/me').expect(200);
      expect(meRes.body).toMatchObject({
        email: 'founder@acme.io',
        isAdminUser: true,
        team: {
          id: teamId,
          name: 'Admin',
          isAdminTeam: true,
        },
      });

      // Founder personal access key works against /api/v2/team and /api/v2/dashboards!
      const ext = getAgent(server);
      const v2Team = await ext
        .get('/api/v2/team')
        .set('Authorization', 'Bearer 22222222-3333-4444-8555-666666666666')
        .expect(200);
      expect(v2Team.body.data).toEqual({ id: teamId, name: 'Admin' });

      const dashRes = await ext
        .get('/api/v2/dashboards')
        .set('Authorization', 'Bearer 22222222-3333-4444-8555-666666666666')
        .expect(200);
      expect(dashRes.body.data.map((d: { name: string }) => d.name)).toContain(
        'v1.1 Legacy Dashboard',
      );

      // Re-running migration is idempotent.
      await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
        schemaVersion: 1,
        provisionedAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-01T00:00:00.000Z',
      });
      await runPendingMigrations(store, { appVersion: '1.2.0' });
      expect(await store.memberships.countByTeam(teamId)).toBe(2);
    } finally {
      // Restore current schema marker so subsequent suites stay clean.
      await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
        schemaVersion: METADATA_SCHEMA_VERSION,
        provisionedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  });
});
