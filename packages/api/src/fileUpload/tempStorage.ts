import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  assertNotBinaryContent,
  isGzipBuffer,
  MAX_SAMPLE_BYTES,
  SpoofedOrBinaryFileError,
  type UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import { z } from 'zod';

import { getUploadConfig } from './config';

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
});
export type UploadSessionMeta = z.infer<typeof UploadSessionMetaSchema>;

function assertSafeId(id: string, kind: string): string {
  if (!SAFE_ID_RE.test(id)) {
    throw new UploadStorageError(400, 'INVALID_ID', `Invalid ${kind} id`);
  }
  return id;
}

function resolveInsideRoot(rootDir: string, ...segments: string[]): string {
  const resolvedRoot = path.resolve(rootDir);
  const target = path.resolve(resolvedRoot, ...segments);
  if (
    target !== resolvedRoot &&
    !target.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new UploadStorageError(
      400,
      'INVALID_PATH',
      'Path escapes upload root',
    );
  }
  return target;
}

function sessionDir(tempDir: string, sessionId: string): string {
  return resolveInsideRoot(
    tempDir,
    'sessions',
    assertSafeId(sessionId, 'session'),
  );
}

function jobDir(tempDir: string, jobId: string): string {
  return resolveInsideRoot(tempDir, 'jobs', assertSafeId(jobId, 'job'));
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
  const sessionId = randomBytes(16).toString('hex');
  const dir = sessionDir(cfg.tempDir, sessionId);
  await fsp.mkdir(dir, { recursive: true });

  const now = input.nowMs ?? Date.now();
  const meta: UploadSessionMeta = {
    sessionId,
    teamId: input.teamId,
    userId: input.userId,
    fileName: input.fileName.trim() || 'upload.txt',
    totalBytes: input.totalBytes,
    bytesReceived: 0,
    gzipped: input.fileName.trim().toLowerCase().endsWith('.gz'),
    createdAtMs: now,
    updatedAtMs: now,
  };
  await writeSessionMeta(dir, meta);
  await fsp.writeFile(path.join(dir, 'payload.bin'), new Uint8Array(0));
  return meta;
}

async function writeSessionMeta(
  dir: string,
  meta: UploadSessionMeta,
): Promise<void> {
  const tmpFile = path.join(dir, 'meta.json.tmp');
  const dstFile = path.join(dir, 'meta.json');
  await fsp.writeFile(tmpFile, JSON.stringify(meta), 'utf8');
  await fsp.rename(tmpFile, dstFile);
}

export async function getUploadSession(
  sessionId: string,
  teamId: string,
): Promise<UploadSessionMeta> {
  const cfg = getUploadConfig();
  const dir = sessionDir(cfg.tempDir, sessionId);
  try {
    const raw = await fsp.readFile(path.join(dir, 'meta.json'), 'utf8');
    const parsed = UploadSessionMetaSchema.parse(JSON.parse(raw));
    if (parsed.teamId !== teamId) {
      throw new UploadStorageError(
        404,
        'SESSION_NOT_FOUND',
        'Upload session not found',
      );
    }
    return parsed;
  } catch (err) {
    if (err instanceof UploadStorageError) throw err;
    throw new UploadStorageError(
      404,
      'SESSION_NOT_FOUND',
      'Upload session not found',
    );
  }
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

  const dir = sessionDir(cfg.tempDir, input.sessionId);
  await fsp.appendFile(path.join(dir, 'payload.bin'), input.data);

  const updated: UploadSessionMeta = {
    ...meta,
    bytesReceived: nextBytes,
    gzipped,
    updatedAtMs: input.nowMs ?? Date.now(),
  };
  await writeSessionMeta(dir, updated);
  return updated;
}

