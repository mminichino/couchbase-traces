import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';
import { TEAM_HEADER } from '@/middleware/auth';

import { createMemoryCouchbaseCollection } from './fixtures/memoryDataApiHarness';

let memStore: MemoryStore;
const memCb = createMemoryCouchbaseCollection();

jest.mock('@/metadata', () => ({
  getMetadataStore: () => memStore,
  metadataReadiness: () => ({ ready: true, state: 'ready' }),
}));

jest.mock('@/dataClient', () => ({
  ...jest.requireActual<typeof import('@/dataClient')>('@/dataClient'),
  getCouchbaseConnectionLoader: () => async () => ({
    host: 'couchbase://127.0.0.1',
    username: 'cbt_query',
    password: 'pw',
  }),
}));

jest.mock('@couchbase-traces/common-utils/dist/couchbase/node', () => ({
  ...jest.requireActual<
    typeof import('@couchbase-traces/common-utils/dist/couchbase/node')
  >('@couchbase-traces/common-utils/dist/couchbase/node'),
  clusterCache: {
    lease: async () => ({ cluster: memCb.cluster, release: () => {} }),
  },
}));

import { createOrgApiKey } from '@/controllers/orgApiKey';
import dataApiApp from '@/dataApi/app';

describe('Phase A5 Data API: auth schemes, concurrency races, auto-create & audit', () => {
  let teamId: string;
  let otherTeamId: string;
  let adminKey: string;
  let viewerKey: string;

  beforeEach(async () => {
    memCb.collection.docs.clear();
    memCb.cluster.createdCollections.length = 0;
    delete process.env.CBT_DATA_API_AUTO_CREATE;
    memStore = createMemoryStore();

    const team = await memStore.teams.create({
      name: 'Auth Team',
      isAdminTeam: false,
      roleIds: ['viewer'],
    });
    teamId = team._id;

    const otherTeam = await memStore.teams.create({
      name: 'Other Team',
      isAdminTeam: false,
      roleIds: ['viewer'],
    });
    otherTeamId = otherTeam._id;

    const conn = await memStore.connections.create(teamId, {
      name: 'Main CB',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: 'pw',
      kind: 'couchbase',
    });
    await memStore.sources.create(teamId, {
      kind: SourceKind.Log,
      name: 'App Logs',
      alias: 'app-logs',
      allowMissingTimestamp: true,
      connection: conn._id,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
    });

    const creator = '000000000000000000000001';
    adminKey = (
      await createOrgApiKey(teamId, creator, {
        description: 'admin',
        expiry: 'never',
        roleIds: ['admin'],
      })
    ).key;
    viewerKey = (
      await createOrgApiKey(teamId, creator, {
        description: 'viewer',
        expiry: 'never',
        roleIds: ['viewer'],
      })
    ).key;
  });

  it('supports Basic, ApiKey, Bearer auth schemes, auto-create, and audits destructive ops', async () => {
    const unauth = await request(dataApiApp).get('/').expect(401);
    expect(unauth.headers['www-authenticate']).toContain('Basic');
    expect(unauth.headers['x-elastic-product']).toBeUndefined();

    const apiKeyToken = Buffer.from(`:${adminKey}`).toString('base64');
    await request(dataApiApp)
      .get('/')
      .set('Authorization', `ApiKey ${apiKeyToken}`)
      .expect(200);
    const basicShipper = Buffer.from(`api_key:${adminKey}`).toString('base64');
    await request(dataApiApp)
      .get('/')
      .set('Authorization', `Basic ${basicShipper}`)
      .expect(200);

    const user = await memStore.users.register(
      { email: 'ops@example.com', name: 'Ops', team: teamId },
      'StrongPass!123',
    );
    await memStore.memberships.add({
      teamId,
      userId: user._id,
      roleIds: ['admin'],
    });
    const humanBasic = Buffer.from('ops@example.com:StrongPass!123').toString(
      'base64',
    );
    await request(dataApiApp)
      .get('/app-logs/_count')
      .set('Authorization', `Basic ${humanBasic}`)
      .set(TEAM_HEADER, teamId)
      .expect(200);
    await request(dataApiApp)
      .get('/app-logs/_count')
      .set('Authorization', `Basic ${humanBasic}`)
      .set(TEAM_HEADER, otherTeamId)
      .expect(403);

    // Org API keys cannot switch teams via X-CBT-Team
    await request(dataApiApp)
      .get('/app-logs/_count')
      .set('Authorization', `Bearer ${adminKey}`)
      .set(TEAM_HEADER, otherTeamId)
      .expect(403);

    process.env.CBT_DATA_API_AUTO_CREATE = 'true';
    await request(dataApiApp)
      .post('/fresh-shipper-logs/_doc')
      .set('Authorization', `Bearer ${viewerKey}`)
      .send({ Body: 'denied' })
      .expect(403);
    await request(dataApiApp)
      .put('/fresh-shipper-logs/_doc/auto-1')
      .set('Authorization', `Bearer ${adminKey}`)
      .send({ Body: 'auto-created' })
      .expect(201);
    expect(memCb.cluster.createdCollections.length).toBe(1);

    await request(dataApiApp)
      .delete('/fresh-shipper-logs/_doc/auto-1')
      .set('Authorization', `Bearer ${adminKey}`)
      .expect(200);

    const audits = await memStore.auditLogs.query({
      teamId,
      limit: 20,
      offset: 0,
    });
    const actions = audits.data.map(a => a.action);
    expect(actions).toContain('data_api.source.auto_create');
    expect(actions).toContain('data_api.document.delete');
  });

  it('enforces optimistic concurrency CAS races under parallel contention', async () => {
    await request(dataApiApp)
      .put('/app-logs/_create/race-1')
      .set('Authorization', `Bearer ${adminKey}`)
      .send({ Timestamp: '2026-12-05T10:00:00Z', Body: 'v1' })
      .expect(201);

    const contenders = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        request(dataApiApp)
          .put('/app-logs/_doc/race-1?if_seq_no=1&if_primary_term=1')
          .set('Authorization', `Bearer ${adminKey}`)
          .send({ Timestamp: '2026-12-05T10:00:01Z', Body: `winner-${i}` }),
      ),
    );
    const winners = contenders.filter(r => r.status === 200);
    const conflicts = contenders.filter(r => r.status === 409);
    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(9);
    expect(winners[0]!.body._version).toBe(2);
    expect(conflicts[0]!.body.error.type).toBe(
      'version_conflict_engine_exception',
    );
  });
});
