import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import {
  canManageTeam,
  type EffectivePrivileges,
} from '@couchbase-traces/common-utils/dist/rbac';

import { getMetadataStore } from '@/metadata';
import type { DataTaskDocument } from '@/metadata/schemas/dataTask';

export const DATA_API_NODE_ID = 'cbt-data-node-1';

function normalizeTaskDocId(rawTaskId: string): string {
  const colonIdx = rawTaskId.indexOf(':');
  return colonIdx === -1 ? rawTaskId : rawTaskId.slice(colonIdx + 1);
}

function assertTaskOwnerOrAdmin(
  doc: DataTaskDocument,
  userId: string,
  eff: EffectivePrivileges,
): void {
  if (doc.createdBy === userId || canManageTeam(eff)) {
    return;
  }
  throw new DataApiError({
    status: 403,
    type: 'security_exception',
    reason: `user is not authorized to access or cancel task [${DATA_API_NODE_ID}:${doc._id}]`,
  });
}

export function formatTaskEnvelope(
  doc: DataTaskDocument,
): Record<string, unknown> {
  const runningNanos = doc.completed
    ? doc.runningTimeNanos
    : Math.max(0, Date.now() - doc.startTimeMillis) * 1_000_000;

  return {
    completed: doc.completed,
    task: {
      node: DATA_API_NODE_ID,
      id: doc._id,
      type: 'data_api',
      action: doc.action,
      status: doc.status,
      description: doc.description,
      start_time_in_millis: doc.startTimeMillis,
      running_time_in_nanos: runningNanos,
      cancellable: true,
      cancelled: doc.cancelled || doc.cancelRequested,
    },
    ...(doc.completed && !doc.error
      ? {
          response: {
            took: Math.floor(runningNanos / 1_000_000),
            timed_out: false,
            ...doc.status,
            throttled_millis: 0,
            requests_per_second: -1,
            throttled_until_millis: 0,
            failures: doc.failures,
          },
        }
      : {}),
    ...(doc.error ? { error: doc.error } : {}),
  };
}

export async function getDataTaskById(opts: {
  teamId: string;
  userId: string;
  eff: EffectivePrivileges;
  rawTaskId: string;
}): Promise<Record<string, unknown>> {
  const docId = normalizeTaskDocId(opts.rawTaskId);
  const store = getMetadataStore();
  const doc = await store.dataTasks.get(opts.teamId, docId);
  if (!doc) {
    throw new DataApiError({
      status: 404,
      type: 'resource_not_found_exception',
      reason: `task [${opts.rawTaskId}] isn't running and hasn't stored its results`,
    });
  }
  assertTaskOwnerOrAdmin(doc, opts.userId, opts.eff);
  return formatTaskEnvelope(doc);
}

export async function cancelDataTaskById(opts: {
  teamId: string;
  userId: string;
  eff: EffectivePrivileges;
  rawTaskId: string;
}): Promise<Record<string, unknown>> {
  const docId = normalizeTaskDocId(opts.rawTaskId);
  const store = getMetadataStore();
  const existing = await store.dataTasks.get(opts.teamId, docId);
  if (!existing) {
    throw new DataApiError({
      status: 404,
      type: 'resource_not_found_exception',
      reason: `task [${opts.rawTaskId}] doesn't exist`,
    });
  }
  assertTaskOwnerOrAdmin(existing, opts.userId, opts.eff);
  const updated =
    (await store.dataTasks.requestCancel(opts.teamId, docId)) ?? existing;
  return {
    nodes: {
      [DATA_API_NODE_ID]: {
        name: DATA_API_NODE_ID,
        tasks: {
          [`${DATA_API_NODE_ID}:${updated._id}`]:
            formatTaskEnvelope(updated).task,
        },
      },
    },
  };
}
