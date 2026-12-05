/**
 * SQL++ for the MCP trace tools (cbt_trace_waterfall and
 * cbt_trace_top_time_consuming_operations). Upstream built these with
 * ClickHouse `{name:Type}` parameters and functions; here every value is a
 * named parameter (`$tid`, `$limit`, ... plus `$pN` time bounds), every
 * keyspace part goes through `keyspace()`, and source expressions get the D9
 * map-access rewrite. Source expressions are trusted (set by a team admin),
 * as in the chart renderer.
 */
import { quantile } from '@/couchbase/fn/quantile';
import { count, uniq } from '@/couchbase/fn/scalar';
import {
  rewriteMapSubscripts,
  rewriteSqlFragment,
} from '@/couchbase/mapAccess';
import { keyspace, quoteIdent, type SqlPP, sqlpp } from '@/couchbase/sqlpp';
import {
  SQLPP_DATE_FORMAT,
  type TimeFormat,
  tsMillisExpr,
} from '@/couchbase/time';
import {
  eventTimestampExpr,
  timestampColumnsFilter,
} from '@/couchbase/timestampColumns';
import {
  type FieldPolicy,
  getMapAccessMode,
  isFieldQueryAllowed,
  renderMapComprehensionSql,
} from '@/rbac/fieldPolicy';
import {
  isRestrictedSecurityContext,
  type SecurityContext,
} from '@/rbac/securityContext';
import { assertSqlExpressionFieldsAllowed } from '@/rbac/sqlClausePolicy';

export type TraceTable = {
  from: { databaseName: string; scopeName?: string; tableName: string };
  timestampValueExpression: string;
  timestampFormat?: TimeFormat;
};

type Window = { start: Date; end: Date };

const raw = (s: string) => ({ Raw: s });
const as = (alias: string) => raw(`AS ${quoteIdent(alias)}`);

function fromKeyspace(t: TraceTable, restricted = false) {
  const ks = keyspace({
    bucket: t.from.databaseName,
    scope: t.from.scopeName ?? 'default',
    collection: t.from.tableName,
  });
  return raw(restricted ? `${ks} AS d` : ks);
}

function rowWhereSuffix(sec?: SecurityContext): SqlPP {
  const pred = sec?.rowPredicate;
  if (pred && pred.statement.trim()) {
    return sqlpp`\n  AND (${pred})`;
  }
  return sqlpp``;
}

function projectedTextExpr(
  rawExpr: string | undefined,
  policy: FieldPolicy | undefined,
  fallback = "''",
): string {
  if (!rawExpr) return fallback;
  const rewritten = rewriteMapSubscripts(rawExpr);
  if (!policy || policy.unrestricted) return rewritten;
  try {
    assertSqlExpressionFieldsAllowed(rewritten, policy);
    return rewritten;
  } catch {
    return fallback;
  }
}

function projectedMapExpr(
  rawExpr: string | undefined,
  policy: FieldPolicy | undefined,
): SqlPP {
  if (!rawExpr) return sqlpp`${raw('{}')}`;
  const trimmed = rawExpr.trim();
  const rewritten = rewriteMapSubscripts(trimmed);
  if (!policy || policy.unrestricted) return sqlpp`${raw(rewritten)}`;
  const bareIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed) ? trimmed : null;
  if (bareIdent) {
    const mode = getMapAccessMode(policy, bareIdent);
    if (mode === 'none') return sqlpp`${raw('{}')}`;
    if (mode === 'full') return sqlpp`${raw(rewritten)}`;
    return (
      renderMapComprehensionSql(policy, bareIdent, 'd') ?? sqlpp`${raw('{}')}`
    );
  }
  return isFieldQueryAllowed(policy, trimmed)
    ? sqlpp`${raw(rewritten)}`
    : sqlpp`${raw('{}')}`;
}

/** A source expression as SQL++, or `fallback` when the source has none. */
function expr(e: string | undefined, fallback = "''"): string {
  return e ? rewriteMapSubscripts(e) : fallback;
}

function eventTs(t: TraceTable) {
  return eventTimestampExpr(t.timestampValueExpression);
}

