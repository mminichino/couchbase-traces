import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso } from '@/metadata/schemas/common';
import {
  type DataTaskAction,
  type DataTaskDoc,
  DataTaskDocSchema,
  type DataTaskDocument,
  type DataTaskProgress,
} from '@/metadata/schemas/dataTask';

const TASK_TTL_MS = 24 * 60 * 60 * 1000;

function toTask(id: Id, d: DataTaskDoc): DataTaskDocument {
  return { ...d, _id: id, id };
}

export function emptyTaskProgress(): DataTaskProgress {
  return {
    total: 0,
    updated: 0,
    created: 0,
    deleted: 0,
    batches: 0,
    version_conflicts: 0,
    noops: 0,
    retries: { bulk: 0, search: 0 },
  };
}

export class DataTaskRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private expiryDate(): Date {
    return new Date(this.now().getTime() + TASK_TTL_MS);
  }

  async create(input: {
    team: Id;
    createdBy: string;
    action: DataTaskAction;
    description: string;
    targets: string[];
  }): Promise<DataTaskDocument> {
    const d = this.now();
    const id = newId(d);
    const at = iso(d);
    const doc = DataTaskDocSchema.parse({
      team: input.team,
      createdBy: input.createdBy,
      action: input.action,
      description: input.description,
      targets: input.targets,
      completed: false,
      cancelled: false,
      cancelRequested: false,
      startTimeMillis: d.getTime(),
      runningTimeNanos: 0,
      status: emptyTaskProgress(),
      failures: [],
      createdAt: at,
      updatedAt: at,
    });
    await this.deps.kv.insert('data_tasks', id, doc, {
      expiry: this.expiryDate(),
    });
    return toTask(id, doc);
  }

  async get(team: Id, rawId: string): Promise<DataTaskDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const doc = await getDoc(this.deps.kv, DataTaskDocSchema, 'data_tasks', id);
    return doc?.team === team ? toTask(id, doc) : null;
  }

  async updateProgress(
    team: Id,
    rawId: string,
    patch: {
      status?: DataTaskProgress;
      runningTimeNanos?: number;
      completed?: boolean;
      cancelled?: boolean;
      failures?: Record<string, unknown>[];
      error?: { type: string; reason: string };
    },
  ): Promise<DataTaskDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const result = await mutateDoc(
      this.deps.kv,
      DataTaskDocSchema,
      'data_tasks',
      id,
      cur => {
        if (cur.team !== team) return null;
        return DataTaskDocSchema.parse({
          ...cur,
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.runningTimeNanos !== undefined
            ? { runningTimeNanos: patch.runningTimeNanos }
            : {}),
          ...(patch.completed !== undefined
            ? { completed: patch.completed }
            : {}),
          ...(patch.cancelled !== undefined
            ? { cancelled: patch.cancelled }
            : {}),
          ...(patch.failures !== undefined ? { failures: patch.failures } : {}),
          ...(patch.error !== undefined ? { error: patch.error } : {}),
          updatedAt: iso(this.now()),
        });
      },
      { preserveExpiry: true },
    );
    return result && result.after !== result.before
      ? toTask(id, result.after)
      : null;
  }

  async requestCancel(
    team: Id,
    rawId: string,
  ): Promise<DataTaskDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const result = await mutateDoc(
      this.deps.kv,
      DataTaskDocSchema,
      'data_tasks',
      id,
      cur => {
        if (cur.team !== team) return null;
        if (cur.completed) return cur;
        return DataTaskDocSchema.parse({
          ...cur,
          cancelRequested: true,
          updatedAt: iso(this.now()),
        });
      },
      { preserveExpiry: true },
    );
    return result ? toTask(id, result.after) : null;
  }

  async listByTeam(team: Id): Promise<DataTaskDocument[]> {
    const rows = await this.deps.find.find<unknown>('data_tasks', {
      where: { team },
    });
    return parseRows(DataTaskDocSchema, 'data_tasks', rows, toTask).sort(
      (a, b) => b.startTimeMillis - a.startTimeMillis,
    );
  }
}
