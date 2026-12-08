/* eslint-disable security/detect-non-literal-fs-filename -- every path is the configured temp dir plus an id that assertSafeId has checked */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import {
  assertSafeId,
  isSafeId,
  type SweepResult,
  type UploadSessionMeta,
  UploadSessionMetaSchema,
  type UploadStaging,
  UploadStorageError,
} from './types';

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

/** Staging on this replica's disk: one replica, or sticky routing. */
export class LocalUploadStaging implements UploadStaging {
  constructor(private readonly tempDir: string) {}

  private sessionDir(sessionId: string): string {
    return resolveInsideRoot(
      this.tempDir,
      'sessions',
      assertSafeId(sessionId, 'session'),
    );
  }

  private jobDir(jobId: string): string {
    return resolveInsideRoot(this.tempDir, 'jobs', assertSafeId(jobId, 'job'));
  }

  payloadPath(sessionId: string): string {
    return path.join(this.sessionDir(sessionId), 'payload.bin');
  }

  private async writeMeta(dir: string, meta: UploadSessionMeta): Promise<void> {
    const tmpFile = path.join(dir, 'meta.json.tmp');
    await fsp.writeFile(tmpFile, JSON.stringify(meta), 'utf8');
    await fsp.rename(tmpFile, path.join(dir, 'meta.json'));
  }

  async createSession(meta: UploadSessionMeta): Promise<void> {
    const dir = this.sessionDir(meta.sessionId);
    await fsp.mkdir(dir, { recursive: true });
    await this.writeMeta(dir, meta);
    await fsp.writeFile(path.join(dir, 'payload.bin'), new Uint8Array(0));
  }

  async getSession(sessionId: string): Promise<UploadSessionMeta | null> {
    try {
      const raw = await fsp.readFile(
        path.join(this.sessionDir(sessionId), 'meta.json'),
        'utf8',
      );
      return UploadSessionMetaSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async appendChunk(
    prev: UploadSessionMeta,
    data: Uint8Array,
    update: { gzipped: boolean; nowMs: number },
  ): Promise<UploadSessionMeta> {
    const dir = this.sessionDir(prev.sessionId);
    await fsp.appendFile(path.join(dir, 'payload.bin'), data);
    const updated: UploadSessionMeta = {
      ...prev,
      bytesReceived: prev.bytesReceived + data.byteLength,
      gzipped: update.gzipped,
      updatedAtMs: update.nowMs,
    };
    await this.writeMeta(dir, updated);
    return updated;
  }

  async openPayload(sessionId: string): Promise<AsyncIterable<Uint8Array>> {
    const file = this.payloadPath(sessionId);
    try {
      await fsp.access(file);
    } catch {
      throw new UploadStorageError(
        404,
        'SESSION_NOT_FOUND',
        'Upload payload is missing or expired',
      );
    }
    // Opened on first read, so a caller that never reads leaks no descriptor.
    return (async function* () {
      yield* fs.createReadStream(file, { highWaterMark: 256 * 1024 });
    })();
  }

  async remove(sessionId: string): Promise<void> {
    await fsp.rm(this.sessionDir(sessionId), { recursive: true, force: true });
  }

  async appendJobErrors(
    jobId: string,
    header: string,
    body: string,
  ): Promise<void> {
    const dir = this.jobDir(jobId);
    await fsp.mkdir(dir, { recursive: true });
    const csvPath = path.join(dir, 'errors.csv');
    const exists = await fsp.access(csvPath).then(
      () => true,
      () => false,
    );
    await fsp.appendFile(csvPath, exists ? body : `${header}${body}`, 'utf8');
  }

  async readJobErrors(jobId: string): Promise<string | null> {
    try {
      return await fsp.readFile(
        path.join(this.jobDir(jobId), 'errors.csv'),
        'utf8',
      );
    } catch {
      return null;
    }
  }

  async sweepAbandoned(o: {
    nowMs: number;
    abandonedTtlMs: number;
    activeSessionIds?: ReadonlySet<string>;
  }): Promise<SweepResult> {
    let removedSessions = 0;
    let removedJobs = 0;

    const sessionsRoot = resolveInsideRoot(this.tempDir, 'sessions');
    try {
      const entries = await fsp.readdir(sessionsRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !isSafeId(entry.name)) continue;
        if (o.activeSessionIds?.has(entry.name)) continue;
        const dir = path.join(sessionsRoot, entry.name);
        const meta = await this.getSession(entry.name);
        const updatedAt = meta
          ? meta.updatedAtMs
          : (await fsp.stat(dir)).mtimeMs;
        if (o.nowMs - updatedAt >= o.abandonedTtlMs) {
          await fsp.rm(dir, { recursive: true, force: true });
          removedSessions++;
        }
      }
    } catch {
      // temp dir may not exist yet
    }

    const jobsRoot = resolveInsideRoot(this.tempDir, 'jobs');
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    try {
      const entries = await fsp.readdir(jobsRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !isSafeId(entry.name)) continue;
        const dir = path.join(jobsRoot, entry.name);
        const st = await fsp.stat(dir);
        if (o.nowMs - st.mtimeMs >= sevenDaysMs) {
          await fsp.rm(dir, { recursive: true, force: true });
          removedJobs++;
        }
      }
    } catch {
      // ignore
    }

    return { removedSessions, removedJobs };
  }
}
