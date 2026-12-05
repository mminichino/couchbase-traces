import type { ClusterLease } from '@couchbase-traces/common-utils/dist/couchbase/node';
import {
  type BulkActionKind,
  DataApiError,
} from '@couchbase-traces/common-utils/dist/dataApi';
import {
  resolveTtlMs,
  ttlEnvForSourceKind,
} from '@couchbase-traces/common-utils/dist/ingest/ttl';
import { ConcurrencyPool } from '@couchbase-traces/common-utils/dist/ingest/writer';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import type { Collection } from 'couchbase';
import type { Request } from 'express';

import { recordAuditFromRequest } from '@/rbac/audit';

import { readBulkOperations } from './bulkStreamReader';
import { getDataApiConfig } from './config';
import { type ConcurrencyGuard, mapKvError } from './kvGuards';
import {
  createDocInCollection,
  deleteDocInCollection,
  indexDocInCollection,
} from './kvOperations';
import { updateDocInCollection } from './kvUpdate';
import {
  leaseSourceCollection,
  refreshKeyspaceIfRequested,
  type ResolvedDataTarget,
  resolveSingleTargetSource,
  type TargetOperationKind,
} from './targetResolver';
import { primaryTimestampField } from './timestampAndRls';

export type BulkItemPayload = {
  _index: string;
  _id: string;
  _version?: number;
  result?: string;
  _shards?: { total: number; successful: number; failed: number };
  _seq_no?: number;
  _primary_term?: number;
  status: number;
  error?: {
    type: string;
    reason: string;
    index?: string;
    id?: string;
  };
};

export type BulkItemResult = Partial<Record<BulkActionKind, BulkItemPayload>>;

function makeBulkItem(
  action: BulkActionKind,
  payload: BulkItemPayload,
): BulkItemResult {
  switch (action) {
    case 'index':
      return { index: payload };
    case 'create':
      return { create: payload };
    case 'update':
      return { update: payload };
    case 'delete':
      return { delete: payload };
  }
}

function mapBulkActionToTargetOp(action: BulkActionKind): TargetOperationKind {
  switch (action) {
    case 'create':
      return 'createDoc';
    case 'index':
    case 'update':
      return 'write';
    case 'delete':
      return 'delete';
  }
}

