import express from 'express';
import request from 'supertest';

import * as config from '@/config';
import { createOrgApiKey } from '@/controllers/orgApiKey';
import { setMetadataStoreForTests } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  getNonNullUserWithTeam,
  isUserAuthenticated,
  TEAM_HEADER,
  validateUserAccessKey,
} from '@/middleware/auth';

function createSessionTestApp(
  getState: () => { user?: IUser; session: { activeTeamId?: string } },
) {
  const app = express();
  app.use((req, _res, next) => {
    const state = getState();
    req.user = state.user ? { ...state.user } : undefined;
    Object.assign(req, {
      isAuthenticated: () => Boolean(state.user),
      session: state.session,
    });
    next();
  });
  app.get('/dashboards', isUserAuthenticated, (req, res) => {
    res.json(getNonNullUserWithTeam(req));
  });
  return app;
}

function createBearerTestApp() {
  const app = express();
  app.get('/api/v2/dashboards', validateUserAccessKey, (req, res) => {
    res.json(getNonNullUserWithTeam(req));
  });
  app.post('/mcp', validateUserAccessKey, (req, res) => {
    res.json(getNonNullUserWithTeam(req));
  });
  return app;
}

describe('Phase A1: active-team resolution matrix', () => {
  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('resolves session requests via activeTeamId, falls back on removal, and enforces X-CBT-Team', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const teamB = await store.teams.create({ name: 'Team B' });
    const teamC = await store.teams.create({ name: 'Team C' });

    const user = await store.users.register(
      {
        email: 'alice@example.com',
        team: adminTeam._id,
        isSuperuser: true,
      },
      'Password123!',
    );
    await store.memberships.add({
      teamId: teamB._id,
      userId: user._id,
      roleIds: ['member'],
    });

    const state: { user?: IUser; session: { activeTeamId?: string } } = {
      user,
      session: {},
    };
    const app = createSessionTestApp(() => state);

    // 1. No session.activeTeamId -> falls back to defaultTeam (adminTeam).
    const r1 = await request(app).get('/dashboards').expect(200);
    expect(r1.body.teamId).toBe(adminTeam._id);

    // 2. Valid session.activeTeamId -> resolves teamB.
    state.session = { activeTeamId: teamB._id };
    const r2 = await request(app).get('/dashboards').expect(200);
    expect(r2.body.teamId).toBe(teamB._id);

    // 3. Stale session.activeTeamId (user removed from teamB) -> re-homes session to defaultTeam.
    await store.memberships.remove(teamB._id, user._id);
    const r3 = await request(app).get('/dashboards').expect(200);
    expect(r3.body.teamId).toBe(adminTeam._id);
    expect(state.session.activeTeamId).toBe(adminTeam._id);

    // 4. X-CBT-Team header for non-member teamC -> 403.
    state.session = {};
    await request(app)
      .get('/dashboards')
      .set(TEAM_HEADER, teamC._id)
      .expect(403);

    // 5. User with zero memberships -> 403.
    await store.memberships.remove(adminTeam._id, user._id);
    await request(app).get('/dashboards').expect(403);
  });

  it('resolves personal access keys with and without X-CBT-Team and rejects non-member teams', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const teamB = await store.teams.create({ name: 'Team B' });
    const teamC = await store.teams.create({ name: 'Team C' });

    const user = await store.users.register(
      {
        email: 'bob@example.com',
        team: adminTeam._id,
      },
      'Password123!',
    );
    await store.memberships.add({
      teamId: teamB._id,
      userId: user._id,
      roleIds: ['member'],
    });

    const app = createBearerTestApp();

    // Without header -> defaultTeam
    const r1 = await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${user.accessKey}`)
      .expect(200);
    expect(r1.body.teamId).toBe(adminTeam._id);

    // With X-CBT-Team for member teamB -> teamB
    const r2 = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${user.accessKey}`)
      .set(TEAM_HEADER, teamB._id)
      .expect(200);
    expect(r2.body.teamId).toBe(teamB._id);

    // With X-CBT-Team for non-member teamC -> 403
    await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${user.accessKey}`)
      .set(TEAM_HEADER, teamC._id)
      .expect(403);

    // Team B marked deleting -> X-CBT-Team: teamB rejected with 403
    await store.teams.markDeleting(teamB._id);
    await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${user.accessKey}`)
      .set(TEAM_HEADER, teamB._id)
      .expect(403);
  });

  it('binds org API keys strictly to their team and rejects switching or deleting teams', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const teamB = await store.teams.create({ name: 'Team B' });
    const creator = await store.users.register(
      {
        email: 'ops@example.com',
        team: adminTeam._id,
        isSuperuser: true,
      },
      'Password123!',
    );

    const orgKey = await createOrgApiKey(teamB._id, creator._id, {
      description: 'CI deploy',
      expiry: 'never',
    });

    const app = createBearerTestApp();

    // Without header -> bound to teamB
    const r1 = await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${orgKey.key}`)
      .expect(200);
    expect(r1.body.teamId).toBe(teamB._id);

    // Attempting to switch to adminTeam via X-CBT-Team -> 403
    await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${orgKey.key}`)
      .set(TEAM_HEADER, adminTeam._id)
      .expect(403);

    // Owning team marked deleting -> 401
    await store.teams.markDeleting(teamB._id);
    await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${orgKey.key}`)
      .expect(401);
  });

  it('uses synthetic local user and team in local app mode', async () => {
    const prev = config.IS_LOCAL_APP_MODE;
    Object.defineProperty(config, 'IS_LOCAL_APP_MODE', {
      value: true,
      configurable: true,
    });
    try {
      const app = createSessionTestApp(() => ({ session: {} }));
      const r1 = await request(app).get('/dashboards').expect(200);
      expect(r1.body).toEqual({
        teamId: '_local_team_',
        userId: '_local_user_',
        email: 'local-user@example.com',
      });
    } finally {
      Object.defineProperty(config, 'IS_LOCAL_APP_MODE', {
        value: prev,
        configurable: true,
      });
    }
  });
});
