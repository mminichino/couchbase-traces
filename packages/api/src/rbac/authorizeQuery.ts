import { normalizeParameters } from '@couchbase-traces/common-utils/dist/couchbase/browser';
import {
  CouchbaseQueryError,
  fromSdkError,
} from '@couchbase-traces/common-utils/dist/couchbase/errors';
import {
  assertSafeRawStatement,
  type ExtractedPlanKeyspaces,
  extractPlanKeyspaces,
} from '@couchbase-traces/common-utils/dist/couchbase/explainKeyspaces';
import {
  clusterCache,
  type CouchbaseConnectionConfig,
} from '@couchbase-traces/common-utils/dist/couchbase/node';
import {
  type EffectivePrivileges,
  hasFeature,
} from '@couchbase-traces/common-utils/dist/rbac';

import type { QueryAuthContext } from './queryAuthContext';
import {
  denyQueryAccess,
  findSourcesMatchingKeyspace,
  getSourceAccess,
  hasSourcePrivilege,
  isMetaBucketName,
  type SourceLike,
} from './sourceAccess';

const EXPLAIN_CACHE_MAX_ENTRIES = 2000;
const EXPLAIN_CACHE_TTL_MS = 5 * 60 * 1000;
const EXPLAIN_TIMEOUT_MS = 10_000;

export const CLUSTER_MONITOR_SYSTEM_KEYSPACES = new Set([
  '#system:completed_requests',
  '#system:active_requests',
  '#system:vitals',
  '#system:nodes',
  '#system:indexes',
  'system:completed_requests',
  'system:active_requests',
  'system:vitals',
  'system:nodes',
  'system:indexes',
]);

type ExplainCacheEntry = {
  extracted: ExtractedPlanKeyspaces;
  expiresAt: number;
};

const explainPlanCache = new Map<string, ExplainCacheEntry>();

export function clearExplainPlanCache(): void {
  explainPlanCache.clear();
}

function stripLeadingSqlComments(sql: string): string {
  let i = 0;
  while (i < sql.length) {
    while (i < sql.length && /\s/.test(sql.charAt(i))) i++;
    if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i + 2);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    break;
  }
  return sql.slice(i);
}

