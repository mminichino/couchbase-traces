import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { UploadMappingSchema } from '@couchbase-traces/common-utils/dist/fileUpload';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import { setUploadWriterFactoryForTests } from '@/fileUpload/batchWriter';
import {
  startUploadJobExecution,
  waitForUploadJob,
} from '@/fileUpload/jobRunner';
import { localPayloadPath } from '@/fileUpload/staging';
import { createUploadSession } from '@/fileUpload/tempStorage';
import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';

let memStore: MemoryStore;

jest.mock('@/metadata', () => ({
  getMetadataStore: () => memStore,
  metadataReadiness: () => ({ ready: true, state: 'ready' }),
}));

describe('Phase A6 100 MB NDJSON streaming import performance', () => {
  const baseTmp = path.join(__dirname, '.tmp-perf-uploads');
  let tmpDir: string;

  beforeEach(async () => {
    await fsp.mkdir(baseTmp, { recursive: true });
    tmpDir = await fsp.mkdtemp(path.join(baseTmp, 'perf-'));
    process.env.CBT_UPLOAD_STAGING = 'local';
    process.env.CBT_UPLOAD_TEMP_DIR = tmpDir;
    process.env.CBT_UPLOAD_MAX_BYTES = String(200 * 1024 * 1024);
    process.env.CBT_UPLOAD_BATCH_SIZE = '2000';
    memStore = createMemoryStore();
  });

  afterEach(async () => {
    setUploadWriterFactoryForTests(null);
    delete process.env.CBT_UPLOAD_STAGING;
    delete process.env.CBT_UPLOAD_TEMP_DIR;
    delete process.env.CBT_UPLOAD_MAX_BYTES;
    delete process.env.CBT_UPLOAD_BATCH_SIZE;
    await fsp.rm(baseTmp, { recursive: true, force: true });
  });

  it('streams and imports a 100 MB NDJSON payload in well under 2 minutes', async () => {
    const team = await memStore.teams.create({
      name: 'Perf Team',
      isAdminTeam: false,
      roleIds: ['admin'],
    });
    const conn = await memStore.connections.create(team._id, {
      name: 'Perf CB',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: 'pw',
      kind: 'couchbase',
    });
    const source = await memStore.sources.create(team._id, {
      kind: SourceKind.Log,
      name: 'Perf Logs',
      alias: 'perf-logs',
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

    // Generate a >= 100 MB NDJSON file on disk (~400,000 rows of ~265 bytes each).
    const sampleLine =
      JSON.stringify({
        timestamp: '2026-04-18T12:00:00.123Z',
        service: 'checkout-gateway',
        severity: 'INFO',
        latency_ms: 42.5,
        region: 'us-east-1',
        message:
          'Processed customer order checkout request successfully with verified payment token and inventory reservation',
      }) + '\n';
    const lineBytes = Buffer.byteLength(sampleLine, 'utf8');
    const targetBytes = 100 * 1024 * 1024;
    const totalRows = Math.ceil(targetBytes / lineBytes);
    const exactBytes = totalRows * lineBytes;

    const session = await createUploadSession({
      teamId: team._id,
      userId: 'perf-user',
      fileName: '100mb.ndjson',
      totalBytes: exactBytes,
    });

    const payloadPath = localPayloadPath(session.sessionId);
    const chunkRows = 2000;
    const chunkBuf = Buffer.from(sampleLine.repeat(chunkRows), 'utf8');
    await new Promise<void>((resolve, reject) => {
      const ws = fs.createWriteStream(payloadPath);
      let remaining = totalRows;
      const writeMore = () => {
        while (remaining > 0) {
          const batch = Math.min(remaining, chunkRows);
          const buf =
            batch === chunkRows
              ? chunkBuf
              : Buffer.from(sampleLine.repeat(batch), 'utf8');
          remaining -= batch;
          if (!ws.write(buf)) {
            ws.once('drain', writeMore);
            return;
          }
        }
        ws.end();
      };
      ws.on('finish', resolve);
      ws.on('error', reject);
      writeMore();
    });

    let writtenDocs = 0;
    setUploadWriterFactoryForTests(async () => ({
      async writeBatch(docs) {
        writtenDocs += docs.length;
        return [];
      },
      async close() {},
    }));

    const job = await memStore.uploadJobs.create({
      team: team._id,
      createdBy: 'perf-user',
      sessionId: session.sessionId,
      fileName: '100mb.ndjson',
      fileBytes: exactBytes,
      gzipped: false,
      targetSourceId: source._id,
      targetSourceName: source.name,
      targetSourceAlias: 'perf-logs',
      createdNewSource: false,
      mapping: UploadMappingSchema.parse({
        format: 'ndjson',
        timestampField: 'timestamp',
        timestampFormat: 'iso8601',
        mapToOtelLogs: true,
        bodyField: 'message',
        severityField: 'severity',
        serviceNameField: 'service',
      }),
    });

    const startMs = performance.now();
    await startUploadJobExecution(job._id);
    await waitForUploadJob(job._id);
    const elapsedMs = performance.now() - startMs;

    const finished = await memStore.uploadJobs.get(team._id, job._id);
    expect(exactBytes).toBeGreaterThanOrEqual(targetBytes);
    expect(finished?.status).toBe('completed');
    expect(finished?.rowsRead).toBe(totalRows);
    expect(finished?.rowsWritten).toBe(totalRows);
    expect(finished?.rowsFailed).toBe(0);
    expect(writtenDocs).toBe(totalRows);
    // Gate target: < 120,000 ms (2 minutes)
    expect(elapsedMs).toBeLessThan(120_000);
  }, 130_000);
});