export async function readUploadSample(
  sessionId: string,
  teamId: string,
): Promise<{ sampleBytes: Uint8Array; meta: UploadSessionMeta }> {
  const cfg = getUploadConfig();
  const meta = await getUploadSession(sessionId, teamId);
  if (meta.bytesReceived === 0) {
    throw new UploadStorageError(400, 'EMPTY_UPLOAD', 'No bytes uploaded yet');
  }
  const payloadPath = path.join(
    sessionDir(cfg.tempDir, sessionId),
    'payload.bin',
  );
  const chunks: Buffer[] = [];
  let total = 0;

  const rawStream = fs.createReadStream(payloadPath);
  const sourceStream = meta.gzipped
    ? rawStream.pipe(zlib.createGunzip())
    : rawStream;

  try {
    for await (const piece of sourceStream) {
      const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
      const needed = MAX_SAMPLE_BYTES - total;
      if (buf.length >= needed) {
        chunks.push(buf.subarray(0, needed));
        total += needed;
        rawStream.destroy();
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } catch (err) {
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

export function getSessionPayloadPath(sessionId: string): string {
  const cfg = getUploadConfig();
  return path.join(sessionDir(cfg.tempDir, sessionId), 'payload.bin');
}

function escapeCsvCell(value: string): string {
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatErrorsCsv(errors: readonly UploadRowError[]): string {
  const lines = ['line,message,raw'];
  for (const err of errors) {
    lines.push(
      `${err.line},${escapeCsvCell(err.message)},${escapeCsvCell(err.raw ?? '')}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export async function appendJobErrorsCsv(
  jobId: string,
  errors: readonly UploadRowError[],
): Promise<void> {
  if (errors.length === 0) return;
  const cfg = getUploadConfig();
  const dir = jobDir(cfg.tempDir, jobId);
  await fsp.mkdir(dir, { recursive: true });
  const csvPath = path.join(dir, 'errors.csv');
  let exists = false;
  try {
    await fsp.access(csvPath);
    exists = true;
  } catch {
    exists = false;
  }
  const body = errors
    .map(
      err =>
        `${err.line},${escapeCsvCell(err.message)},${escapeCsvCell(err.raw ?? '')}\n`,
    )
    .join('');
  const payload = exists ? body : `line,message,raw\n${body}`;
  await fsp.appendFile(csvPath, payload, 'utf8');
}

export async function readJobErrorsCsv(
  jobId: string,
  fallbackErrors: readonly UploadRowError[],
): Promise<string> {
  const cfg = getUploadConfig();
  const csvPath = path.join(jobDir(cfg.tempDir, jobId), 'errors.csv');
  try {
    return await fsp.readFile(csvPath, 'utf8');
  } catch {
    return formatErrorsCsv(fallbackErrors);
  }
}

export async function sweepAbandonedUploads(opts?: {
  nowMs?: number;
  activeSessionIds?: ReadonlySet<string>;
}): Promise<{ removedSessions: number; removedJobs: number }> {
  const cfg = getUploadConfig();
  const now = opts?.nowMs ?? Date.now();
  let removedSessions = 0;
  let removedJobs = 0;

  const sessionsRoot = resolveInsideRoot(cfg.tempDir, 'sessions');
  try {
    const entries = await fsp.readdir(sessionsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      if (opts?.activeSessionIds?.has(entry.name)) continue;
      const dir = path.join(sessionsRoot, entry.name);
      let updatedAt = 0;
      try {
        const raw = await fsp.readFile(path.join(dir, 'meta.json'), 'utf8');
        const meta = UploadSessionMetaSchema.parse(JSON.parse(raw));
        updatedAt = meta.updatedAtMs;
      } catch {
        const st = await fsp.stat(dir);
        updatedAt = st.mtimeMs;
      }
      if (now - updatedAt >= cfg.abandonedTtlMs) {
        await fsp.rm(dir, { recursive: true, force: true });
        removedSessions++;
      }
    }
  } catch {
    // temp dir may not exist yet
  }

  const jobsRoot = resolveInsideRoot(cfg.tempDir, 'jobs');
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  try {
    const entries = await fsp.readdir(jobsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue;
      const dir = path.join(jobsRoot, entry.name);
      const st = await fsp.stat(dir);
      if (now - st.mtimeMs >= sevenDaysMs) {
        await fsp.rm(dir, { recursive: true, force: true });
        removedJobs++;
      }
    }
  } catch {
    // ignore
  }

  return { removedSessions, removedJobs };
}
