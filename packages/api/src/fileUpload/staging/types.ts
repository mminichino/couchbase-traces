import { z } from 'zod';

const SAFE_ID_RE = /^[a-z0-9_-]{8,64}$/;

export class UploadStorageError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UploadStorageError';
  }
}

export const UploadSessionMetaSchema = z.object({
  sessionId: z.string(),
  teamId: z.string(),
  userId: z.string(),
  fileName: z.string(),
  totalBytes: z.number().int().nonnegative(),
  bytesReceived: z.number().int().nonnegative(),
  gzipped: z.boolean().default(false),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
  /** Chunks committed so far (Couchbase staging only; local stays 0). */
  chunkCount: z.number().int().nonnegative().default(0),
  /** An append in flight; expires so a crashed replica cannot wedge a session. */
  pending: z
    .object({ n: z.number().int().nonnegative(), at: z.number().int() })
    .optional(),
});
export type UploadSessionMeta = z.infer<typeof UploadSessionMetaSchema>;

export function assertSafeId(id: string, kind: string): string {
  if (!SAFE_ID_RE.test(id)) {
    throw new UploadStorageError(400, 'INVALID_ID', `Invalid ${kind} id`);
  }
  return id;
}

export function isSafeId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

export type SweepResult = { removedSessions: number; removedJobs: number };

/**
 * Where an upload's bytes wait between the chunk requests and the import job.
 * Validation (sizes, offsets, sniffing, gzip) lives in tempStorage.ts; an
 * implementation only stores and reads bytes. Couchbase staging is shared by
 * every replica, local staging serves a single replica or sticky routing.
 */
export interface UploadStaging {
  createSession(meta: UploadSessionMeta): Promise<void>;
  /** Null when the session does not exist (or expired). */
  getSession(sessionId: string): Promise<UploadSessionMeta | null>;
  /**
   * Stores `data` after the bytes already received, which must still be
   * `prev.bytesReceived` when the write lands (409 OFFSET_MISMATCH otherwise),
   * and returns the stored meta.
   */
  appendChunk(
    prev: UploadSessionMeta,
    data: Uint8Array,
    update: { gzipped: boolean; nowMs: number },
  ): Promise<UploadSessionMeta>;
  /** The raw (possibly gzipped) bytes in order; 404 when the session is gone. */
  openPayload(sessionId: string): Promise<AsyncIterable<Uint8Array>>;
  remove(sessionId: string): Promise<void>;
  /** `header` is written once, before the first body. */
  appendJobErrors(jobId: string, header: string, body: string): Promise<void>;
  readJobErrors(jobId: string): Promise<string | null>;
  sweepAbandoned(o: {
    nowMs: number;
    abandonedTtlMs: number;
    activeSessionIds?: ReadonlySet<string>;
  }): Promise<SweepResult>;
}