function parseInferKeyspaceTarget(statement: string): string {
  let rest = stripLeadingSqlComments(statement).trim();
  if (rest.endsWith(';')) rest = rest.slice(0, -1).trim();
  if (!/^INFER\s+/i.test(rest)) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Invalid INFER statement syntax',
      statement,
    );
  }
  rest = rest.replace(/^INFER\s+/i, '').trim();
  if (/^KEYSPACE\s+/i.test(rest)) {
    rest = rest.replace(/^KEYSPACE\s+/i, '').trim();
  }
  const withMatch = /\s+WITH\s+(?:\{[\s\S]*\}|\$[A-Za-z0-9_]+)$/i.exec(rest);
  if (withMatch) {
    rest = rest.slice(0, withMatch.index).trim();
  }
  const parts = rest.split(/\s*[.:]\s*/);
  const validIdent = /^(?:`[^`]+`|[A-Za-z0-9_$-]+)$/;
  if (
    parts.length === 0 ||
    parts.length > 4 ||
    parts.some(p => !validIdent.test(p))
  ) {
    throw new CouchbaseQueryError(
      'PARSING_FAILED',
      'Invalid INFER statement syntax',
      statement,
    );
  }
  return `SELECT 1 FROM ${rest} LIMIT 1`;
}

export async function runCachedExplain(args: {
  conn: CouchbaseConnectionConfig;
  statement: string;
  explainTarget: string;
  leading: string;
  parameters?: Record<string, unknown>;
  queryContext?: { bucket: string; scope: string };
}): Promise<ExtractedPlanKeyspaces> {
  const ctxKey = args.queryContext
    ? `${args.queryContext.bucket}.${args.queryContext.scope}`
    : '';
  const cacheKey = `${args.conn.id}\0${ctxKey}\0${args.explainTarget}`;
  const now = Date.now();
  const cached = explainPlanCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    explainPlanCache.delete(cacheKey);
    explainPlanCache.set(cacheKey, cached);
    return cached.extracted;
  }

  const targetSql =
    args.leading === 'INFER'
      ? parseInferKeyspaceTarget(args.explainTarget)
      : args.explainTarget;
  const explainSql = `EXPLAIN ${targetSql}`;

  const lease = await clusterCache.lease(args.conn);
  try {
    const queryScope = args.queryContext
      ? lease.cluster
          .bucket(args.queryContext.bucket)
          .scope(args.queryContext.scope)
      : lease.cluster;
    const res = await queryScope.query(explainSql, {
      parameters: normalizeParameters(args.parameters),
      readOnly: true,
      timeout: EXPLAIN_TIMEOUT_MS,
    });
    const extracted = extractPlanKeyspaces(res.rows);
    if (explainPlanCache.size >= EXPLAIN_CACHE_MAX_ENTRIES) {
      const oldest = explainPlanCache.keys().next().value;
      if (oldest !== undefined) explainPlanCache.delete(oldest);
    }
    explainPlanCache.set(cacheKey, {
      extracted,
      expiresAt: now + EXPLAIN_CACHE_TTL_MS,
    });
    return extracted;
  } catch (err) {
    throw fromSdkError(err, args.statement, {
      secrets: [args.conn.password ?? ''].filter(Boolean),
    });
  } finally {
    lease.release();
  }
}

export async function verifyPlanKeyspaces(args: {
  plan: ExtractedPlanKeyspaces;
  eff: EffectivePrivileges;
  connectionId: string;
  teamSources: readonly SourceLike[];
  requireUnrestricted: boolean;
  statement: string;
  authCtx: Partial<QueryAuthContext>;
}): Promise<void> {
  const { plan, eff, statement, authCtx } = args;

  if (plan.mutatingOperators.length > 0) {
    return denyQueryAccess({
      reason: `Mutating query operators are not allowed: ${plan.mutatingOperators.join(', ')}`,
      statement,
      authCtx,
    });
  }

  if (plan.systemKeyspaces.length > 0) {
    const allowedByMonitor =
      hasFeature(eff, 'clusterMonitor', 'read') &&
      plan.systemKeyspaces.every(s => CLUSTER_MONITOR_SYSTEM_KEYSPACES.has(s));
    if (!eff.systemKeyspaces && !allowedByMonitor) {
      return denyQueryAccess({
        reason: `System keyspace access requires superuser or clusterMonitor privileges (${plan.systemKeyspaces.join(', ')})`,
        statement,
        authCtx,
        details: { systemKeyspaces: plan.systemKeyspaces },
      });
    }
  }

  for (const ks of plan.userKeyspaces) {
    if (isMetaBucketName(ks.bucket)) {
      return denyQueryAccess({
        reason: `Keyspace ${ks.bucket}.${ks.scope}.${ks.collection} is forbidden`,
        statement,
        authCtx,
        details: { keyspace: `${ks.bucket}.${ks.scope}.${ks.collection}` },
      });
    }

    const matching = findSourcesMatchingKeyspace(
      args.teamSources,
      args.connectionId,
      ks,
    );
    const authorized =
      matching.some(src => {
        if (!hasSourcePrivilege(eff, src, 'read')) return false;
        if (args.requireUnrestricted) {
          const acc = getSourceAccess(eff, src);
          return acc.unrestrictedRows && acc.unrestrictedFields;
        }
        return true;
      }) ||
      (eff.superuser && matching.length === 0);

    if (!authorized) {
      return denyQueryAccess({
        reason: `Access denied to keyspace ${ks.bucket}.${ks.scope}.${ks.collection}`,
        statement,
        authCtx,
        details: { keyspace: `${ks.bucket}.${ks.scope}.${ks.collection}` },
      });
    }
  }
}

export async function authorizeRawSqlpp(args: {
  teamId: string;
  effectivePrivileges: EffectivePrivileges;
  connectionId: string;
  conn: CouchbaseConnectionConfig;
  teamSources: readonly SourceLike[];
  statement: string;
  parameters?: Record<string, unknown>;
  queryContext?: { bucket: string; scope: string };
  authCtx?: Partial<QueryAuthContext>;
}): Promise<ExtractedPlanKeyspaces> {
  const { effectivePrivileges: eff, statement } = args;
  const authCtx = { ...args.authCtx, teamId: args.teamId };

  if (!hasFeature(eff, 'rawQuery', 'read')) {
    return denyQueryAccess({
      reason: 'Missing required privilege: rawQuery (read)',
      statement,
      authCtx,
      details: { connectionId: args.connectionId },
    });
  }

  const { explainTarget, leading } = assertSafeRawStatement(statement);

  if (args.queryContext && isMetaBucketName(args.queryContext.bucket)) {
    return denyQueryAccess({
      reason: 'Access to metadata bucket is forbidden',
      statement,
      authCtx,
      details: { bucket: args.queryContext.bucket },
    });
  }

  let plan: ExtractedPlanKeyspaces;
  try {
    plan = await runCachedExplain({
      conn: args.conn,
      statement,
      explainTarget,
      leading,
      parameters: args.parameters,
      queryContext: args.queryContext,
    });
  } catch (err) {
    if (
      err instanceof CouchbaseQueryError &&
      err.code === 'KEYSPACE_NOT_FOUND' &&
      !eff.superuser
    ) {
      return denyQueryAccess({
        reason: 'Access denied to unmapped or unauthorized keyspace',
        statement,
        authCtx,
        details: { connectionId: args.connectionId },
      });
    }
    throw err;
  }

  await verifyPlanKeyspaces({
    plan,
    eff,
    connectionId: args.connectionId,
    teamSources: args.teamSources,
    requireUnrestricted: true,
    statement,
    authCtx,
  });

  return plan;
}