/** Event time as a string, so rows sort and serialize like upstream. */
function eventTsText(t: TraceTable) {
  const ts = eventTs(t);
  return t.timestampFormat === 'epoch_millis'
    ? `MILLIS_TO_UTC(${ts}, ${JSON.stringify(SQLPP_DATE_FORMAT)})`
    : ts;
}

function withNamed(q: SqlPP, named: Record<string, unknown>): SqlPP {
  return {
    statement: q.statement.trim(),
    parameters: { ...q.parameters, ...named },
  };
}

/** Epoch-ms `firstSeen`/`lastSeen` of one trace in a window (NULL when absent). */
export function traceExtentQuery(
  args: {
    table: TraceTable;
    traceIdExpression: string;
    traceId: string;
    securityContext?: SecurityContext;
  } & Window,
): SqlPP {
  const restricted = isRestrictedSecurityContext(args.securityContext);
  const ms = tsMillisExpr(
    eventTs(args.table),
    args.table.timestampFormat ?? 'iso8601',
  );
  return withNamed(
    sqlpp`
SELECT MIN(${raw(ms)}) AS firstSeen, MAX(${raw(ms)}) AS lastSeen
FROM ${fromKeyspace(args.table, restricted)}
WHERE ${raw(expr(args.traceIdExpression))} = $tid
  AND ${timestampColumnsFilter(args.table, args.start, args.end)}${rowWhereSuffix(args.securityContext)}`,
    { tid: args.traceId },
  );
}

export type SpanExpressions = {
  traceId: string;
  spanId: string;
  parentSpanId: string;
  spanName: string;
  spanKind: string;
  duration: string;
  serviceName?: string;
  statusCode?: string;
  statusMessage?: string;
  attributes?: string;
};

/** Every span of one trace, oldest first, in the waterfall row shape. */
export function spanTreeQuery(
  args: {
    table: TraceTable;
    exprs: SpanExpressions;
    traceId: string;
    divisor: number;
    limit: number;
    securityContext?: SecurityContext;
  } & Window,
): SqlPP {
  const e = args.exprs;
  const restricted = isRestrictedSecurityContext(args.securityContext);
  const policy = args.securityContext?.fieldPolicy;
  const durExpr = projectedTextExpr(e.duration, policy, '0');
  return withNamed(
    sqlpp`
SELECT ${raw(expr(e.spanId))} ${as('spanId')},
  ${raw(expr(e.parentSpanId))} ${as('parentSpanId')},
  ${raw(projectedTextExpr(e.serviceName, policy))} ${as('serviceName')},
  ${raw(projectedTextExpr(e.spanName, policy))} ${as('spanName')},
  ${raw(projectedTextExpr(e.spanKind, policy))} ${as('spanKind')},
  ${raw(durExpr)} / $divisor ${as('durationMs')},
  ${raw(projectedTextExpr(e.statusCode, policy))} ${as('statusCode')},
  ${raw(projectedTextExpr(e.statusMessage, policy))} ${as('statusMessage')},
  ${raw(eventTsText(args.table))} ${as('timestamp')},
  ${projectedMapExpr(e.attributes, policy)} ${as('spanAttributes')}
FROM ${fromKeyspace(args.table, restricted)}
WHERE ${raw(expr(e.traceId))} = $tid
  AND ${timestampColumnsFilter(args.table, args.start, args.end)}${rowWhereSuffix(args.securityContext)}
ORDER BY ${raw(eventTs(args.table))} ASC
LIMIT $limit`,
    { tid: args.traceId, divisor: args.divisor, limit: args.limit },
  );
}

export type LogExpressions = {
  traceId?: string;
  spanId?: string;
  body?: string;
  severityText?: string;
  serviceName?: string;
};

