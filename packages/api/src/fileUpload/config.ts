import os from 'node:os';
import path from 'node:path';

export const DEFAULT_UPLOAD_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
export const ABSOLUTE_MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB
export const DEFAULT_ABANDONED_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export const DEFAULT_CHUNK_MAX_BYTES = 8 * 1024 * 1024;
/** Below Couchbase's 20 MiB document limit and the 16 MiB request limit. */
export const ABSOLUTE_CHUNK_MAX_BYTES = 16 * 1024 * 1024;

export type UploadStagingKind = 'couchbase' | 'local';

export type UploadConfig = {
  maxBytes: number;
  /** Where chunks wait for the import job; `local` needs sticky routing. */
  staging: UploadStagingKind;
  /** Largest accepted chunk; the app splits files at or below this. */
  chunkMaxBytes: number;
  /** Used by `local` staging only. */
  tempDir: string;
  abandonedTtlMs: number;
  batchSize: number;
  writerConcurrency: number;
  kvTimeoutMs: number;
  /** Upper bound for a new collection and its index to become usable. */
  provisionTimeoutMs: number;
  provisionPollIntervalMs: number;
};

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  max?: number,
): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  const intVal = Math.trunc(parsed);
  return max !== undefined ? Math.min(intVal, max) : intVal;
}

export function getUploadConfig(
  env: Record<string, string | undefined> = process.env,
): UploadConfig {
  return {
    maxBytes: parsePositiveInt(
      env.CBT_UPLOAD_MAX_BYTES,
      DEFAULT_UPLOAD_MAX_BYTES,
      ABSOLUTE_MAX_UPLOAD_BYTES,
    ),
    staging:
      env.CBT_UPLOAD_STAGING?.trim().toLowerCase() === 'local'
        ? 'local'
        : 'couchbase',
    chunkMaxBytes: parsePositiveInt(
      env.CBT_UPLOAD_CHUNK_MAX_BYTES,
      DEFAULT_CHUNK_MAX_BYTES,
      ABSOLUTE_CHUNK_MAX_BYTES,
    ),
    tempDir:
      env.CBT_UPLOAD_TEMP_DIR?.trim() || path.join(os.tmpdir(), 'cbt-uploads'),
    abandonedTtlMs: parsePositiveInt(
      env.CBT_UPLOAD_ABANDONED_TTL_MS,
      DEFAULT_ABANDONED_TTL_MS,
    ),
    batchSize: parsePositiveInt(env.CBT_UPLOAD_BATCH_SIZE, 500, 5000),
    writerConcurrency: parsePositiveInt(
      env.CBT_UPLOAD_WRITER_CONCURRENCY,
      64,
      256,
    ),
    kvTimeoutMs: parsePositiveInt(env.CBT_UPLOAD_KV_TIMEOUT_MS, 10_000, 60_000),
    provisionTimeoutMs: parsePositiveInt(
      env.CBT_UPLOAD_PROVISION_TIMEOUT_MS,
      60_000,
      300_000,
    ),
    provisionPollIntervalMs: parsePositiveInt(
      env.CBT_UPLOAD_PROVISION_POLL_MS,
      250,
      5000,
    ),
  };
}
