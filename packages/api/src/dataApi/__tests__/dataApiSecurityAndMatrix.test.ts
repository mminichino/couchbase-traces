import {
  buildFeaturesMap,
  SourceGrantSchema,
} from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import { newId } from '@/metadata/ids';
import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';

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
  CouchbaseNodeClient: class MockNodeClient {
    requestTimeoutMs = 30_000;
    async query() {
      return {
        json: async () => ({ data: [], meta: [], rows: 0 }),
        text: async () => '[]',
        stream: () => (async function* () {})(),
      };
    }
    async close() {}
  },
  clusterCache: {
    lease: async () => ({ cluster: memCb.cluster, release: () => {} }),
  },
}));

import { createOrgApiKey } from '@/controllers/orgApiKey';
import dataApiApp from '@/dataApi/app';

describe('Phase A5 Data API: privilege matrix and restricted-user rules', () => {
  let teamId: string;
  let adminKey: string;
  let editorKey: string;
  let viewerKey: string;

  beforeEach(async () => {
    memCb.collection.docs.clear();
    memStore = createMemoryStore();
    const team = await memStore.teams.create({
      name: 'Matrix Team',
      isAdminTeam: false,
      roleIds: ['viewer'],
    });
    teamId = team._id;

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
    editorKey = (
      await createOrgApiKey(teamId, creator, {
        description: 'editor',
        expiry: 'never',
        roleIds: ['editor'],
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

  it('enforces built-in role privilege matrix and append-only shipper role', async () => {
    await request(dataApiApp)
      .put('/app-logs/_doc/m-1')
      .set('Authorization', `Bearer ${adminKey}`)
      .send({
        Timestamp: '2026-12-05T10:00:00Z',
        Body: 'seed',
        ServiceName: 'web',
      })
      .expect(201);

    await request(dataApiApp)
      .get('/app-logs/_doc/m-1')
      .set('Authorization', `Bearer ${viewerKey}`)
      .expect(200);
    await request(dataApiApp)
      .post('/app-logs/_count')
      .set('Authorization', `Bearer ${viewerKey}`)
      .expect(200);
    await request(dataApiApp)
      .post('/app-logs/_doc')
      .set('Authorization', `Bearer ${viewerKey}`)
      .send({ Body: 'nope' })
      .expect(403);
    await request(dataApiApp)
      .delete('/app-logs/_doc/m-1')
      .set('Authorization', `Bearer ${viewerKey}`)
      .expect(403);

    await request(dataApiApp)
      .get('/app-logs/_doc/m-1')
      .set('Authorization', `Bearer ${editorKey}`)
      .expect(200);
    await request(dataApiApp)
      .put('/app-logs/_doc/m-1')
      .set('Authorization', `Bearer ${editorKey}`)
      .send({ Body: 'overwrite' })
      .expect(403);

    const shipperRole = await memStore.roles.create({
      name: 'Log Shipper',
      description: 'Append-only shipper',
      features: buildFeaturesMap('none'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: ['app-*'], privileges: ['createDoc'] }],
      systemKeyspaces: false,
    });
    const shipperKey = (
      await createOrgApiKey(teamId, newId(), {
        description: 'shipper',
        expiry: 'never',
        roleIds: [shipperRole._id],
      })
    ).key;

    await request(dataApiApp)
      .post('/app-logs/_doc')
      .set('Authorization', `Bearer ${shipperKey}`)
      .send({ Body: 'shipped' })
      .expect(201);
    await request(dataApiApp)
      .put('/app-logs/_doc/shipper-explicit?op_type=create')
      .set('Authorization', `Bearer ${shipperKey}`)
      .send({ Body: 'shipped-explicit' })
      .expect(201);
    await request(dataApiApp)
      .put('/app-logs/_doc/m-1')
      .set('Authorization', `Bearer ${shipperKey}`)
      .send({ Body: 'overwrite' })
      .expect(403);

    const mixedBulk = await request(dataApiApp)
      .post('/app-logs/_bulk')
      .set('Authorization', `Bearer ${shipperKey}`)
      .set('Content-Type', 'application/x-ndjson')
      .send(
        [
          JSON.stringify({ create: { _id: 'b-ok' } }),
          JSON.stringify({ Body: 'created' }),
          JSON.stringify({ index: { _id: 'b-denied' } }),
          JSON.stringify({ Body: 'indexed' }),
        ].join('\n') + '\n',
      )
      .expect(200);
    expect(mixedBulk.body.errors).toBe(true);
    expect(mixedBulk.body.items[0].create.status).toBe(201);
    expect(mixedBulk.body.items[1].index.status).toBe(403);
  });

  it('enforces restricted-user rules (RLS + FLS): createDoc/read only, strips fields & hides rows', async () => {
    expect(
      SourceGrantSchema.safeParse({
        sourcePatterns: ['app-logs'],
        privileges: ['write'],
        rowFilter: { language: 'sqlpp', expression: "ServiceName = 'web'" },
      }).success,
    ).toBe(false);

    await request(dataApiApp)
      .put('/app-logs/_doc/web-1')
      .set('Authorization', `Bearer ${adminKey}`)
      .send({
        Timestamp: '2026-12-05T10:00:00Z',
        ServiceName: 'web',
        Body: 'allowed-row',
        SecretToken: 's3cr3t',
      })
      .expect(201);
    await request(dataApiApp)
      .put('/app-logs/_doc/db-1')
      .set('Authorization', `Bearer ${adminKey}`)
      .send({
        Timestamp: '2026-12-05T10:00:00Z',
        ServiceName: 'payments',
        Body: 'hidden-row',
        SecretToken: 's3cr3t-2',
      })
      .expect(201);

    const restrictedRole = await memStore.roles.create({
      name: 'Restricted Web Ops',
      description: 'RLS + FLS',
      features: buildFeaturesMap('none'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['app-logs'],
          privileges: ['read', 'createDoc'],
          rowFilter: { language: 'sqlpp', expression: "ServiceName = 'web'" },
          fieldGrant: {
            allow: ['Timestamp', 'ServiceName', 'Body'],
            except: ['SecretToken'],
          },
        },
      ],
      systemKeyspaces: false,
    });
    const restrictedKey = (
      await createOrgApiKey(teamId, newId(), {
        description: 'restricted',
        expiry: 'never',
        roleIds: [restrictedRole._id],
      })
    ).key;

    await request(dataApiApp)
      .put('/app-logs/_create/web-new')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .send({
        Timestamp: '2026-12-05T10:05:00Z',
        ServiceName: 'web',
        Body: 'new',
      })
      .expect(201);

    await request(dataApiApp)
      .put('/app-logs/_doc/web-1')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .send({ Body: 'tamper' })
      .expect(403);
    await request(dataApiApp)
      .post('/app-logs/_update/web-1')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .send({ doc: { Body: 'tamper' } })
      .expect(403);
    await request(dataApiApp)
      .delete('/app-logs/_doc/web-1')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .expect(403);
    await request(dataApiApp)
      .post('/app-logs/_delete_by_query')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .send({ query: { match_all: {} } })
      .expect(403);

    const allowedGet = await request(dataApiApp)
      .get('/app-logs/_doc/web-1')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .expect(200);
    expect(allowedGet.body._source).toEqual({
      Timestamp: '2026-12-05T10:00:00Z',
      ServiceName: 'web',
      Body: 'allowed-row',
    });

    await request(dataApiApp)
      .get('/app-logs/_doc/db-1')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .expect(404);

    const countRes = await request(dataApiApp)
      .post('/app-logs/_count')
      .set('Authorization', `Bearer ${restrictedKey}`)
      .expect(200);
    expect(countRes.body.count).toBe(2);
  });
});
