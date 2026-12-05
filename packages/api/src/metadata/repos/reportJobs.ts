import type {
  ReportJobSummary,
  ReportOptions,
  ReportProgress,
  ReportSourceObject,
  ReportStatus,
  ReportType,
} from '@couchbase-traces/common-utils/dist/reporting/types';

import { CasConflictError } from '@/metadata/errors';
import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso } from '@/metadata/schemas/common';
import {
  type ReportJobDoc,
  ReportJobDocSchema,
  type ReportJobDocument,
} from '@/metadata/schemas/reportJob';

const DEFAULT_RETENTION_DAYS = 7;

export function reportChunkKey(jobId: string, seq: number): string {
  return `${jobId}::${seq}`;
}

function toReportJob(id: Id, d: ReportJobDoc): ReportJobDocument {
  return { ...d, _id: id, id };
}

export function toReportJobSummary(
  job: ReportJobDocument,
  downloadPathPrefix = '/api/reports',
): ReportJobSummary {
  return {
    id: job.id,
    team: job.team,
    ownerId: job.ownerId,
    ownerEmail: job.ownerEmail,
    ownerName: job.ownerName,
    type: job.type,
    sourceObject: job.sourceObject,
    options: job.options,
    status: job.status,
    progress: job.progress,
    fileName: job.fileName,
    contentType: job.contentType,
    sizeBytes: job.sizeBytes,
    rowCount: job.rowCount,
    truncated: job.truncated,
    chunkCount: job.chunkCount,
    error: job.error,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    expiresAt: job.expiresAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(job.status === 'completed'
      ? { downloadUrl: `${downloadPathPrefix}/${job.id}/download` }
      : {}),
  };
}

export type CreateReportJobInput = {
  team: Id;
  ownerId: string;
  ownerEmail?: string;
  ownerName?: string;
  type: ReportType;
  sourceObject: ReportSourceObject;
  options?: Partial<ReportOptions>;
  fileName: string;
  contentType: string;
  retentionDays?: number;
  maxAttempts?: number;
};

export type UpdateReportJobPatch = {
  status?: ReportStatus;
  progress?: ReportProgress;
  sizeBytes?: number;
  rowCount?: number;
  truncated?: boolean;
  chunkCount?: number;
  error?: string | null;
  workerId?: string | null;
  attempts?: number;
  startedAt?: string | null;
  completedAt?: string | null;
  expiresAt?: string;
};

