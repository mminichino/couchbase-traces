import { EXPORT_TRUNCATED_HEADER } from '@couchbase-traces/common-utils/dist/reporting';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import apiApp from '@/api-app';
import { createOrgApiKey } from '@/controllers/orgApiKey';
import { setMetadataStoreForTests } from '@/metadata';
import { runTeamCascadeDelete } from '@/metadata/teamDelete';
import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';
import { TEAM_HEADER } from '@/middleware/auth';
import { setReportRowFetcherForTests } from '@/reporting/chartDataFetcher';
import { drainReportJobsOnce } from '@/reporting/jobRunner';

describe('Phase A7 Reporting: sync/async threshold, chunking, lease, restart recovery, truncation, retention & External v2', () => {
  let store: MemoryStore;
  let teamId: string;
  let sourceId: string;
  let apiKey: string;
  let apiKeyOwnerId: string;

  const DATE_RANGE: [string, string] = [
    '2026-12-05T00:00:00.000Z',
    '2026-12-05T01:00:00.000Z',
  ];

  beforeEach(async () => {
    store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.create({
      name: 'Resilience Team',
      isAdminTeam: false,
      roleIds: ['admin'],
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
      name: 'Logs',
      connection: conn._id,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      implicitColumnExpression: 'Body',
      defaultTableSelectExpression: 'Timestamp, Body',
    });
    sourceId = src._id;

    const creator = '000000000000000000000001';
    const createdKey = await createOrgApiKey(teamId, creator, {
      description: 'Exporter API Key',
      expiry: 'never',
      roleIds: ['admin'],
    });
    apiKey = createdKey.key;
    apiKeyOwnerId = createdKey.doc._id;
  });

  afterEach(() => {
    setReportRowFetcherForTests(null);
    delete process.env.CBT_EXPORT_SYNC_MAX_ROWS;
    delete process.env.CBT_EXPORT_MAX_ROWS;
    delete process.env.CBT_EXPORT_MAX_BYTES;
    delete process.env.CBT_REPORT_CHUNK_MAX_BYTES;
  });

  it('queues large exports above CBT_EXPORT_SYNC_MAX_ROWS, splits multi-chunk binary artifacts, and streams reassembled download', async () => {
    process.env.CBT_EXPORT_SYNC_MAX_ROWS = '5';
    process.env.CBT_REPORT_CHUNK_MAX_BYTES = '128'; // Force multiple chunks

    const syntheticRows = Array.from({ length: 12 }, (_, idx) => ({
      Timestamp: `2026-12-05T00:00:${String(idx).padStart(2, '0')}.000Z`,
      Body: `event-payload-line-${idx}-with-padding`,
    }));

    setReportRowFetcherForTests(async ({ config }) => {
      const lim = 'limit' in config ? config.limit : undefined;
      const offset = lim?.offset ?? 0;
      const limit = lim?.limit ?? 100;
      return syntheticRows.slice(offset, offset + limit);
    });

    // Hold the runner lease briefly so wakeReportRunner pauses while we test 409 before completion
    const pauseLease = await store.locks.acquire(
      'report-runner',
      30_000,
      'pause-holder',
    );
    expect(pauseLease).not.toBeNull();

    // POST /reports/stream exceeds syncMaxRows=5 -> returns 202 queued job!
    const queueRes = await request(apiApp)
      .post('/reports/stream')
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .send({
        type: 'ndjson',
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

    expect(queueRes.body.mode).toBe('job');
    const jobId: string = queueRes.body.job.id;

    // Downloading before completion returns 409 Conflict
    await request(apiApp)
      .get(`/reports/${jobId}/download`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .expect(409);

    await store.locks.release(pauseLease!);

    // Run worker once
    const started = await drainReportJobsOnce();
    expect(started).toBe(1);

    const jobMeta = await store.reportJobs.get(teamId, jobId);
    expect(jobMeta?.status).toBe('completed');
    expect(jobMeta?.rowCount).toBe(12);
    expect(jobMeta?.chunkCount).toBeGreaterThan(2); // Split across multiple <=128B chunks!

    // Download reassembled stream
    const dlRes = await request(apiApp)
      .get(`/reports/${jobId}/download`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .expect(200);

    expect(dlRes.headers[EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe('false');
    const lines = dlRes.text.trim().split('\n');
    expect(lines).toHaveLength(12);
    expect(JSON.parse(lines[0]!)).toEqual(syntheticRows[0]);
    expect(JSON.parse(lines[11]!)).toEqual(syntheticRows[11]);
  });

  it('honors distributed lease lock and recovers orphaned running jobs after API restart', async () => {
    setReportRowFetcherForTests(async ({ config }) => {
      const lim = 'limit' in config ? config.limit : undefined;
      if ((lim?.offset ?? 0) > 0) return [];
      return [{ Timestamp: '2026-12-05T00:00:00.000Z', Body: 'resumed-ok' }];
    });

    // Simulate an orphaned job left in `running` state by a crashed replica
    const orphan = await store.reportJobs.create({
      team: teamId,
      ownerId: apiKeyOwnerId,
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
      options: { includeBom: false },
      fileName: 'orphan.csv',
      contentType: 'text/csv; charset=utf-8',
    });
    await store.reportJobs.update(teamId, orphan.id, {
      status: 'running',
      workerId: 'dead-replica-1',
      attempts: 1,
    });

    // Another replica currently holds the `report-runner` lease -> runner backs off
    const busyLease = await store.locks.acquire(
      'report-runner',
      30_000,
      'busy-replica-99',
    );
    expect(busyLease).not.toBeNull();
    const blockedRun = await drainReportJobsOnce({ staleThresholdMs: 0 });
    expect(blockedRun).toBe(0);

    // Release lease and let runner recover & complete the orphaned job!
    await store.locks.release(busyLease!);
    const recoveredRun = await drainReportJobsOnce({ staleThresholdMs: 0 });
    expect(recoveredRun).toBe(1);

    const updated = await store.reportJobs.get(teamId, orphan.id);
    expect(updated?.status).toBe('completed');
    expect(updated?.attempts).toBe(2);
    expect(updated?.rowCount).toBe(1);
  });

  it('records truncation headers/flags on row & byte limits and cleans up expired/deleted artifacts', async () => {
    process.env.CBT_EXPORT_MAX_ROWS = '3';

    setReportRowFetcherForTests(async () => [
      { Timestamp: '2026-12-05T00:00:01.000Z', Body: 'r1' },
      { Timestamp: '2026-12-05T00:00:02.000Z', Body: 'r2' },
      { Timestamp: '2026-12-05T00:00:03.000Z', Body: 'r3' },
      { Timestamp: '2026-12-05T00:00:04.000Z', Body: 'r4' },
    ]);

    // Sync truncation header check
    const syncTruncRes = await request(apiApp)
      .post('/reports/stream')
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .send({
        type: 'ndjson',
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
      .expect(200);

    expect(syncTruncRes.headers[EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe(
      'true',
    );
    expect(syncTruncRes.text.trim().split('\n')).toHaveLength(3);

    // External API v2 lifecycle + byte truncation + delete cleanup
    process.env.CBT_EXPORT_MAX_ROWS = '100';
    process.env.CBT_EXPORT_MAX_BYTES = '80'; // Force byte-limit truncation

    const extCreate = await request(apiApp)
      .post('/api/v2/reports')
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .send({
        type: 'ndjson',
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

    const extJobId: string = extCreate.body.data.id;
    await drainReportJobsOnce();

    const extStatus = await request(apiApp)
      .get(`/api/v2/reports/${extJobId}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .expect(200);
    expect(extStatus.body.data.status).toBe('completed');
    expect(extStatus.body.data.truncated).toBe(true);

    const extDl = await request(apiApp)
      .get(`/api/v2/reports/${extJobId}/download`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .expect(200);
    expect(extDl.headers[EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe('true');

    // Expired artifact returns 410 Gone
    await store.reportJobs.update(teamId, extJobId, {
      expiresAt: new Date(Date.now() - 10_000).toISOString(),
    });
    await request(apiApp)
      .get(`/api/v2/reports/${extJobId}/download`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .expect(410);

    // Delete via External API v2 removes both job and binary chunks
    await request(apiApp)
      .delete(`/api/v2/reports/${extJobId}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set(TEAM_HEADER, teamId)
      .expect(204);

    expect(await store.reportJobs.get(teamId, extJobId)).toBeNull();
    expect(await store.reportJobs.readChunk(extJobId, 0)).toBeNull();

    // Cascade delete on team deletion removes remaining jobs & chunks
    const teamJob = await store.reportJobs.create({
      team: teamId,
      ownerId: 'api-key',
      type: 'csv',
      sourceObject: {
        kind: 'search',
        sourceId,
        select: 'Body',
        where: '',
        whereLanguage: 'lucene',
        orderBy: '',
        filters: [],
        dateRange: DATE_RANGE,
      },
      options: { includeBom: false },
      fileName: 'cascade.csv',
      contentType: 'text/csv; charset=utf-8',
    });
    await store.reportJobs.writeChunk(
      teamJob.id,
      0,
      Buffer.from('Body\r\nok\r\n'),
      new Date(Date.now() + 7 * 86_400_000).toISOString(),
    );
    await store.reportJobs.update(teamId, teamJob.id, { chunkCount: 1 });

    await runTeamCascadeDelete(store, teamId);
    expect(await store.reportJobs.getAnyTeam(teamJob.id)).toBeNull();
    expect(await store.reportJobs.readChunk(teamJob.id, 0)).toBeNull();
  });
});
