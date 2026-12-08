import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

import {
  assertNotBinaryContent,
  isGzipBuffer,
  MAX_SAMPLE_BYTES,
  SpoofedOrBinaryFileError,
  type UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  formatRfc4180Field,
  serializeCsvCellValue,
} from '@couchbase-traces/common-utils/dist/reporting';

import { getUploadConfig } from './config';
import { getUploadStaging } from './staging';
import {
  assertSafeId,
  type UploadSessionMeta,
  UploadStorageError,
} from './staging/types';

export {
  type UploadSessionMeta,
  UploadSessionMetaSchema,
  UploadStorageError,
} from './staging/types';

const ERRORS_CSV_HEADER = 'line,message,raw\n';

function notFound(): UploadStorageError {
  return new UploadStorageError(
    404,
    'SESSION_NOT_FOUND',
    'Upload session not found',
  );
}

export async function createUploadSession(input: {
  teamId: string;
  userId: string;
  fileName: string;
  totalBytes: number;
  nowMs?: number;
}): Promise<UploadSessionMeta> {
  const cfg = getUploadConfig();
  if (input.totalBytes <= 0) {
    throw new UploadStorageError(
      400,
      'EMPTY_FILE',
      'Uploaded file cannot be empty',
    );
  }
  if (input.totalBytes > cfg.maxBytes) {
    throw new UploadStorageError(
      413,
      'FILE_TOO_LARGE',
      `File size (${input.totalBytes} bytes) exceeds maximum allowed upload size (${cfg.maxBytes} bytes)`,
    );
  }
  const now = input.nowMs ?? Date.now();
  const meta: UploadSessionMeta = {
    sessionId: randomBytes(16).toString('hex'),
    teamId: input.teamId,
    userId: input.userId,
    fileName: input.fileName.trim() || 'upload.txt',
    totalBytes: input.totalBytes,
    bytesReceived: 0,
    gzipped: input.fileName.trim().toLowerCase().endsWith('.gz'),
    createdAtMs: now,
    updatedAtMs: now,
    chunkCount: 0,
  };
  await getUploadStaging(cfg).createSession(meta);
  return meta;
}

export async function getUploadSession(
  sessionId: string,
  teamId: string,
): Promise<UploadSessionMeta> {
  assertSafeId(sessionId, 'session');
  const meta = await getUploadStaging().getSession(sessionId);
  // Another team's session looks exactly like a missing one.
  if (!meta || meta.teamId !== teamId) throw notFound();
  return meta;
}

function sniffInitialChunk(chunk: Uint8Array): boolean {
  const gz = isGzipBuffer(chunk);
  if (!gz) {
    assertNotBinaryContent(chunk.subarray(0, Math.min(chunk.length, 8192)));
    return false;
  }
  const gunzip = zlib.createGunzip();
  const outChunks: Buffer[] = [];
  let total = 0;
  gunzip.on('data', (buf: Buffer) => {
    if (total < 8192) {
      outChunks.push(buf);
      total += buf.length;
    }
  });
  let gunzipErr: Error | undefined;
  gunzip.on('error', err => {
    gunzipErr = err;
  });
  gunzip.write(chunk.subarray(0, Math.min(chunk.length, 65536)));
  gunzip.end();
  // Synchronous probe fallback via gunzipSync with maxOutputLength for immediate validation
  try {
    const sample = zlib.gunzipSync(chunk, {
      finishFlush: zlib.constants.Z_SYNC_FLUSH,
      maxOutputLength: 65536,
    });
    assertNotBinaryContent(sample);
  } catch (err) {
    if (err instanceof SpoofedOrBinaryFileError) throw err;
    if (outChunks.length > 0) {
      assertNotBinaryContent(Buffer.concat(outChunks));
    } else if (gunzipErr) {
      throw new SpoofedOrBinaryFileError(
        `Invalid gzip archive: ${gunzipErr.message}`,
      );
    }
  }
  return true;
}