export class ReportJobRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private expiryFromDays(retentionDays = DEFAULT_RETENTION_DAYS): Date {
    const ms = Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
    return new Date(this.now().getTime() + ms);
  }

  async create(input: CreateReportJobInput): Promise<ReportJobDocument> {
    const d = this.now();
    const id = newId(d);
    const at = iso(d);
    const expiry = this.expiryFromDays(input.retentionDays);
    const doc = ReportJobDocSchema.parse({
      team: input.team,
      ownerId: input.ownerId,
      ownerEmail: input.ownerEmail,
      ownerName: input.ownerName,
      type: input.type,
      sourceObject: input.sourceObject,
      options: {
        includeBom: input.options?.includeBom ?? false,
        ...(input.options?.maxRows !== undefined
          ? { maxRows: input.options.maxRows }
          : {}),
      },
      status: 'queued',
      progress: {
        rowsExported: 0,
        bytesWritten: 0,
      },
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: 0,
      rowCount: 0,
      truncated: false,
      chunkCount: 0,
      error: null,
      workerId: null,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      startedAt: null,
      completedAt: null,
      expiresAt: iso(expiry),
      createdAt: at,
      updatedAt: at,
    });
    await this.deps.kv.insert('report_jobs', id, doc, { expiry });
    return toReportJob(id, doc);
  }

  async get(team: Id, rawId: string): Promise<ReportJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const doc = await getDoc(
      this.deps.kv,
      ReportJobDocSchema,
      'report_jobs',
      id,
    );
    return doc?.team === team ? toReportJob(id, doc) : null;
  }

  async getAnyTeam(rawId: string): Promise<ReportJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const doc = await getDoc(
      this.deps.kv,
      ReportJobDocSchema,
      'report_jobs',
      id,
    );
    return doc ? toReportJob(id, doc) : null;
  }

  async update(
    team: Id,
    rawId: string,
    patch: UpdateReportJobPatch,
  ): Promise<ReportJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const result = await mutateDoc(
      this.deps.kv,
      ReportJobDocSchema,
      'report_jobs',
      id,
      cur => {
        if (cur.team !== team) return null;
        return ReportJobDocSchema.parse({
          ...cur,
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.progress !== undefined ? { progress: patch.progress } : {}),
          ...(patch.sizeBytes !== undefined
            ? { sizeBytes: patch.sizeBytes }
            : {}),
          ...(patch.rowCount !== undefined ? { rowCount: patch.rowCount } : {}),
          ...(patch.truncated !== undefined
            ? { truncated: patch.truncated }
            : {}),
          ...(patch.chunkCount !== undefined
            ? { chunkCount: patch.chunkCount }
            : {}),
          ...(patch.error !== undefined ? { error: patch.error } : {}),
          ...(patch.workerId !== undefined ? { workerId: patch.workerId } : {}),
          ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
          ...(patch.startedAt !== undefined
            ? { startedAt: patch.startedAt }
            : {}),
          ...(patch.completedAt !== undefined
            ? { completedAt: patch.completedAt }
            : {}),
          ...(patch.expiresAt !== undefined
            ? { expiresAt: patch.expiresAt }
            : {}),
          updatedAt: iso(this.now()),
        });
      },
      { preserveExpiry: true },
    );
    return result ? toReportJob(id, result.after) : null;
  }

  async listByTeam(
    team: Id,
    opts: { ownerId?: string; limit?: number } = {},
  ): Promise<ReportJobDocument[]> {
    const rows = await this.deps.find.find<unknown>('report_jobs', {
      where: {
        team,
        ...(opts.ownerId ? { ownerId: opts.ownerId } : {}),
      },
      orderBy: [{ field: 'createdAt', dir: 'desc' }],
      limit: Math.min(opts.limit ?? 100, 200),
    });
    return parseRows(ReportJobDocSchema, 'report_jobs', rows, toReportJob).sort(
      (a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
    );
  }

  async listQueued(
    allowedTypes?: readonly ReportType[],
    limit = 25,
  ): Promise<ReportJobDocument[]> {
    const rows = await this.deps.find.find<unknown>('report_jobs', {
      where: { status: 'queued' },
      orderBy: [{ field: 'createdAt', dir: 'asc' }],
      limit: Math.min(limit, 200),
    });
    const parsed = parseRows(
      ReportJobDocSchema,
      'report_jobs',
      rows,
      toReportJob,
    ).sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
    );
    if (!allowedTypes) return parsed;
    const typeSet = new Set(allowedTypes);
    return parsed.filter(j => typeSet.has(j.type));
  }

  async listRunning(
    allowedTypes?: readonly ReportType[],
    limit = 50,
  ): Promise<ReportJobDocument[]> {
    const rows = await this.deps.find.find<unknown>('report_jobs', {
      where: { status: 'running' },
      orderBy: [{ field: 'createdAt', dir: 'asc' }],
      limit: Math.min(limit, 200),
    });
    const parsed = parseRows(
      ReportJobDocSchema,
      'report_jobs',
      rows,
      toReportJob,
    );
    if (!allowedTypes) return parsed;
    const typeSet = new Set(allowedTypes);
    return parsed.filter(j => typeSet.has(j.type));
  }

  /**
   * Atomically claims a `queued` job for `workerId` via CAS replace.
   * Returns `null` if another worker claimed it first or it is no longer queued.
   */
  async tryClaimJob(
    rawId: string,
    workerId: string,
  ): Promise<ReportJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const versioned = await this.deps.kv.get<unknown>('report_jobs', id);
    if (!versioned) return null;
    const cur = ReportJobDocSchema.parse(versioned.value);
    if (cur.status !== 'queued') return null;
    const at = iso(this.now());
    const next = ReportJobDocSchema.parse({
      ...cur,
      status: 'running',
      workerId,
      attempts: cur.attempts + 1,
      startedAt: at,
      error: null,
      updatedAt: at,
    });
    try {
      await this.deps.kv.replace('report_jobs', id, next, {
        cas: versioned.cas,
        preserveExpiry: true,
      });
      return toReportJob(id, next);
    } catch (err) {
      if (err instanceof CasConflictError) return null;
      throw err;
    }
  }

  /**
   * Requeues or fails orphaned `running` jobs (e.g. after API restart or worker crash).
   */
  async recoverOrphanedRunningJobs(opts: {
    allowedTypes: readonly ReportType[];
    staleThresholdMs: number;
    activeWorkerId?: string;
  }): Promise<number> {
    const running = await this.listRunning(opts.allowedTypes, 100);
    const cutoffMs = this.now().getTime() - opts.staleThresholdMs;
    let recovered = 0;
    for (const job of running) {
      const updatedMs = Date.parse(job.updatedAt);
      const isDifferentWorker =
        opts.activeWorkerId != null &&
        job.workerId != null &&
        job.workerId !== opts.activeWorkerId;
      const isStale = Number.isNaN(updatedMs) || updatedMs <= cutoffMs;
      if (!isStale && !isDifferentWorker) continue;

      await this.deleteChunks(job.id, job.chunkCount);
      const canRetry = job.attempts < job.maxAttempts;
      await this.update(job.team, job.id, {
        status: canRetry ? 'queued' : 'failed',
        workerId: null,
        chunkCount: 0,
        sizeBytes: 0,
        rowCount: 0,
        progress: { rowsExported: 0, bytesWritten: 0 },
        error: canRetry
          ? null
          : 'Report job interrupted repeatedly and exceeded retry limit.',
        completedAt: canRetry ? null : iso(this.now()),
      });
      recovered += 1;
    }
    return recovered;
  }

  async writeChunk(
    jobId: string,
    seq: number,
    data: Buffer,
    expiresAtIso: string,
  ): Promise<void> {
    const expiry = new Date(expiresAtIso);
    await this.deps.kv.upsertBinary(
      'report_chunks',
      reportChunkKey(jobId, seq),
      data,
      { expiry },
    );
  }

  async readChunk(jobId: string, seq: number): Promise<Buffer | null> {
    return this.deps.kv.getBinary('report_chunks', reportChunkKey(jobId, seq));
  }

  async deleteChunks(jobId: string, chunkCount: number): Promise<number> {
    let removed = 0;
    const upper = Math.max(chunkCount, 1);
    for (let i = 0; i < upper; i++) {
      if (
        await this.deps.kv.remove('report_chunks', reportChunkKey(jobId, i))
      ) {
        removed += 1;
      }
    }
    return removed;
  }

  async deleteJobAndChunks(team: Id, rawId: string): Promise<boolean> {
    const existing = await this.get(team, rawId);
    if (!existing) return false;
    await this.deleteChunks(existing.id, existing.chunkCount);
    return this.deps.kv.remove('report_jobs', existing.id);
  }
}
