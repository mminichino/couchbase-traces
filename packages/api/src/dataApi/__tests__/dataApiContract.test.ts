import zlib from 'node:zlib';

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

import apiApp from '@/api-app';
import { createOrgApiKey } from '@/controllers/orgApiKey';
import dataApiApp from '@/dataApi/app';

describe.each([
  ['dedicated listener (root)', dataApiApp, ''],
  ['main API mirror (/api/v2/data)', apiApp, '/api/v2/data'],
])('Phase A5 wire-contract corpus: %s', (_label, app, prefix) => {
  let orgApiKey: string;

  beforeEach(async () => {
    memCb.collection.docs.clear();
    memStore = createMemoryStore();

    const team = await memStore.teams.create({
      name: 'Contract Team',
      isAdminTeam: true,
      roleIds: ['admin'],
    });
    const createdKey = await createOrgApiKey(
      team._id,
      '000000000000000000000001',
      {
        description: 'Contract Org API Key',
        expiry: 'never',
        roleIds: ['admin'],
      },
    );
    orgApiKey = createdKey.key;
    const connId = newId();
    await memStore.sources.create(team._id, {
      kind: SourceKind.Log,
      name: 'App Logs',
      alias: 'app-logs',
      allowMissingTimestamp: true,
      connection: connId,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
    });
  });

  const authHeader = () => `Bearer ${orgApiKey}`;

  it('replays shipper startup probes (GET /, HEAD /, GET /_cluster/health, HEAD /:target)', async () => {
    const info = await request(app)
      .get(`${prefix}/`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(info.headers['content-type']).toMatch(/application\/json/);
    expect(info.body).toEqual({
      name: 'cbt-data-node-1',
      cluster_name: 'couchbase-traces',
      cluster_uuid: 'cbt-data-api-v1',
      version: {
        number: '7.10.2',
        build_flavor: 'oss',
        build_type: 'docker',
        build_hash: '0000000',
        build_date: '2026-01-01T00:00:00.000000Z',
        build_snapshot: false,
        lucene_version: '9.0.0',
        minimum_wire_compatibility_version: '6.8.0',
        minimum_index_compatibility_version: '6.0.0-beta1',
      },
      tagline: 'You Know, for Search',
    });

    await request(app)
      .head(`${prefix}/`)
      .set('Authorization', authHeader())
      .expect(200);

    const health = await request(app)
      .get(`${prefix}/_cluster/health`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(health.body).toEqual({
      cluster_name: 'couchbase-traces',
      status: 'green',
      timed_out: false,
      number_of_nodes: 1,
      number_of_data_nodes: 1,
    });

    await request(app)
      .head(`${prefix}/app-logs`)
      .set('Authorization', authHeader())
      .expect(200);
    await request(app)
      .head(`${prefix}/missing-source`)
      .set('Authorization', authHeader())
      .expect(404);
  });

  it('replays single-document CRUD, versioning, optimistic concurrency, and _mget exact envelopes', async () => {
    // 1. Create document
    const created = await request(app)
      .put(`${prefix}/app-logs/_create/doc-1`)
      .set('Authorization', authHeader())
      .send({
        Timestamp: '2026-12-05T10:00:00.000Z',
        Body: 'hello',
        ServiceName: 'web',
      })
      .expect(201);
    expect(created.body).toEqual({
      _index: 'app-logs',
      _id: 'doc-1',
      _version: 1,
      result: 'created',
      _shards: { total: 1, successful: 1, failed: 0 },
      _seq_no: 1,
      _primary_term: 1,
    });

    // Duplicate create -> 409 version_conflict_engine_exception
    const dup = await request(app)
      .put(`${prefix}/app-logs/_create/doc-1`)
      .set('Authorization', authHeader())
      .send({ Timestamp: '2026-12-05T10:00:00.000Z', Body: 'dup' })
      .expect(409);
    expect(dup.body).toMatchObject({
      status: 409,
      error: { type: 'version_conflict_engine_exception', index: 'app-logs' },
    });

    // 2. Index overwrite with matching if_seq_no=1&if_primary_term=1 -> _version: 2
    const replaced = await request(app)
      .put(`${prefix}/app-logs/_doc/doc-1?if_seq_no=1&if_primary_term=1`)
      .set('Authorization', authHeader())
      .send({
        Timestamp: '2026-12-05T10:00:01.000Z',
        Body: 'v2',
        ServiceName: 'web',
      })
      .expect(200);
    expect(replaced.body).toEqual({
      _index: 'app-logs',
      _id: 'doc-1',
      _version: 2,
      result: 'updated',
      _shards: { total: 1, successful: 1, failed: 0 },
      _seq_no: 2,
      _primary_term: 1,
    });

    // Stale if_seq_no=1 -> 409
    await request(app)
      .put(`${prefix}/app-logs/_doc/doc-1?if_seq_no=1&if_primary_term=1`)
      .set('Authorization', authHeader())
      .send({ Timestamp: '2026-12-05T10:00:02.000Z', Body: 'stale' })
      .expect(409);

    // External versioning refused -> 400
    await request(app)
      .put(`${prefix}/app-logs/_doc/doc-1?version=99&version_type=external`)
      .set('Authorization', authHeader())
      .send({ Timestamp: '2026-12-05T10:00:02.000Z', Body: 'ext' })
      .expect(400);

    // 3. GET _doc and _source
    const got = await request(app)
      .get(`${prefix}/app-logs/_doc/doc-1`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(got.body).toEqual({
      _index: 'app-logs',
      _id: 'doc-1',
      _version: 2,
      _seq_no: 2,
      _primary_term: 1,
      found: true,
      _source: {
        Timestamp: '2026-12-05T10:00:01.000Z',
        Body: 'v2',
        ServiceName: 'web',
      },
    });

    const srcOnly = await request(app)
      .get(`${prefix}/app-logs/_source/doc-1?_source_includes=Body`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(srcOnly.body).toEqual({ Body: 'v2' });

    // 4. Script update -> _version: 3, then noop -> result: 'noop'
    const upd = await request(app)
      .post(`${prefix}/app-logs/_update/doc-1`)
      .set('Authorization', authHeader())
      .send({
        script: {
          source: 'ctx._source.Body = params.msg',
          params: { msg: 'v3' },
        },
      })
      .expect(200);
    expect(upd.body).toEqual({
      _index: 'app-logs',
      _id: 'doc-1',
      _version: 3,
      result: 'updated',
      _shards: { total: 1, successful: 1, failed: 0 },
      _seq_no: 3,
      _primary_term: 1,
    });

    const noop = await request(app)
      .post(`${prefix}/app-logs/_update/doc-1`)
      .set('Authorization', authHeader())
      .send({ doc: { Body: 'v3' } })
      .expect(200);
    expect(noop.body.result).toBe('noop');
    expect(noop.body._version).toBe(3);

    // 5. _mget found + missing
    const mget = await request(app)
      .post(`${prefix}/app-logs/_mget`)
      .set('Authorization', authHeader())
      .send({ ids: ['doc-1', 'missing-id'] })
      .expect(200);
    expect(mget.body).toEqual({
      docs: [
        {
          _index: 'app-logs',
          _id: 'doc-1',
          _version: 3,
          _seq_no: 3,
          _primary_term: 1,
          found: true,
          _source: {
            Timestamp: '2026-12-05T10:00:01.000Z',
            Body: 'v3',
            ServiceName: 'web',
          },
        },
        {
          _index: 'app-logs',
          _id: 'missing-id',
          found: false,
        },
      ],
    });

    // 6. DELETE -> _version: 4, then 404 not_found
    const del = await request(app)
      .delete(`${prefix}/app-logs/_doc/doc-1`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(del.body).toEqual({
      _index: 'app-logs',
      _id: 'doc-1',
      _version: 4,
      result: 'deleted',
      _shards: { total: 1, successful: 1, failed: 0 },
      _seq_no: 4,
      _primary_term: 1,
    });

    const del2 = await request(app)
      .delete(`${prefix}/app-logs/_doc/doc-1`)
      .set('Authorization', authHeader())
      .expect(404);
    expect(del2.body).toEqual({
      _index: 'app-logs',
      _id: 'doc-1',
      _version: 1,
      result: 'not_found',
      _shards: { total: 1, successful: 1, failed: 0 },
      _seq_no: 0,
      _primary_term: 1,
    });
  });

  it('replays Fluent Bit / Vector NDJSON _bulk (plain + gzip + partial errors + filter_path)', async () => {
    const ndjson =
      [
        JSON.stringify({ create: { _index: 'app-logs', _id: 'b-1' } }),
        JSON.stringify({
          '@timestamp': '2026-12-05T11:00:00Z',
          message: 'line 1',
        }),
        JSON.stringify({ create: { _index: 'app-logs', _id: 'b-1' } }), // duplicate -> 409 item
        JSON.stringify({
          '@timestamp': '2026-12-05T11:00:01Z',
          message: 'dup',
        }),
        JSON.stringify({ index: { _index: 'app-logs', _id: 'b-2' } }),
        JSON.stringify({
          '@timestamp': '2026-12-05T11:00:02Z',
          message: 'line 2',
        }),
      ].join('\n') + '\n';

    const basicAuth = Buffer.from(`api_key:${orgApiKey}`).toString('base64');
    const bulkRes = await request(app)
      .post(
        `${prefix}/_bulk?filter_path=errors,items.*.status,items.*.result,items.*.error.type`,
      )
      .set('Authorization', `Basic ${basicAuth}`)
      .set('Content-Type', 'application/x-ndjson')
      .set('Content-Encoding', 'gzip')
      .send(zlib.gzipSync(Buffer.from(ndjson, 'utf8')))
      .expect(200);

    expect(bulkRes.body).toEqual({
      errors: true,
      items: [
        { create: { status: 201, result: 'created' } },
        {
          create: {
            status: 409,
            error: { type: 'version_conflict_engine_exception' },
          },
        },
        { index: { status: 201, result: 'created' } },
      ],
    });
  });

  it('replays _count, _update_by_query, _delete_by_query, and async _tasks envelopes', async () => {
    await request(app)
      .put(`${prefix}/app-logs/_doc/q-1`)
      .set('Authorization', authHeader())
      .send({
        Timestamp: '2026-12-05T12:00:00Z',
        ServiceName: 'billing',
        SeverityNumber: 9,
      })
      .expect(201);
    await request(app)
      .put(`${prefix}/app-logs/_doc/q-2`)
      .set('Authorization', authHeader())
      .send({
        Timestamp: '2026-12-05T12:00:01Z',
        ServiceName: 'billing',
        SeverityNumber: 17,
      })
      .expect(201);

    const cnt = await request(app)
      .post(`${prefix}/app-logs/_count`)
      .set('Authorization', authHeader())
      .send({ query: { match_all: {} } })
      .expect(200);
    expect(cnt.body).toEqual({
      count: 2,
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
    });

    const ubq = await request(app)
      .post(`${prefix}/app-logs/_update_by_query`)
      .set('Authorization', authHeader())
      .send({
        query: { term: { ServiceName: 'billing' } },
        script: {
          source: 'ctx._source.env = params.env',
          params: { env: 'prod' },
        },
      })
      .expect(200);
    expect(ubq.body).toMatchObject({
      timed_out: false,
      total: 2,
      updated: 2,
      deleted: 0,
      version_conflicts: 0,
      failures: [],
    });

    // Async task (`wait_for_completion=false`) + GET /_tasks/:id + POST /_tasks/:id/_cancel
    const asyncTask = await request(app)
      .post(`${prefix}/app-logs/_delete_by_query?wait_for_completion=false`)
      .set('Authorization', authHeader())
      .send({ query: { term: { ServiceName: 'billing' } } })
      .expect(200);
    expect(typeof asyncTask.body.task).toBe('string');
    const taskId = String(asyncTask.body.task);
    expect(taskId.startsWith('cbt-data-node-1:')).toBe(true);

    const taskStatus = await request(app)
      .get(`${prefix}/_tasks/${encodeURIComponent(taskId)}`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(taskStatus.body.task).toMatchObject({
      node: 'cbt-data-node-1',
      action: 'indices:data/write/delete/byquery',
      cancellable: true,
    });

    const cancelRes = await request(app)
      .post(`${prefix}/_tasks/${encodeURIComponent(taskId)}/_cancel`)
      .set('Authorization', authHeader())
      .expect(200);
    expect(cancelRes.body.nodes['cbt-data-node-1']).toBeDefined();
  });

  it('rejects unsupported DDL endpoints with explicit 400 illegal_argument_exception', async () => {
    for (const ddlPath of [
      '/_index_template/fluentbit',
      '/_template/vector',
      '/_ilm/policy/logs',
      '/_plugins/_ism/policies/logs',
      '/_aliases',
      '/_reindex',
      '/app-logs/_mapping',
      '/app-logs/_settings',
    ]) {
      const res = await request(app)
        .put(`${prefix}${ddlPath}`)
        .set('Authorization', authHeader())
        .send({})
        .expect(400);
      expect(res.body.error.type).toBe('illegal_argument_exception');
    }
  });
});
