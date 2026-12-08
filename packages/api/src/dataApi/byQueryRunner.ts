import { setTimeout as delay } from 'node:timers/promises';

import {
  keyspace as renderKeyspace,
  type SqlPP,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import {
  DataApiError,
  type ScriptSpec,
} from '@couchbase-traces/common-utils/dist/dataApi';
import { ConcurrencyPool } from '@couchbase-traces/common-utils/dist/ingest/writer';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import { QueryScanConsistency } from 'couchbase';

import { getMetadataStore } from '@/metadata';

import { getDataApiConfig } from './config';
import {
  deleteDocInCollection,
  indexDocInCollection,
  readDocWithVersion,
} from './kvOperations';
import { updateDocInCollection } from './kvUpdate';
import {
  leaseSourceCollection,
  leaseSourceQueryCluster,
  refreshKeyspaceIfRequested,
  type ResolvedDataTarget,
} from './targetResolver';
import { sourceTimestampNotMissingClause } from './timestampAndRls';

export type ByQuerySummary = {
  took: number;
  timed_out: boolean;
  total: number;
  deleted: number;
  updated: number;
  created: number;
  batches: number;
  version_conflicts: number;
  noops: number;
  retries: { bulk: number; search: number };
  throttled_millis: number;
  requests_per_second: number;
  throttled_until_millis: number;
  failures: Record<string, unknown>[];
};

export function toTaskProgress(s: ByQuerySummary) {
  return {
    total: s.total,
    updated: s.updated,
    created: s.created,
    deleted: s.deleted,
    batches: s.batches,
    version_conflicts: s.version_conflicts,
    noops: s.noops,
    retries: s.retries,
  };
}

export async function runByQueryPages(opts: {
  mode: 'delete' | 'update';
  teamId: string;
  eff: EffectivePrivileges;
  targets: ResolvedDataTarget[];
  compiledDsl: SqlPP;
  script?: ScriptSpec;
  conflicts: 'abort' | 'proceed';
  maxDocs: number;
  batchSize: number;
  requestsPerSecond: number;
  refresh?: unknown;
  taskId?: string;
}): Promise<{
  summary: ByQuerySummary;
  abortedConflict: boolean;
  cancelled: boolean;
}> {
  const startedAt = Date.now();
  const cfg = getDataApiConfig();
  const summary: ByQuerySummary = {
    took: 0,
    timed_out: false,
    total: 0,
    deleted: 0,
    updated: 0,
    created: 0,
    batches: 0,
    version_conflicts: 0,
    noops: 0,
    retries: { bulk: 0, search: 0 },
    throttled_millis: 0,
    requests_per_second: opts.requestsPerSecond,
    throttled_until_millis: 0,
    failures: [],
  };
  let abortedConflict = false;
  let cancelled = false;
  const store = opts.taskId ? getMetadataStore() : null;

  outer: for (const target of opts.targets) {
    const [{ lease: kvLease, collection }, queryLease] = await Promise.all([
      leaseSourceCollection(target.source),
      leaseSourceQueryCluster(target.source),
    ]);
    try {
      let afterId = '';
      const rowPred = target.securityContext.rowPredicate;
      const tsClause = sourceTimestampNotMissingClause(target.source, 'd');
      const baseWhere = rowPred
        ? `${tsClause} AND (${opts.compiledDsl.statement}) AND (${rowPred.statement})`
        : `${tsClause} AND (${opts.compiledDsl.statement})`;

      while (summary.total < opts.maxDocs) {
        if (opts.taskId && store) {
          const cur = await store.dataTasks.get(opts.teamId, opts.taskId);
          if (cur?.cancelRequested) {
            cancelled = true;
            break outer;
          }
        }
        const remaining = Math.min(
          opts.batchSize,
          opts.maxDocs - summary.total,
        );
        if (remaining <= 0) break outer;

        const batchStarted = Date.now();
        const sql = `SELECT RAW META(\`d\`).id FROM ${renderKeyspace(target.keyspace)} AS \`d\` WHERE ${baseWhere} AND META(\`d\`).id > $__after_id ORDER BY META(\`d\`).id ASC LIMIT $__batch_limit`;
        const qRes = await queryLease.cluster.query(sql, {
          parameters: {
            ...opts.compiledDsl.parameters,
            ...(rowPred ? rowPred.parameters : {}),
            __after_id: afterId,
            __batch_limit: remaining,
          },
          // Every page waits for the index to catch up with this task's own
          // writes. A NotBounded page could read a stale index, so a document
          // this task just changed, or one written just before it started, could
          // be missed or matched on its old value (H4).
          scanConsistency: QueryScanConsistency.RequestPlus,
          timeout: cfg.queryTimeoutMs,
        });

        const ids = (qRes.rows as unknown[]).filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        );
        if (ids.length === 0) break;

        summary.batches++;
        afterId = ids[ids.length - 1]!;

        const pool = new ConcurrencyPool(cfg.concurrency);
        await Promise.all(
          ids.map(docId =>
            pool.run(async () => {
              if (abortedConflict && opts.conflicts === 'abort') return;
              summary.total++;
              try {
                const snap = await readDocWithVersion(
                  collection,
                  docId,
                  cfg.kvTimeoutMs,
                );
                if (!snap.found) {
                  summary.version_conflicts++;
                  if (opts.conflicts === 'abort') {
                    abortedConflict = true;
                    summary.failures.push({
                      index: target.alias,
                      id: docId,
                      status: 409,
                      cause: {
                        type: 'version_conflict_engine_exception',
                        reason: `[${docId}]: document missing during ${opts.mode}_by_query`,
                      },
                    });
                  }
                  return;
                }
                const casGuard = { cas: String(snap.cas) };
                if (opts.mode === 'delete') {
                  await deleteDocInCollection({
                    collection,
                    target,
                    id: docId,
                    guard: casGuard,
                  });
                  summary.deleted++;
                } else if (opts.script) {
                  const upd = await updateDocInCollection({
                    collection,
                    target,
                    eff: opts.eff,
                    id: docId,
                    body: { script: opts.script },
                    guard: casGuard,
                  });
                  if (upd.body.result === 'noop') summary.noops++;
                  else if (upd.body.result === 'deleted') summary.deleted++;
                  else summary.updated++;
                } else {
                  await indexDocInCollection({
                    collection,
                    target,
                    id: docId,
                    rawDoc: snap.doc,
                    guard: casGuard,
                  });
                  summary.updated++;
                }
              } catch (err) {
                if (err instanceof DataApiError && err.status === 409) {
                  summary.version_conflicts++;
                  if (opts.conflicts === 'abort') {
                    abortedConflict = true;
                    summary.failures.push({
                      index: target.alias,
                      id: docId,
                      status: 409,
                      cause: err.toBody(),
                    });
                  }
                  return;
                }
                throw err;
              }
            }, docId),
          ),
        );

        if (opts.requestsPerSecond > 0) {
          const targetMs = Math.round(
            (ids.length / opts.requestsPerSecond) * 1000,
          );
          const elapsed = Date.now() - batchStarted;
          if (targetMs > elapsed) {
            const sleepMs = Math.min(targetMs - elapsed, 5_000);
            await delay(sleepMs);
            summary.throttled_millis += sleepMs;
          }
        }

        if (opts.taskId && store) {
          await store.dataTasks.updateProgress(opts.teamId, opts.taskId, {
            runningTimeNanos: Math.max(0, Date.now() - startedAt) * 1_000_000,
            status: toTaskProgress(summary),
            failures: summary.failures,
          });
        }
        if (abortedConflict && opts.conflicts === 'abort') break outer;
        if (ids.length < remaining) break;
      }

      if (opts.refresh) {
        await refreshKeyspaceIfRequested(target.source, opts.refresh);
      }
    } finally {
      kvLease.release();
      queryLease.release();
    }
  }

  summary.took = Math.max(0, Date.now() - startedAt);
  return { summary, abortedConflict, cancelled };
}