export async function appendUploadChunk(input: {
  sessionId: string;
  teamId: string;
  offset: number;
  data: Uint8Array;
  nowMs?: number;
}): Promise<UploadSessionMeta> {
  const cfg = getUploadConfig();
  if (input.data.byteLength > cfg.chunkMaxBytes) {
    throw new UploadStorageError(
      413,
      'CHUNK_TOO_LARGE',
      `Chunk (${input.data.byteLength} bytes) exceeds the maximum chunk size (${cfg.chunkMaxBytes} bytes)`,
    );
  }
  const meta = await getUploadSession(input.sessionId, input.teamId);
  if (input.offset !== meta.bytesReceived) {
    throw new UploadStorageError(
      409,
      'OFFSET_MISMATCH',
      `Expected chunk offset ${meta.bytesReceived}, got ${input.offset}`,
    );
  }
  const nextBytes = meta.bytesReceived + input.data.byteLength;
  if (nextBytes > cfg.maxBytes || nextBytes > meta.totalBytes) {
    throw new UploadStorageError(
      413,
      'FILE_TOO_LARGE',
      `Uploaded bytes (${nextBytes}) exceed declared or maximum size`,
    );
  }

  let gzipped = meta.gzipped;
  if (meta.bytesReceived === 0 && input.data.byteLength > 0) {
    try {
      gzipped = sniffInitialChunk(input.data);
    } catch (err) {
      if (err instanceof SpoofedOrBinaryFileError) {
        throw new UploadStorageError(415, err.code, err.message);
      }
      throw err;
    }
  }

  return getUploadStaging(cfg).appendChunk(meta, input.data, {
    gzipped,
    nowMs: input.nowMs ?? Date.now(),
  });
}

/**
 * The upload as text bytes in order, gunzipped when the session is gzipped.
 * `onRawBytes` sees the stored (compressed) size as it is read, which is the
 * unit job progress is reported in.
 */
export async function openUploadText(
  sessionId: string,
  gzipped: boolean,
  onRawBytes?: (n: number) => void,
): Promise<AsyncIterable<Buffer>> {
  const raw = await getUploadStaging().openPayload(sessionId);
  async function* counted(): AsyncGenerator<Buffer> {
    for await (const piece of raw) {
      const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
      onRawBytes?.(buf.length);
      yield buf;
    }
  }
  if (!gzipped) return counted();
  const gunzip = zlib.createGunzip();
  // pipeline forwards a failure of the source (a missing chunk) to the
  // consumer of `gunzip`; a bare pipe() would leave it unhandled.
  void pipeline(Readable.from(counted(), { objectMode: false }), gunzip).catch(
    () => undefined,
  );
  return gunzip;
}

export async function readUploadSample(
  sessionId: string,
  teamId: string,
): Promise<{ sampleBytes: Uint8Array; meta: UploadSessionMeta }> {
  const meta = await getUploadSession(sessionId, teamId);
  if (meta.bytesReceived === 0) {
    throw new UploadStorageError(400, 'EMPTY_UPLOAD', 'No bytes uploaded yet');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    const text = await openUploadText(sessionId, meta.gzipped);
    for await (const piece of text) {
      const needed = MAX_SAMPLE_BYTES - total;
      if (piece.length >= needed) {
        chunks.push(piece.subarray(0, needed));
        total += needed;
        break;
      }
      chunks.push(piece);
      total += piece.length;
    }
  } catch (err) {
    if (err instanceof UploadStorageError) throw err;
    if (total === 0) {
      throw new UploadStorageError(
        415,
        'DECOMPRESS_FAILED',
        `Failed to read or decompress uploaded file: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return { sampleBytes: Buffer.concat(chunks), meta };
}

function escapeCsvCell(value: string): string {
  return formatRfc4180Field(serializeCsvCellValue(value, true));
}

function csvRows(errors: readonly UploadRowError[]): string {
  return errors
    .map(
      err =>
        `${err.line},${escapeCsvCell(err.message)},${escapeCsvCell(err.raw ?? '')}\n`,
    )
    .join('');
}

export function formatErrorsCsv(errors: readonly UploadRowError[]): string {
  return `${ERRORS_CSV_HEADER}${csvRows(errors)}`;
}

export async function appendJobErrorsCsv(
  jobId: string,
  errors: readonly UploadRowError[],
): Promise<void> {
  if (errors.length === 0) return;
  await getUploadStaging().appendJobErrors(
    jobId,
    ERRORS_CSV_HEADER,
    csvRows(errors),
  );
}

export async function readJobErrorsCsv(
  jobId: string,
  fallbackErrors: readonly UploadRowError[],
): Promise<string> {
  return (
    (await getUploadStaging().readJobErrors(jobId)) ??
    formatErrorsCsv(fallbackErrors)
  );
}

export async function sweepAbandonedUploads(opts?: {
  nowMs?: number;
  activeSessionIds?: ReadonlySet<string>;
}): Promise<{ removedSessions: number; removedJobs: number }> {
  const cfg = getUploadConfig();
  return getUploadStaging(cfg).sweepAbandoned({
    nowMs: opts?.nowMs ?? Date.now(),
    abandonedTtlMs: cfg.abandonedTtlMs,
    activeSessionIds: opts?.activeSessionIds,
  });
}
