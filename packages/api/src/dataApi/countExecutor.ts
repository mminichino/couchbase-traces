import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import {
  keyspace as renderKeyspace,
  type SqlPP,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import { compileQueryDsl } from '@couchbase-traces/common-utils/dist/dataApi';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import { QueryScanConsistency } from 'couchbase';

import { getDataApiConfig } from './config';
import {
  leaseSourceQueryCluster,
  resolveTargetSources,
} from './targetResolver';
import {
  isRefreshRequested,
  sourceTimestampNotMissingClause,
} from './timestampAndRls';

export async function executeCountQuery(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  target?: string;
  body: unknown;
  queryParams: Record<string, unknown>;
}): Promise<{
  count: number;
  _shards: {
    total: number;
    successful: number;
    skipped: number;
    failed: number;
  };
}> {
  const targets = await resolveTargetSources({
    teamId: opts.teamId,
    eff: opts.eff,
    target: opts.target ?? '*',
    op: 'read',
    allowWildcard: true,
  });

  const b = isRecord(opts.body) ? opts.body : {};

  const rawQ = opts.queryParams.q;
  const effectiveQuery =
    b.query !== undefined
      ? b.query
      : typeof rawQ === 'string' && rawQ.trim() !== ''
        ? { query_string: { query: rawQ.trim() } }
        : { match_all: {} };

  const dslPred: SqlPP = compileQueryDsl(effectiveQuery, {
    alias: 'd',
    paramPrefix: 'c_dsl',
  });

  const cfg = getDataApiConfig();
  const consistency = isRefreshRequested(opts.queryParams.refresh)
    ? QueryScanConsistency.RequestPlus
    : QueryScanConsistency.NotBounded;
  let totalCount = 0;

  for (const target of targets) {
    const queryLease = await leaseSourceQueryCluster(target.source);
    try {
      const rowPred = target.securityContext.rowPredicate;
      const tsClause = sourceTimestampNotMissingClause(target.source, 'd');
      const whereClause = rowPred
        ? `${tsClause} AND (${dslPred.statement}) AND (${rowPred.statement})`
        : `${tsClause} AND (${dslPred.statement})`;
      const sql = `SELECT RAW COUNT(1) FROM ${renderKeyspace(target.keyspace)} AS \`d\` WHERE ${whereClause}`;
      const res = await queryLease.cluster.query(sql, {
        parameters: {
          ...dslPred.parameters,
          ...(rowPred ? rowPred.parameters : {}),
        },
        scanConsistency: consistency,
        timeout: cfg.queryTimeoutMs,
      });
      const n = Number((res.rows as unknown[])[0] ?? 0);
      if (Number.isFinite(n)) totalCount += n;
    } finally {
      queryLease.release();
    }
  }

  return {
    count: totalCount,
    _shards: {
      total: targets.length,
      successful: targets.length,
      skipped: 0,
      failed: 0,
    },
  };
}
