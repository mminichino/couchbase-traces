import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import { createMemoryCouchbaseCollection } from '@/dataApi/__tests__/fixtures/memoryDataApiHarness';
import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';
import { TEAM_HEADER } from '@/middleware/auth';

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

import app from '@/api-app';
import { createOrgApiKey } from '@/controllers/orgApiKey';
import {
  resumeIncompleteUploadJobs,
  startUploadJobExecution,
  waitForUploadJob,
} from '@/fileUpload/jobRunner';
import { sweepAbandonedUploads } from '@/fileUpload/tempStorage';

describe('Phase A6 File Upload API, privileges, sweeper, cancel & restart resume', () => {
  let tmpDir: string;
  let teamId: string;
  let sourceId: string;
  let adminKey: string;
  let viewerKey: string;
  let appendOnlyUploaderKey: string;
  let readOnlyUploaderKey: string;

  beforeEach(async () => {
    const baseTmp = path.join(__dirname, '.tmp-uploads');
    await fsp.mkdir(baseTmp, { recursive: true });
    tmpDir = await fsp.mkdtemp(path.join(baseTmp, 'run-'));
    process.env.CBT_UPLOAD_STAGING = 'local';
    process.env.CBT_UPLOAD_TEMP_DIR = tmpDir;
    process.env.CBT_UPLOAD_MAX_BYTES = '1048576'; // 1 MB test ceiling
    process.env.CBT_UPLOAD_BATCH_SIZE = '3';
    process.env.CBT_COUCHBASE_PROVISION_USER = 'cbt_provision';
    process.env.CBT_COUCHBASE_PROVISION_PASSWORD = 'provision-secret';
    memCb.collection.docs.clear();
    memCb.cluster.createdCollections.length = 0;
    memStore = createMemoryStore();

    const team = await memStore.teams.create({
      name: 'Upload Team',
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

    const source = await memStore.sources.create(teamId, {
      kind: SourceKind.Log,
      name: 'Logs',
      alias: 'otel-logs',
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
    sourceId = source._id;

    const appendRole = await memStore.roles.create({
      name: 'Upload Append Only',
      description: 'Can upload into existing logs but cannot create sources',
      features: buildFeaturesMap('none', {
        fileUpload: 'all',
        sources: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        { sourcePatterns: ['otel-logs'], privileges: ['createDoc', 'read'] },
      ],
      systemKeyspaces: false,
    });

    const readUploaderRole = await memStore.roles.create({
      name: 'Upload Without Source Write',
      description: 'Has fileUpload feature but only read on sources',
      features: buildFeaturesMap('none', {
        fileUpload: 'all',
        sources: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: ['*'], privileges: ['read'] }],
      systemKeyspaces: false,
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
    appendOnlyUploaderKey = (
      await createOrgApiKey(teamId, creator, {
        description: 'append-uploader',
        expiry: 'never',
        roleIds: [appendRole._id],
      })
    ).key;
    readOnlyUploaderKey = (
      await createOrgApiKey(teamId, creator, {
        description: 'read-only-uploader',
        expiry: 'never',
        roleIds: [readUploaderRole._id],
      })
    ).key;
  });

  afterEach(async () => {
    delete process.env.CBT_UPLOAD_STAGING;
    delete process.env.CBT_UPLOAD_TEMP_DIR;
    delete process.env.CBT_UPLOAD_MAX_BYTES;
    delete process.env.CBT_UPLOAD_BATCH_SIZE;
    delete process.env.CBT_COUCHBASE_PROVISION_USER;
    delete process.env.CBT_COUCHBASE_PROVISION_PASSWORD;
    await fsp.rm(path.join(__dirname, '.tmp-uploads'), {
      recursive: true,
      force: true,
    });
  });

  const authHeaders = (key: string) => ({
    Authorization: `Bearer ${key}`,
    [TEAM_HEADER]: teamId,
  });

  async function uploadWholeBuffer(
    key: string,
    fileName: string,
    buf: Buffer,
  ): Promise<string> {
    const createRes = await request(app)
      .post('/uploads/sessions')
      .set(authHeaders(key))
      .send({ fileName, totalBytes: buf.length })
      .expect(201);
    const sessionId = String(createRes.body.session.sessionId);

    const mid = Math.max(1, Math.floor(buf.length / 2));
    await request(app)
      .post(`/uploads/sessions/${sessionId}/chunks?offset=0`)
      .set({
        ...authHeaders(key),
        'Content-Type': 'application/octet-stream',
      })
      .send(buf.subarray(0, mid))
      .expect(200);

    if (mid < buf.length) {
      await request(app)
        .post(`/uploads/sessions/${sessionId}/chunks?offset=${mid}`)
        .set({
          ...authHeaders(key),
          'Content-Type': 'application/octet-stream',
        })
        .send(buf.subarray(mid))
        .expect(200);
    }
    return sessionId;
  }

  it('enforces RBAC at session creation, analyze, target validation, and import', async () => {
    await request(app)
      .post('/uploads/sessions')
      .set(authHeaders(viewerKey))
      .send({ fileName: 'data.csv', totalBytes: 100 })
      .expect(403);

    const csvBuf = Buffer.from(
      'ts,service,msg\n2026-04-18T12:00:00Z,billing,paid\n',
      'utf8',
    );
    const roSession = await uploadWholeBuffer(
      readOnlyUploaderKey,
      'data.csv',
      csvBuf,
    );

    await request(app)
      .post(`/uploads/sessions/${roSession}/analyze`)
      .set(authHeaders(readOnlyUploaderKey))
      .send({ targetSourceId: sourceId })
      .expect(403);

    await request(app)
      .post('/uploads/validate-target')
      .set(authHeaders(readOnlyUploaderKey))
      .send({ mode: 'existing', sourceId })
      .expect(403);

    const appendSession = await uploadWholeBuffer(
      appendOnlyUploaderKey,
      'data.csv',
      csvBuf,
    );
    const analyzeRes = await request(app)
      .post(`/uploads/sessions/${appendSession}/analyze`)
      .set(authHeaders(appendOnlyUploaderKey))
      .send({ targetSourceId: sourceId })
      .expect(200);

    await request(app)
      .post('/uploads/validate-target')
      .set(authHeaders(appendOnlyUploaderKey))
      .send({ mode: 'new', name: 'New Logs', alias: 'new-logs' })
      .expect(403);

    const importRes = await request(app)
      .post('/uploads/import')
      .set(authHeaders(appendOnlyUploaderKey))
      .send({
        sessionId: appendSession,
        mapping: analyzeRes.body.analysis.suggestedMapping,
        target: { mode: 'existing', sourceId },
      })
      .expect(202);

    await waitForUploadJob(String(importRes.body.job._id));
    expect(memCb.collection.docs.size).toBe(1);
    const written = Array.from(memCb.collection.docs.values())[0]!;
    expect(written.body.Body).toBe('paid');
    expect(written.body.ServiceName).toBe('billing');
  });

  it('rejects oversized uploads and spoofed binary files', async () => {
    await request(app)
      .post('/uploads/sessions')
      .set(authHeaders(adminKey))
      .send({ fileName: 'huge.ndjson', totalBytes: 5 * 1024 * 1024 })
      .expect(413);

    const pdfBytes = Buffer.from('%PDF-1.7\nfake binary content', 'utf8');
    const createRes = await request(app)
      .post('/uploads/sessions')
      .set(authHeaders(adminKey))
      .send({ fileName: 'spoofed.csv', totalBytes: pdfBytes.length })
      .expect(201);

    await request(app)
      .post(
        `/uploads/sessions/${String(createRes.body.session.sessionId)}/chunks?offset=0`,
      )
      .set({
        ...authHeaders(adminKey),
        'Content-Type': 'application/octet-stream',
      })
      .send(pdfBytes)
      .expect(415);
  });

  it('imports gzipped CSV into a newly created source and downloads per-row error CSV', async () => {
    const csvText = [
      'timestamp,latency_ms,status,message',
      '2026-04-18T12:00:00Z,42,ok,Request succeeded',
      '2026-04-18T12:00:01Z,not_a_number,err,Bad latency row',
      'invalid-timestamp,15,ok,Bad timestamp row',
      '2026-04-18T12:00:03Z,19,ok,Second valid row',
      '2026-04-18T12:00:04Z,28,ok,Third valid row',
    ].join('\n');
    const gzBuf = zlib.gzipSync(Buffer.from(csvText, 'utf8'));

    const sessionId = await uploadWholeBuffer(
      adminKey,
      'requests.csv.gz',
      gzBuf,
    );
    const analyzeRes = await request(app)
      .post(`/uploads/sessions/${sessionId}/analyze`)
      .set(authHeaders(adminKey))
      .send({
        overrideMapping: {
          fieldTypes: { latency_ms: 'number' },
        },
      })
      .expect(200);

    expect(analyzeRes.body.analysis.gzipped).toBe(true);
    expect(analyzeRes.body.analysis.format).toBe('csv');
    expect(analyzeRes.body.analysis.suggestedMapping.timestampField).toBe(
      'timestamp',
    );

    const importRes = await request(app)
      .post('/uploads/import')
      .set(authHeaders(adminKey))
      .send({
        sessionId,
        mapping: analyzeRes.body.analysis.suggestedMapping,
        target: {
          mode: 'new',
          name: 'Imported Requests',
          alias: 'imported-requests',
          ttlSeconds: 86400,
        },
      })
      .expect(202);

    const jobId = String(importRes.body.job._id);
    await waitForUploadJob(jobId);

    const statusRes = await request(app)
      .get(`/uploads/jobs/${jobId}`)
      .set(authHeaders(adminKey))
      .expect(200);

    expect(statusRes.body.job.status).toBe('completed');
    expect(statusRes.body.job.createdNewSource).toBe(true);
    expect(statusRes.body.job.rowsRead).toBe(5);
    expect(statusRes.body.job.rowsWritten).toBe(3);
    expect(statusRes.body.job.rowsFailed).toBe(2);
    expect(memCb.cluster.createdCollections.length).toBe(1);

    const errCsvRes = await request(app)
      .get(`/uploads/jobs/${jobId}/errors.csv`)
      .set(authHeaders(adminKey))
      .expect(200);
    expect(errCsvRes.headers['content-type']).toContain('text/csv');
    expect(errCsvRes.text).toContain('line,message,raw');
    expect(errCsvRes.text).toContain(
      'Cannot coerce ""not_a_number"" to number',
    );
    expect(errCsvRes.text).toContain('Invalid timestamp');
  });

  it('reports whether new sources can be provisioned and rejects them without a credential', async () => {
    const withCred = await request(app)
      .get('/uploads/config')
      .set(authHeaders(adminKey))
      .expect(200);
    expect(withCred.body.canProvisionSources).toBe(true);

    const saved = { ...process.env };
    for (const key of [
      'CBT_COUCHBASE_PROVISION_USER',
      'CBT_COUCHBASE_PROVISION_PASSWORD',
      'CBT_COUCHBASE_ADMIN_USER',
      'CBT_COUCHBASE_ADMIN_PASSWORD',
      'CBT_TEST_COUCHBASE_RBAC_ADMIN_USER',
      'CBT_TEST_COUCHBASE_RBAC_ADMIN_PASSWORD',
    ]) {
      Reflect.deleteProperty(process.env, key);
    }
    try {
      const without = await request(app)
        .get('/uploads/config')
        .set(authHeaders(adminKey))
        .expect(200);
      expect(without.body.canProvisionSources).toBe(false);

      const res = await request(app)
        .post('/uploads/validate-target')
        .set(authHeaders(adminKey))
        .send({ mode: 'new', name: 'No Cred', alias: 'no-cred' })
        .expect(400);
      expect(res.body.code).toBe('PROVISIONING_NOT_CONFIGURED');
      expect(memCb.cluster.createdCollections.length).toBe(0);
    } finally {
      Object.assign(process.env, saved);
    }
  });

  it('supports mid-import cancellation and deterministic zero-duplicate resume after restart', async () => {
    const lines = Array.from({ length: 10 }, (_, idx) =>
      JSON.stringify({
        timestamp: `2026-04-18T12:00:${String(idx).padStart(2, '0')}Z`,
        seq: idx + 1,
        message: `event-${idx + 1}`,
      }),
    ).join('\n');
    const buf = Buffer.from(lines, 'utf8');

    // 1. Mid-import cancellation
    const cancelSession = await uploadWholeBuffer(
      adminKey,
      'cancel.ndjson',
      buf,
    );
    const cancelAnalyze = await request(app)
      .post(`/uploads/sessions/${cancelSession}/analyze`)
      .set(authHeaders(adminKey))
      .send({})
      .expect(200);

    const cancelJobDoc = await memStore.uploadJobs.create({
      team: teamId,
      createdBy: 'admin',
      sessionId: cancelSession,
      fileName: 'cancel.ndjson',
      fileBytes: buf.length,
      gzipped: false,
      targetSourceId: sourceId,
      targetSourceName: 'Logs',
      targetSourceAlias: 'otel-logs',
      createdNewSource: false,
      mapping: {
        ...cancelAnalyze.body.analysis.suggestedMapping,
        mapToOtelLogs: true,
      },
    });

    await startUploadJobExecution(cancelJobDoc._id, {
      onBatchHookForTests: async rowsDone => {
        if (rowsDone >= 3) {
          await request(app)
            .post(`/uploads/jobs/${cancelJobDoc._id}/cancel`)
            .set(authHeaders(adminKey))
            .expect(200);
        }
      },
    });

    const cancelledJob = await memStore.uploadJobs.get(
      teamId,
      cancelJobDoc._id,
    );
    expect(cancelledJob?.status).toBe('cancelled');
    expect(cancelledJob?.rowsWritten).toBeLessThan(10);

    // 2. Simulated API crash mid-import + idempotent resume after restart
    memCb.collection.docs.clear();
    const resumeSession = await uploadWholeBuffer(
      adminKey,
      'resume.ndjson',
      buf,
    );
    const resumeJobDoc = await memStore.uploadJobs.create({
      team: teamId,
      createdBy: 'admin',
      sessionId: resumeSession,
      fileName: 'resume.ndjson',
      fileBytes: buf.length,
      gzipped: false,
      targetSourceId: sourceId,
      targetSourceName: 'Logs',
      targetSourceAlias: 'otel-logs',
      createdNewSource: false,
      mapping: {
        ...cancelAnalyze.body.analysis.suggestedMapping,
        mapToOtelLogs: true,
      },
    });

    await startUploadJobExecution(resumeJobDoc._id, {
      onBatchHookForTests: rowsDone => {
        if (rowsDone >= 6) {
          throw new Error('__SIMULATED_RESTART__');
        }
      },
    });

    const midCrash = await memStore.uploadJobs.get(teamId, resumeJobDoc._id);
    expect(midCrash?.status).toBe('running');
    expect(midCrash?.rowsWritten).toBe(6);

    const resumedIds = await resumeIncompleteUploadJobs();
    expect(resumedIds).toContain(resumeJobDoc._id);
    await waitForUploadJob(resumeJobDoc._id);

    const completed = await memStore.uploadJobs.get(teamId, resumeJobDoc._id);
    expect(completed?.status).toBe('completed');
    expect(completed?.rowsRead).toBe(10);
    expect(completed?.rowsWritten).toBe(10);
    expect(memCb.collection.docs.size).toBe(10);
  });

  it('sweeps abandoned temp upload sessions after 24 hours while keeping recent sessions', async () => {
    const buf = Buffer.from('a,b\n1,2\n', 'utf8');
    const oldSessionId = await uploadWholeBuffer(adminKey, 'old.csv', buf);
    const freshSessionId = await uploadWholeBuffer(adminKey, 'fresh.csv', buf);

    const twentyFiveHoursLater = Date.now() + 25 * 60 * 60 * 1000;
    const sweepRes = await sweepAbandonedUploads({
      nowMs: twentyFiveHoursLater,
      activeSessionIds: new Set([freshSessionId]),
    });
    expect(sweepRes.removedSessions).toBe(1);

    await request(app)
      .post(`/uploads/sessions/${oldSessionId}/analyze`)
      .set(authHeaders(adminKey))
      .send({})
      .expect(404);

    await request(app)
      .post(`/uploads/sessions/${freshSessionId}/analyze`)
      .set(authHeaders(adminKey))
      .send({})
      .expect(200);
  });
});
