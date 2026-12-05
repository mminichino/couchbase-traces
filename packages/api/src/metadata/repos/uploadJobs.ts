import type {
  UploadJobStatus,
  UploadMapping,
  UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';

import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso } from '@/metadata/schemas/common';
import {
  type UploadJobDoc,
  UploadJobDocSchema,
  type UploadJobDocument,
} from '@/metadata/schemas/uploadJob';

const UPLOAD_JOB_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function toUploadJob(id: Id, d: UploadJobDoc): UploadJobDocument {
  return { ...d, _id: id, id };
}

export type CreateUploadJobInput = {
  team: Id;
  createdBy: string;
  sessionId: string;
  fileName: string;
  fileBytes: number;
  gzipped: boolean;
  targetSourceId: string;
  targetSourceName: string;
  targetSourceAlias: string;
  createdNewSource: boolean;
  ttlSeconds?: number;
  mapping: UploadMapping;
};

export type UpdateUploadJobPatch = {
  status?: UploadJobStatus;
  bytesProcessed?: number;
  rowsRead?: number;
  rowsWritten?: number;
  rowsFailed?: number;
  errorSample?: UploadRowError[];
  minTimestampIso?: string;
  maxTimestampIso?: string;
  errorMessage?: string;
  startedAt?: string;
  completedAt?: string;
};

export class UploadJobRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private expiryDate(): Date {
    return new Date(this.now().getTime() + UPLOAD_JOB_TTL_MS);
  }

  async create(input: CreateUploadJobInput): Promise<UploadJobDocument> {
    const d = this.now();
    const id = newId(d);
    const at = iso(d);
    const doc = UploadJobDocSchema.parse({
      team: input.team,
      createdBy: input.createdBy,
      sessionId: input.sessionId,
      fileName: input.fileName,
      fileBytes: input.fileBytes,
      gzipped: input.gzipped,
      targetSourceId: input.targetSourceId,
      targetSourceName: input.targetSourceName,
      targetSourceAlias: input.targetSourceAlias,
      createdNewSource: input.createdNewSource,
      ttlSeconds: input.ttlSeconds,
      mapping: input.mapping,
      status: 'pending',
      cancelRequested: false,
      bytesProcessed: 0,
      rowsRead: 0,
      rowsWritten: 0,
      rowsFailed: 0,
      errorSample: [],
      createdAt: at,
      updatedAt: at,
    });
    await this.deps.kv.insert('upload_jobs', id, doc, {
      expiry: this.expiryDate(),
    });
    return toUploadJob(id, doc);
  }

  async get(team: Id, rawId: string): Promise<UploadJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const doc = await getDoc(
      this.deps.kv,
      UploadJobDocSchema,
      'upload_jobs',
      id,
    );
    return doc?.team === team ? toUploadJob(id, doc) : null;
  }

  async getAnyTeam(rawId: string): Promise<UploadJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const doc = await getDoc(
      this.deps.kv,
      UploadJobDocSchema,
      'upload_jobs',
      id,
    );
    return doc ? toUploadJob(id, doc) : null;
  }

  async updateProgress(
    team: Id,
    rawId: string,
    patch: UpdateUploadJobPatch,
  ): Promise<UploadJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const result = await mutateDoc(
      this.deps.kv,
      UploadJobDocSchema,
      'upload_jobs',
      id,
      cur => {
        if (cur.team !== team) return null;
        return UploadJobDocSchema.parse({
          ...cur,
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.bytesProcessed !== undefined
            ? { bytesProcessed: patch.bytesProcessed }
            : {}),
          ...(patch.rowsRead !== undefined ? { rowsRead: patch.rowsRead } : {}),
          ...(patch.rowsWritten !== undefined
            ? { rowsWritten: patch.rowsWritten }
            : {}),
          ...(patch.rowsFailed !== undefined
            ? { rowsFailed: patch.rowsFailed }
            : {}),
          ...(patch.errorSample !== undefined
            ? { errorSample: patch.errorSample.slice(0, 500) }
            : {}),
          ...(patch.minTimestampIso !== undefined
            ? { minTimestampIso: patch.minTimestampIso }
            : {}),
          ...(patch.maxTimestampIso !== undefined
            ? { maxTimestampIso: patch.maxTimestampIso }
            : {}),
          ...(patch.errorMessage !== undefined
            ? { errorMessage: patch.errorMessage }
            : {}),
          ...(patch.startedAt !== undefined
            ? { startedAt: patch.startedAt }
            : {}),
          ...(patch.completedAt !== undefined
            ? { completedAt: patch.completedAt }
            : {}),
          updatedAt: iso(this.now()),
        });
      },
      { preserveExpiry: true },
    );
    return result ? toUploadJob(id, result.after) : null;
  }

  async requestCancel(
    team: Id,
    rawId: string,
  ): Promise<UploadJobDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const result = await mutateDoc(
      this.deps.kv,
      UploadJobDocSchema,
      'upload_jobs',
      id,
      cur => {
        if (cur.team !== team) return null;
        if (
          cur.status === 'completed' ||
          cur.status === 'cancelled' ||
          cur.status === 'failed'
        ) {
          return cur;
        }
        return UploadJobDocSchema.parse({
          ...cur,
          cancelRequested: true,
          ...(cur.status === 'pending'
            ? { status: 'cancelled', completedAt: iso(this.now()) }
            : {}),
          updatedAt: iso(this.now()),
        });
      },
      { preserveExpiry: true },
    );
    return result ? toUploadJob(id, result.after) : null;
  }

  async listByTeam(team: Id, limit = 50): Promise<UploadJobDocument[]> {
    const rows = await this.deps.find.find<unknown>('upload_jobs', {
      where: { team },
      orderBy: [{ field: 'createdAt', dir: 'desc' }],
      limit: Math.min(limit, 200),
    });
    return parseRows(UploadJobDocSchema, 'upload_jobs', rows, toUploadJob).sort(
      (a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
    );
  }
}