export async function executeBulkRequest(opts: {
  req: Request;
  teamId: string;
  eff: EffectivePrivileges;
  defaultTarget?: string;
  refresh?: unknown;
}): Promise<{
  took: number;
  errors: boolean;
  items: BulkItemResult[];
}> {
  const startedAt = Date.now();
  const cfg = getDataApiConfig();

  const ops = await readBulkOperations(opts.req, {
    defaultIndex: opts.defaultTarget,
    maxRequestBytes: cfg.maxRequestBytes,
    maxDocBytes: cfg.maxDocBytes,
  });

  const targetCache = new Map<string, Promise<ResolvedDataTarget>>();
  const collectionCache = new Map<
    string,
    Promise<{ lease: ClusterLease; collection: Collection }>
  >();
  const writeMetaCache = new Map<string, { tsField: string; ttlMs: number }>();
  const touchedSources = new Map<string, ResolvedDataTarget>();
  const batchNowMs = Date.now();
  const kvTimeoutMs = cfg.kvTimeoutMs;

  const getWriteMeta = (target: ResolvedDataTarget) => {
    let meta = writeMetaCache.get(target.source._id);
    if (!meta) {
      meta = {
        tsField: primaryTimestampField(target.source),
        ttlMs: resolveTtlMs(
          process.env,
          ttlEnvForSourceKind(target.source.kind),
        ),
      };
      writeMetaCache.set(target.source._id, meta);
    }
    return meta;
  };

  const getTarget = (indexName: string, opKind: TargetOperationKind) => {
    const cacheKey = `${indexName}\0${opKind}`;
    let p = targetCache.get(cacheKey);
    if (!p) {
      p = resolveSingleTargetSource({
        teamId: opts.teamId,
        eff: opts.eff,
        target: indexName,
        op: opKind,
      });
      targetCache.set(cacheKey, p);
    }
    return p;
  };

  const getCollection = (target: ResolvedDataTarget) => {
    let p = collectionCache.get(target.source._id);
    if (!p) {
      p = leaseSourceCollection(target.source);
      collectionCache.set(target.source._id, p);
    }
    return p;
  };

  const pool = new ConcurrencyPool(cfg.concurrency);
  let hasErrors = false;
  let deletedCount = 0;
  let results: BulkItemResult[] = [];

  try {
    results = await Promise.all(
      ops.map(op => {
        const indexName = op.meta._index ?? opts.defaultTarget ?? '_unknown';
        const serializeKey = op.meta._id
          ? `${indexName}\0${op.meta._id}`
          : undefined;

        return pool.run(async (): Promise<BulkItemResult> => {
          if ('error' in op && op.error) {
            hasErrors = true;
            return makeBulkItem(op.action, {
              _index: indexName,
              _id: op.meta._id ?? '',
              status: op.error.status,
              error: {
                type: op.error.type,
                reason: op.error.reason,
                index: indexName,
                ...(op.meta._id ? { id: op.meta._id } : {}),
              },
            });
          }

          try {
            const target = await getTarget(
              indexName,
              mapBulkActionToTargetOp(op.action),
            );
            const { collection } = await getCollection(target);
            const guard: ConcurrencyGuard = {
              ifSeqNo: op.meta.if_seq_no,
              ifPrimaryTerm: op.meta.if_primary_term,
              expectedVersion: op.meta.version,
            };

            if (op.action === 'create') {
              const created = await createDocInCollection({
                collection,
                target,
                id: op.meta._id,
                rawDoc: op.doc ?? {},
                preValidatedDocSize: true,
                nowMs: batchNowMs,
                kvTimeoutMs,
                precomputedWriteMeta: getWriteMeta(target),
              });
              touchedSources.set(target.source._id, target);
              return { create: { ...created.body, status: created.status } };
            }

            if (op.action === 'index') {
              if (!op.meta._id) {
                const created = await createDocInCollection({
                  collection,
                  target,
                  rawDoc: op.doc ?? {},
                  preValidatedDocSize: true,
                  nowMs: batchNowMs,
                  kvTimeoutMs,
                  precomputedWriteMeta: getWriteMeta(target),
                });
                touchedSources.set(target.source._id, target);
                return { index: { ...created.body, status: created.status } };
              }
              const indexed = await indexDocInCollection({
                collection,
                target,
                id: op.meta._id,
                rawDoc: op.doc ?? {},
                guard,
                preValidatedDocSize: true,
                nowMs: batchNowMs,
                kvTimeoutMs,
                precomputedWriteMeta: getWriteMeta(target),
              });
              touchedSources.set(target.source._id, target);
              return { index: { ...indexed.body, status: indexed.status } };
            }

            if (op.action === 'update') {
              if (!op.meta._id) {
                throw new DataApiError({
                  status: 400,
                  type: 'action_request_validation_exception',
                  reason: 'Validation Failed: 1: id is missing for update;',
                  index: target.alias,
                });
              }
              const updated = await updateDocInCollection({
                collection,
                target,
                eff: opts.eff,
                id: op.meta._id,
                body: op.payload ?? {},
                guard,
                retryOnConflict: op.meta.retry_on_conflict,
              });
              if (updated.body.result === 'deleted') deletedCount++;
              touchedSources.set(target.source._id, target);
              return { update: { ...updated.body, status: updated.status } };
            }

            if (!op.meta._id) {
              throw new DataApiError({
                status: 400,
                type: 'action_request_validation_exception',
                reason: 'Validation Failed: 1: id is missing for delete;',
                index: target.alias,
              });
            }
            const deleted = await deleteDocInCollection({
              collection,
              target,
              id: op.meta._id,
              guard,
            });
            if (deleted.body.result === 'deleted') deletedCount++;
            touchedSources.set(target.source._id, target);
            return { delete: { ...deleted.body, status: deleted.status } };
          } catch (err) {
            hasErrors = true;
            const dErr = mapKvError(err, indexName, op.meta._id);
            return makeBulkItem(op.action, {
              _index: dErr.index ?? indexName,
              _id: op.meta._id ?? '',
              status: dErr.status,
              error: dErr.toBody(),
            });
          }
        }, serializeKey);
      }),
    );

    if (opts.refresh) {
      await Promise.all(
        Array.from(touchedSources.values()).map(t =>
          refreshKeyspaceIfRequested(t.source, opts.refresh),
        ),
      );
    }
    if (deletedCount > 0) {
      await recordAuditFromRequest(opts.req, {
        action: 'data_api.bulk.delete',
        targetType: 'source',
        targetId: Array.from(touchedSources.values())
          .map(t => t.alias)
          .join(','),
        details: { deletedCount, totalItems: ops.length },
      });
    }
  } finally {
    const settled = await Promise.allSettled(collectionCache.values());
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        s.value.lease.release();
      }
    }
  }

  return {
    took: Math.max(0, Date.now() - startedAt),
    errors: hasErrors,
    items: results,
  };
}
