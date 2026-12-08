import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import { QueryScanConsistency } from 'couchbase';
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
  clusterCache: {
    lease: async () => ({
      cluster: {
        ...memCb.cluster,
        bucket: () => ({
          scope: () => ({
            collection: () => memCb.collection,
          }),
        }),
      },
      release: () => {},
    }),
  },
}));

import { createOrgApiKey } from '@/controllers/orgApiKey';
import { findUserByAccessKey } from '@/controllers/user';
import dataApiApp from '@/dataApi/app';

describe('Phase A5 Data API: mixed bulk, by-query conflicts/throttling, and task RBAC', () => {
  let teamId: string;
  let ownerKey: string;
  let adminKey: string;
  let viewerKey: string;

  beforeEach(async () => {
    memCb.collection.docs.clear();
    memStore = createMemoryStore();

    const team = await memStore.teams.create({
      name: 'ByQuery Team',
      isAdminTeam: false,
      roleIds: ['viewer'],
    });
    teamId = team._id;

    ownerKey = (
      await createOrgApiKey(teamId, '000000000000000000000011', {
        description: 'Owner Editor+Write Key',
        expiry: 'never',
        roleIds: ['admin'],
      })
    ).key;
    adminKey = (
      await createOrgApiKey(teamId, '000000000000000000000012', {
        description: 'Other Team Admin Key',
        expiry: 'never',
        roleIds: ['admin'],
      })
    ).key;
    viewerKey = (
      await createOrgApiKey(teamId, '000000000000000000000013', {
        description: 'Viewer Key',
        expiry: 'never',
        roleIds: ['viewer'],
      })
    ).key;

    await memStore.sources.create(teamId, {
      kind: SourceKind.Log,
      name: 'Events',
      alias: 'events',
      allowMissingTimestamp: true,
      connection: newId(),
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
    });
  });

  it('executes mixed _bulk actions (create, index, update with script & doc_as_upsert, delete) with partial failures', async () => {
    const lines =
      [
        JSON.stringify({ create: { _id: 'm-1' } }),
        JSON.stringify({ Timestamp: '2026-12-05T10:00:00Z', count: 1 }),
        JSON.stringify({ update: { _id: 'm-1' } }),
        JSON.stringify({
          script: {
            source: 'ctx._source.count = params.next',
            params: { next: 2 },
          },
        }),
        JSON.stringify({ update: { _id: 'm-2' } }),
        JSON.stringify({
          doc: { Timestamp: '2026-12-05T10:00:01Z', count: 10 },
          doc_as_upsert: true,
        }),
        JSON.stringify({ update: { _id: 'missing-no-upsert' } }),
        JSON.stringify({ doc: { count: 99 } }),
        JSON.stringify({ delete: { _id: 'm-1' } }),
        JSON.stringify({ delete: { _id: 'already-gone' } }),
      ].join('\n') + '\n';

    const res = await request(dataApiApp)
      .post('/events/_bulk')
      .set('Authorization', `Bearer ${ownerKey}`)
      .set('Content-Type', 'application/x-ndjson')
      .send(lines)
      .expect(200);

    expect(res.body.errors).toBe(true);
    expect(
      res.body.items.map(
        (it: Record<string, { status: number }>) =>
          Object.values(it)[0]!.status,
      ),
    ).toEqual([
      201, // create m-1
      200, // script update m-1
      201, // doc_as_upsert m-2
      404, // missing update without upsert
      200, // delete m-1
      404, // delete already-gone (not_found is non-error in ES/OS bulk, status 404)
    ]);

    const gotM2 = await request(dataApiApp)
      .get('/events/_doc/m-2')
      .set('Authorization', `Bearer ${ownerKey}`)
      .expect(200);
    expect(gotM2.body._source.count).toBe(10);
  });

  it('handles by-query conflicts=abort vs conflicts=proceed and requests_per_second throttling', async () => {
    for (const id of ['c-1', 'c-2', 'c-3']) {
      await request(dataApiApp)
        .put(`/events/_create/${id}`)
        .set('Authorization', `Bearer ${ownerKey}`)
        .send({ Timestamp: '2026-12-05T10:00:00Z', ServiceName: 'checkout' })
        .expect(201);
    }

    // Inject mid-flight CAS conflict on c-1 by mutating it between readDocWithVersion and mutateIn
    const origRead = memCb.collection.lookupIn.bind(memCb.collection);
    let injectedConflict = false;
    jest
      .spyOn(memCb.collection, 'lookupIn')
      .mockImplementation(async (id, specs) => {
        const snap = await origRead(id, specs);
        if (id === 'c-1' && !injectedConflict) {
          injectedConflict = true;
          const entry = memCb.collection.docs.get('c-1');
          if (entry) entry.casCounter += 500;
        }
        return snap;
      });

    // 1. conflicts=abort -> 409 + failure recorded
    const abortRes = await request(dataApiApp)
      .post('/events/_update_by_query?conflicts=abort')
      .set('Authorization', `Bearer ${ownerKey}`)
      .send({
        query: { term: { ServiceName: 'checkout' } },
        script: { source: 'ctx._source.tag = "v2"' },
      })
      .expect(409);
    expect(abortRes.body.version_conflicts).toBeGreaterThanOrEqual(1);
    expect(abortRes.body.failures.length).toBeGreaterThanOrEqual(1);

    // 2. conflicts=proceed + requests_per_second throttling -> 200, skips conflict, updates others
    injectedConflict = false;
    const proceedRes = await request(dataApiApp)
      .post('/events/_update_by_query?conflicts=proceed&requests_per_second=40')
      .set('Authorization', `Bearer ${ownerKey}`)
      .send({
        query: { term: { ServiceName: 'checkout' } },
        script: { source: 'ctx._source.tag = "v3"' },
      })
      .expect(200);
    expect(proceedRes.body.version_conflicts).toBe(1);
    expect(proceedRes.body.updated).toBe(2);
    expect(proceedRes.body.throttled_millis).toBeGreaterThan(0);

    jest.restoreAllMocks();
  });

  it('reads every page of a by-query run with RequestPlus (H4)', async () => {
    for (const id of ['p-1', 'p-2', 'p-3', 'p-4']) {
      await request(dataApiApp)
        .put(`/events/_create/${id}`)
        .set('Authorization', `Bearer ${ownerKey}`)
        .send({ Timestamp: '2026-12-05T10:00:00Z', ServiceName: 'paged' })
        .expect(201);
    }
    memCb.cluster.pageScanConsistency.length = 0;

    const res = await request(dataApiApp)
      .post('/events/_update_by_query?scroll_size=1')
      .set('Authorization', `Bearer ${ownerKey}`)
      .send({
        query: { term: { ServiceName: 'paged' } },
        script: { source: 'ctx._source.tag = "v9"' },
      })
      .expect(200);

    expect(res.body.updated).toBe(4);
    // Four pages plus the empty read that ends the loop.
    expect(memCb.cluster.pageScanConsistency.length).toBeGreaterThanOrEqual(4);
    expect(
      memCb.cluster.pageScanConsistency.every(
        c => c === QueryScanConsistency.RequestPlus,
      ),
    ).toBe(true);
  });

  it('enforces _tasks ownership: creator and manageTeam allowed, viewer denied', async () => {
    await request(dataApiApp)
      .put('/events/_create/t-1')
      .set('Authorization', `Bearer ${ownerKey}`)
      .send({ Timestamp: '2026-12-05T10:00:00Z', ServiceName: 'worker' })
      .expect(201);

    // Seed a task created by ownerKey's virtual user directly to test deterministic RBAC
    const ownerUser = await findUserByAccessKey(ownerKey);
    const taskDoc = await memStore.dataTasks.create({
      team: teamId,
      createdBy: ownerUser!._id,
      action: 'indices:data/write/delete/byquery',
      description: 'delete_by_query [events]',
      targets: ['events'],
    });
    const fullTaskId = `cbt-data-node-1:${taskDoc._id}`;

    // Viewer (not creator, no manageTeam) -> 403
    await request(dataApiApp)
      .get(`/_tasks/${encodeURIComponent(fullTaskId)}`)
      .set('Authorization', `Bearer ${viewerKey}`)
      .expect(403);
    await request(dataApiApp)
      .post(`/_tasks/${encodeURIComponent(fullTaskId)}/_cancel`)
      .set('Authorization', `Bearer ${viewerKey}`)
      .expect(403);

    // Creator -> 200
    await request(dataApiApp)
      .get(`/_tasks/${encodeURIComponent(fullTaskId)}`)
      .set('Authorization', `Bearer ${ownerKey}`)
      .expect(200);

    // Another admin with manageTeam -> 200 on both GET and _cancel
    await request(dataApiApp)
      .post(`/_tasks/${encodeURIComponent(fullTaskId)}/_cancel`)
      .set('Authorization', `Bearer ${adminKey}`)
      .expect(200);
    const afterCancel = await request(dataApiApp)
      .get(`/_tasks/${encodeURIComponent(fullTaskId)}`)
      .set('Authorization', `Bearer ${ownerKey}`)
      .expect(200);
    expect(afterCancel.body.task.cancelled).toBe(true);
  });
});
