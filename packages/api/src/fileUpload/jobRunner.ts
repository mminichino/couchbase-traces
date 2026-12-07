import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';

import {
  type ParsedRecordItem,
  transformParsedRecord,
  type UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';

import { getDataApiConfig } from '@/dataApi/config';
import { primaryTimestampField } from '@/dataApi/timestampAndRls';
import { getMetadataStore } from '@/metadata';
import { iso } from '@/metadata/schemas/common';
import logger from '@/utils/logger';

import {
  createDefaultA5BatchWriter,
  IncrementalRecordExtractor,
  type PreparedUploadDoc,
  setUploadWriterFactoryForTests,
  type UploadBatchWriter,
  type UploadWriterFactory,
} from './batchWriter';
import { getUploadConfig } from './config';
import { appendJobErrorsCsv, getSessionPayloadPath } from './tempStorage';

export {
  type PreparedUploadDoc,
  setUploadWriterFactoryForTests,
  type UploadBatchWriter,
  type UploadWriterFactory,
};

const activeControllers = new Map<string, AbortController>();
const activePromises = new Map<string, Promise<void>>();

export function cancelRunningUploadJob(jobId: string): void {
  activeControllers.get(jobId)?.abort();
}

export async function waitForUploadJob(jobId: string): Promise<void> {
  await activePromises.get(jobId);
}

export function startUploadJobExecution(
  jobId: string,
  opts?: { onBatchHookForTests?: (rowsRead: number) => Promise<void> | void },
): Promise<void> {
  const existing = activePromises.get(jobId);
  if (existing) return existing;

  const abort = new AbortController();
  activeControllers.set(jobId, abort);

  const runPromise = executeJobInternal(jobId, abort.signal, opts)
    .catch(err => {
      logger.error({ err, jobId }, 'Unexpected upload job runner failure');
    })
    .finally(() => {
      activeControllers.delete(jobId);
      activePromises.delete(jobId);
    });
  activePromises.set(jobId, runPromise);
  return runPromise;
}

async function executeJobInternal(
  jobId: string,
  signal: AbortSignal,
  opts?: { onBatchHookForTests?: (rowsRead: number) => Promise<void> | void },
): Promise<void> {
  const store = getMetadataStore();
  const job = await store.uploadJobs.getAnyTeam(jobId);
  if (!job) return;
  if (
    job.status === 'completed' ||
    job.status === 'cancelled' ||
    job.status === 'failed'
  ) {
    return;
  }
  if (job.cancelRequested || signal.aborted) {
    await store.uploadJobs.updateProgress(job.team, job._id, {
      status: 'cancelled',
      completedAt: iso(new Date()),
    });
    return;
  }

  const source = await store.sources.get(job.team, job.targetSourceId);
  if (!source) {
    await store.uploadJobs.updateProgress(job.team, job._id, {
      status: 'failed',
      errorMessage: 'Target source no longer exists',
      completedAt: iso(new Date()),
    });
    return;
  }

  const payloadPath = getSessionPayloadPath(job.sessionId);
  try {
    await fs.promises.access(payloadPath);
  } catch {
    await store.uploadJobs.updateProgress(job.team, job._id, {
      status: 'failed',
      errorMessage: 'Temporary upload payload file is missing or expired',
      completedAt: iso(new Date()),
    });
    return;
  }

  await store.uploadJobs.updateProgress(job.team, job._id, {
    status: 'running',
    startedAt: job.startedAt ?? iso(new Date()),
  });

  const cfg = getUploadConfig();
  const targetTsField = primaryTimestampField(source);
  const checkpointRows = job.rowsRead;
  let seenRows = 0;
  let rowsRead = job.rowsRead;
  let rowsWritten = job.rowsWritten;
  let rowsFailed = job.rowsFailed;
  let bytesProcessed = 0;
  let minTs = job.minTimestampIso;
  let maxTs = job.maxTimestampIso;
  const errorSample: UploadRowError[] = [...job.errorSample];

  const writer = await createDefaultA5BatchWriter({ source, job });
  const extractor = new IncrementalRecordExtractor(job.mapping, {
    maxLineBytes: getDataApiConfig().maxDocBytes,
  });
  const decoder = new StringDecoder('utf8');
  let pendingDocs: PreparedUploadDoc[] = [];
  let pendingErrors: UploadRowError[] = [];

  const isCancelledNow = async (): Promise<boolean> => {
    if (signal.aborted) return true;
    const latest = await store.uploadJobs.get(job.team, job._id);
    return Boolean(latest?.cancelRequested);
  };

  const flushBatch = async (forceCheckpoint: boolean): Promise<boolean> => {
    if (
      pendingDocs.length === 0 &&
      pendingErrors.length === 0 &&
      !forceCheckpoint
    ) {
      return false;
    }
    if (await isCancelledNow()) {
      await store.uploadJobs.updateProgress(job.team, job._id, {
        status: 'cancelled',
        bytesProcessed: Math.min(bytesProcessed, job.fileBytes),
        rowsRead,
        rowsWritten,
        rowsFailed,
        errorSample,
        minTimestampIso: minTs,
        maxTimestampIso: maxTs,
        completedAt: iso(new Date()),
      });
      return true;
    }

    if (pendingDocs.length > 0) {
      const batch = pendingDocs;
      pendingDocs = [];
      const writeFailures = await writer.writeBatch(batch);
      rowsWritten += batch.length - writeFailures.length;
      rowsFailed += writeFailures.length;
      for (const f of writeFailures) {
        pendingErrors.push({ line: f.line, message: f.message });
      }
    }

    if (pendingErrors.length > 0) {
      const errs = pendingErrors;
      pendingErrors = [];
      for (const e of errs) {
        if (errorSample.length < 500) errorSample.push(e);
      }
      await appendJobErrorsCsv(job._id, errs);
    }

    await store.uploadJobs.updateProgress(job.team, job._id, {
      bytesProcessed: Math.min(bytesProcessed, job.fileBytes),
      rowsRead,
      rowsWritten,
      rowsFailed,
      errorSample,
      minTimestampIso: minTs,
      maxTimestampIso: maxTs,
    });

    if (opts?.onBatchHookForTests) {
      await opts.onBatchHookForTests(rowsRead);
    }
    return false;
  };

  const handleParsed = async (
    items: ParsedRecordItem[],
    errors: UploadRowError[],
  ): Promise<boolean> => {
    for (const err of errors) {
      seenRows++;
      if (seenRows <= checkpointRows) continue;
      rowsRead++;
      rowsFailed++;
      pendingErrors.push(err);
    }
    for (const item of items) {
      seenRows++;
      if (seenRows <= checkpointRows) continue;
      rowsRead++;
      const res = transformParsedRecord(item.record, item.line, job.mapping, {
        targetTimestampField: targetTsField,
      });
      if (!res.ok) {
        rowsFailed++;
        pendingErrors.push(res.error);
        continue;
      }
      const isoTs = new Date(res.eventTimeMs).toISOString();
      if (!minTs || isoTs < minTs) minTs = isoTs;
      if (!maxTs || isoTs > maxTs) maxTs = isoTs;
      pendingDocs.push({
        id: `u_${job._id}_${seenRows}`,
        doc: res.doc,
        eventTimeMs: res.eventTimeMs,
        line: item.line,
      });
      if (pendingDocs.length >= cfg.batchSize) {
        if (await flushBatch(false)) return true;
      }
    }
    return false;
  };

  try {
    const rawStream = fs.createReadStream(payloadPath, {
      highWaterMark: 256 * 1024,
    });
    rawStream.on('data', (buf: Buffer | string) => {
      bytesProcessed +=
        typeof buf === 'string' ? Buffer.byteLength(buf) : buf.length;
    });
    const textSource = job.gzipped
      ? rawStream.pipe(zlib.createGunzip())
      : rawStream;

    let cancelled = false;
    for await (const chunk of textSource) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const str = decoder.write(buf);
      if (str) {
        const { items, errors } = extractor.push(str);
        if (await handleParsed(items, errors)) {
          cancelled = true;
          rawStream.destroy();
          break;
        }
      }
    }

    if (!cancelled) {
      const tailStr = decoder.end();
      if (tailStr) {
        const { items, errors } = extractor.push(tailStr);
        cancelled = await handleParsed(items, errors);
      }
    }
    if (!cancelled) {
      const { items, errors } = extractor.finish();
      cancelled = await handleParsed(items, errors);
    }
    if (!cancelled) {
      cancelled = await flushBatch(true);
    }
    await writer.close();
    if (!cancelled) {
      await store.uploadJobs.updateProgress(job.team, job._id, {
        status: 'completed',
        bytesProcessed: job.fileBytes,
        rowsRead,
        rowsWritten,
        rowsFailed,
        errorSample,
        minTimestampIso: minTs,
        maxTimestampIso: maxTs,
        completedAt: iso(new Date()),
      });
    }
  } catch (err) {
    await writer.close().catch(() => {});
    if (err instanceof Error && err.message === '__SIMULATED_RESTART__') {
      return;
    }
    await store.uploadJobs.updateProgress(job.team, job._id, {
      status: 'failed',
      errorMessage: err instanceof Error ? err.message : String(err),
      completedAt: iso(new Date()),
    });
  }
}

export async function resumeIncompleteUploadJobs(): Promise<string[]> {
  const store = getMetadataStore();
  const teams = await store.teams.listAll();
  const resumedIds: string[] = [];
  for (const team of teams) {
    const jobs = await store.uploadJobs.listByTeam(team._id, 100);
    for (const job of jobs) {
      if (job.status === 'pending' || job.status === 'running') {
        resumedIds.push(job._id);
        void startUploadJobExecution(job._id);
      }
    }
  }
  return resumedIds;
}