/** Log rows that share one TraceId, oldest first. */
export function correlatedLogsQuery(
  args: {
    table: TraceTable;
    exprs: LogExpressions;
    traceId: string;
    limit: number;
    securityContext?: SecurityContext;
  } & Window,
): SqlPP {
  const e = args.exprs;
  const restricted = isRestrictedSecurityContext(args.securityContext);
  const policy = args.securityContext?.fieldPolicy;
  return withNamed(
    sqlpp`
SELECT ${raw(eventTsText(args.table))} ${as('timestamp')},
  ${raw(projectedTextExpr(e.severityText, policy))} ${as('severityText')},
  ${raw(projectedTextExpr(e.body, policy))} ${as('body')},
  ${raw(projectedTextExpr(e.serviceName, policy))} ${as('serviceName')},
  ${raw(expr(e.spanId))} ${as('spanId')}
FROM ${fromKeyspace(args.table, restricted)}
WHERE ${raw(expr(e.traceId, 'TraceId'))} = $tid
  AND ${timestampColumnsFilter(args.table, args.start, args.end)}${rowWhereSuffix(args.securityContext)}
ORDER BY ${raw(eventTs(args.table))} ASC
LIMIT $limit`,
    { tid: args.traceId, limit: args.limit },
  );
}

/**
 * Child operations ranked by total time across traces whose parent span
 * matches `parentFilter` (SQL, trusted as a where clause). Parent rows are
 * excluded so the totals measure their children.
 */
export function traceBreakdownQuery(args: {
  table: TraceTable;
  exprs: {
    traceId: string;
    serviceName?: string;
    spanName?: string;
    duration: string;
  };
  parentFilter: string;
  parentStart: Date;
  parentEnd: Date;
  childStart: Date;
  childEnd: Date;
  /** Parent duration floor, already in stored units. */
  minParentDurationStored?: number;
  divisor: number;
  maxParentTraces: number;
  topN: number;
  securityContext?: SecurityContext;
}): SqlPP {
  const t = args.table;
  const restricted = isRestrictedSecurityContext(args.securityContext);
  const policy = args.securityContext?.fieldPolicy;
  const traceId = expr(args.exprs.traceId);
  const service = expr(args.exprs.serviceName);
  const operation = expr(args.exprs.spanName);
  const duration = expr(args.exprs.duration);
  const filter = rewriteSqlFragment(args.parentFilter);
  if (restricted && policy && !policy.unrestricted) {
    for (const candidate of [service, operation, duration, filter]) {
      if (candidate && candidate !== "''") {
        assertSqlExpressionFieldsAllowed(candidate, policy);
      }
    }
  }
  const minDuration = args.minParentDurationStored != null;
  const pred = args.securityContext?.rowPredicate;
  const rlsSuffix =
    pred && pred.statement.trim() ? sqlpp`\n    AND (${pred})` : sqlpp``;
  return withNamed(
    sqlpp`
WITH parent_traces AS (
  SELECT DISTINCT RAW ${raw(traceId)}
  FROM ${fromKeyspace(t, restricted)}
  WHERE ${timestampColumnsFilter(t, args.parentStart, args.parentEnd)}
    AND (${raw(filter)})${raw(minDuration ? `\n    AND ${duration} >= $minParentDuration` : '')}${rlsSuffix}
  LIMIT $maxParentTraces
)
SELECT ${raw(service)} ${as('service')},
  ${raw(operation)} ${as('operation')},
  SUM(${raw(duration)}) / $divisor ${as('total_time_ms')},
  ${raw(count())} ${as('calls')},
  ${raw(uniq(traceId))} ${as('in_parents')},
  ${quantile(0.5, duration)} / $divisor ${as('p50_ms')},
  ${quantile(0.99, duration)} / $divisor ${as('p99_ms')}
FROM ${fromKeyspace(t, restricted)}
WHERE ${raw(traceId)} IN parent_traces
  AND ${timestampColumnsFilter(t, args.childStart, args.childEnd)}
  AND NOT (${raw(filter)})${rowWhereSuffix(args.securityContext)}
GROUP BY ${raw(service)}, ${raw(operation)}
ORDER BY ${raw(quoteIdent('total_time_ms'))} DESC
LIMIT $topN`,
    {
      divisor: args.divisor,
      maxParentTraces: args.maxParentTraces,
      topN: args.topN,
      ...(minDuration
        ? { minParentDuration: args.minParentDurationStored }
        : {}),
    },
  );
}
