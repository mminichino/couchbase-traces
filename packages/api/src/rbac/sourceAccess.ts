import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { METADATA_DEFAULTS } from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import type { Keyspace } from '@couchbase-traces/common-utils/dist/couchbase/types';
import {
  type DataPrivilege,
  type EffectivePrivileges,
  hasFeature,
  type ResolvedSourceAccess,
  resolveSourceAccess,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { MetricTable } from '@couchbase-traces/common-utils/dist/types';

import * as config from '@/config';
import type { ISource } from '@/metadata/schemas/source';

import { recordAudit } from './audit';
import { getQueryAuthContext, type QueryAuthContext } from './queryAuthContext';

export type SourceLike = {
  _id?: string | { toString(): string };
  id?: string;
  name: string;
  alias?: string | null;
  kind: ISource['kind'] | string;
  connection: string | { toString(): string };
  from: {
    databaseName: string;
    scopeName?: string | null;
    tableName: string;
  };
  timestampValueExpression?: string;
  metricTables?: Partial<MetricTable> | null;
  metadataMaterializedViews?: {
    keyRollupTable?: string | null;
    kvRollupTable?: string | null;
  } | null;
  querySettings?: ISource['querySettings'] | null;
};

export function toSourceIdentifier(source: SourceLike): {
  id: string;
  alias: string;
  name: string;
} {
  const id = String(source.id ?? source._id);
  return {
    id,
    alias: source.alias || source.name,
    name: source.name,
  };
}

function parseTableRef(
  databaseName: string,
  scopeName: string | null | undefined,
  tableName: string,
): Keyspace | null {
  const bucket = databaseName?.trim();
  const rawTable = tableName?.trim();
  if (!bucket || !rawTable) return null;
  if (!scopeName && rawTable.includes('.')) {
    const [s, c] = rawTable.split('.', 2);
    if (s && c) {
      return { bucket, scope: s, collection: c };
    }
  }
  return {
    bucket,
    scope: scopeName?.trim() || 'default',
    collection: rawTable,
  };
}

/**
 * Returns every Couchbase keyspace (`bucket.scope.collection`) backed by a `Source`,
 * including all configured `metricTables` for `Metric` sources.
 */
export function getSourceKeyspaces(source: SourceLike): Keyspace[] {
  const map = new Map<string, Keyspace>();
  const add = (ks: Keyspace | null) => {
    if (!ks) return;
    map.set(`${ks.bucket}\0${ks.scope}\0${ks.collection}`, ks);
  };

  if (source.from?.databaseName && source.from?.tableName) {
    add(
      parseTableRef(
        source.from.databaseName,
        source.from.scopeName,
        source.from.tableName,
      ),
    );
  }

  if (source.metricTables && source.from?.databaseName) {
    for (const table of Object.values(source.metricTables)) {
      if (typeof table === 'string' && table.trim().length > 0) {
        add(
          parseTableRef(source.from.databaseName, source.from.scopeName, table),
        );
      }
    }
  }

  if (source.metadataMaterializedViews && source.from?.databaseName) {
    for (const table of [
      source.metadataMaterializedViews.keyRollupTable,
      source.metadataMaterializedViews.kvRollupTable,
    ]) {
      if (typeof table === 'string' && table.trim().length > 0) {
        add(
          parseTableRef(source.from.databaseName, source.from.scopeName, table),
        );
      }
    }
  }

  return [...map.values()];
}

export function isMetaBucketName(
  bucketName: string | undefined | null,
): boolean {
  if (!bucketName) return false;
  const trimmed = bucketName.trim();
  const configured =
    process.env.CBT_METADATA_BUCKET?.trim() ||
    config.CBT_METADATA_BUCKET ||
    METADATA_DEFAULTS.bucket;
  return trimmed === configured || trimmed === METADATA_DEFAULTS.bucket;
}

export function sourceTouchesMetaBucket(source: SourceLike): boolean {
  if (isMetaBucketName(source.from?.databaseName)) return true;
  return getSourceKeyspaces(source).some(ks => isMetaBucketName(ks.bucket));
}

export function getSourceAccess(
  eff: EffectivePrivileges,
  source: SourceLike,
): ResolvedSourceAccess {
  return resolveSourceAccess(eff, toSourceIdentifier(source));
}

export function canSeeSource(
  eff: EffectivePrivileges,
  source: SourceLike,
): boolean {
  if (sourceTouchesMetaBucket(source)) return false;
  if (hasFeature(eff, 'sources', 'all')) return true;
  return getSourceAccess(eff, source).privileges.size > 0;
}

export function hasSourcePrivilege(
  eff: EffectivePrivileges,
  source: SourceLike,
  privilege: DataPrivilege,
): boolean {
  if (sourceTouchesMetaBucket(source)) return false;
  return getSourceAccess(eff, source).privileges.has(privilege);
}

export function findSourcesMatchingKeyspace<T extends SourceLike>(
  sources: readonly T[],
  connectionId: string,
  ks: Keyspace,
): T[] {
  return sources.filter(s => {
    if (String(s.connection) !== String(connectionId)) return false;
    return getSourceKeyspaces(s).some(
      sk =>
        sk.bucket === ks.bucket &&
        sk.scope === ks.scope &&
        sk.collection === ks.collection,
    );
  });
}

export async function denyQueryAccess(args: {
  reason: string;
  statement?: string;
  authCtx?: Partial<QueryAuthContext>;
  targetType?: string;
  targetId?: string | null;
  details?: Record<string, unknown>;
}): Promise<never> {
  const ctx = args.authCtx;
  await recordAudit({
    action: 'query.denied',
    outcome: 'deny',
    actorId: ctx?.actorId ?? null,
    actorEmail: ctx?.actorEmail ?? null,
    actorType: ctx?.actorType ?? 'user',
    teamId: ctx?.teamId ?? null,
    targetType: args.targetType ?? 'query',
    targetId: args.targetId ?? null,
    ip: ctx?.ip ?? null,
    userAgent: ctx?.userAgent ?? null,
    details: {
      reason: args.reason,
      ...(args.details ?? {}),
    },
  });
  throw new CouchbaseQueryError(
    'PERMISSION_DENIED',
    args.reason,
    args.statement ?? '',
  );
}

export function toDateTuple(val: unknown): [Date, Date] | undefined {
  if (!Array.isArray(val) || val.length !== 2) return undefined;
  const d0 = val[0] instanceof Date ? val[0] : new Date(String(val[0]));
  const d1 = val[1] instanceof Date ? val[1] : new Date(String(val[1]));
  if (Number.isNaN(d0.getTime()) || Number.isNaN(d1.getTime()))
    return undefined;
  return [d0, d1];
}

export async function assertContextSourceReadable(
  source: SourceLike,
): Promise<void> {
  const ctx = getQueryAuthContext();
  if (!ctx || ctx.internalMetadataBypass) return;
  if (!hasSourcePrivilege(ctx.effectivePrivileges, source, 'read')) {
    return denyQueryAccess({
      reason: `Missing read privilege for source "${source.name}"`,
      authCtx: ctx,
      targetType: 'source',
      targetId: String(source.id ?? source._id),
    });
  }
}
