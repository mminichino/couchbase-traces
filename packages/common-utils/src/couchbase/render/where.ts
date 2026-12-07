import { isNonEmptyWhereExpr } from '@/core/chartConfig';
import {
  CouchbaseQueryError,
  CouchbaseUnsupportedError,
} from '@/couchbase/errors';
import {
  rewriteMapSubscripts,
  rewriteSqlFragment,
} from '@/couchbase/mapAccess';
import type { SerializerMetadata } from '@/couchbase/serializer';
import { CouchbaseSearchBuilder } from '@/couchbase/serializer';
import { type SqlPP, sqlpp } from '@/couchbase/sqlpp';
import { timeRangePredicate, toIso30 } from '@/couchbase/time';
import {
  isRestrictedSecurityContext,
  type SecurityContext,
} from '@/rbac/securityContext';
import { assertSqlExpressionFieldsAllowed } from '@/rbac/sqlClausePolicy';
import type {
  BuilderChartConfigWithOptDateRange,
  Filter,
  SqlAstFilter,
} from '@/types';

import { isStructuralCorrelationSqlWhere } from './fieldSecurity';
import { getFirstTimestampColumn, timestampFormatOf } from './select';
import { letAliasNames } from './with';

const ALIAS = 'd';

export type RenderFilterContext = {
  metadata: SerializerMetadata;
  timeBucket?: { expr: SqlPP; aliased: SqlPP };
  securityContext?: SecurityContext;
  mapColumns?: ReadonlySet<string>;
  allowedAliases?: ReadonlySet<string>;
  forbidUserSqlWhere?: boolean;
};

function joinAnd(parts: SqlPP[]): SqlPP | undefined {
  if (parts.length === 0) return undefined;
  return parts
    .slice(1)
    .reduce((acc, part) => sqlpp`${acc} AND ${part}`, parts[0]);
}

function joinOr(parts: SqlPP[]): SqlPP | undefined {
  if (parts.length === 0) return undefined;
  return parts
    .slice(1)
    .reduce((acc, part) => sqlpp`${acc} OR ${part}`, parts[0]);
}

export function renderSqlAstFilterCouchbase(filter: SqlAstFilter): SqlPP {
  return sqlpp`(${{ Raw: rewriteMapSubscripts(filter.left) }} ${{ Raw: filter.operator }} ${{ Raw: rewriteMapSubscripts(filter.right) }})`;
}

export async function compileWhereExpressionCouchbase({
  condition,
  language,
  chartConfig,
  ctx,
}: {
  condition: string;
  language: string | undefined;
  chartConfig: BuilderChartConfigWithOptDateRange;
  ctx: RenderFilterContext;
}): Promise<SqlPP> {
  if (!condition.trim()) return sqlpp``;
  if (language === 'promql')
    throw new CouchbaseUnsupportedError('charts: promql');
  if (language === 'sql') {
    if (isRestrictedSecurityContext(ctx.securityContext)) {
      assertSqlExpressionFieldsAllowed(
        condition,
        ctx.securityContext!.fieldPolicy,
        {
          mapColumns: ctx.mapColumns,
          allowedAliases: ctx.allowedAliases,
        },
      );
    }
    // SQL++ needs `IN ['a']`; keep `IN (SELECT …)` intact.
    return sqlpp`(${{ Raw: rewriteSqlFragment(condition) }})`;
  }
  const from = chartConfig.from;
  const scope = from.scopeName ?? 'default';
  return new CouchbaseSearchBuilder(condition, {
    metadata: ctx.metadata,
    tc: {
      connectionId: chartConfig.connection,
      databaseName: from.databaseName,
      scopeName: scope,
      tableName: from.tableName,
    },
    alias: ALIAS,
    letAliases: letAliasNames(chartConfig),
    implicitColumnExpression: chartConfig.implicitColumnExpression,
    bodyExpression: chartConfig.bodyExpression,
    searchIndexName:
      'searchIndexName' in chartConfig
        ? String(chartConfig.searchIndexName ?? '')
        : undefined,
    timeRange:
      chartConfig.dateRange != null && chartConfig.timestampValueExpression
        ? {
            from: toIso30(chartConfig.dateRange[0]),
            to: toIso30(chartConfig.dateRange[1]),
            field: `${ALIAS}.${getFirstTimestampColumn(chartConfig)}`,
          }
        : undefined,
    fieldPolicy: ctx.securityContext?.fieldPolicy,
  }).build();
}

async function compileFilter(
  condition: string | undefined,
  language: string | undefined,
  chartConfig: BuilderChartConfigWithOptDateRange,
  ctx: RenderFilterContext,
): Promise<SqlPP> {
  if (!condition?.trim()) return sqlpp``;
  return compileWhereExpressionCouchbase({
    condition,
    language,
    chartConfig,
    ctx,
  });
}

function timeFilterForConfig(
  chartConfig: BuilderChartConfigWithOptDateRange & {
    isRenderingRawSqlTemplate?: boolean;
  },
): SqlPP | undefined {
  if (chartConfig.dateRange == null || !chartConfig.timestampValueExpression) {
    return undefined;
  }
  const tsCol = getFirstTimestampColumn(chartConfig);
  const tsExpr = `${ALIAS}.${tsCol}`;
  // Both ends default to inclusive, as upstream renderWhere's
  // `dateRangeStartInclusive ?? true` / `dateRangeEndInclusive ?? true` (D26).
  if (chartConfig.isRenderingRawSqlTemplate) {
    const startOp = chartConfig.dateRangeStartInclusive !== false ? '>=' : '>';
    const endOp = chartConfig.dateRangeEndInclusive !== false ? '<=' : '<';
    return sqlpp`${{ Raw: `${tsExpr} ${startOp} $__fromTime_ms AND ${tsExpr} ${endOp} $__toTime_ms` }}`;
  }
  const format = timestampFormatOf(chartConfig);
  return timeRangePredicate(
    tsExpr,
    format,
    chartConfig.dateRange[0],
    chartConfig.dateRange[1],
    {
      inclusiveStart: chartConfig.dateRangeStartInclusive !== false,
      inclusiveEnd: chartConfig.dateRangeEndInclusive !== false,
    },
  );
}

export async function renderWhereCouchbase(
  chartConfig: BuilderChartConfigWithOptDateRange & {
    isRenderingRawSqlTemplate?: boolean;
  },
  ctx: RenderFilterContext,
): Promise<SqlPP | undefined> {
  const parts: SqlPP[] = [];
  const timePart = timeFilterForConfig(chartConfig);
  if (timePart) parts.push(timePart);

  const aggConditionsInWhere =
    typeof chartConfig.select !== 'string' &&
    Array.isArray(chartConfig.select) &&
    chartConfig.select.every(select =>
      isNonEmptyWhereExpr(select.aggCondition),
    );

  if (isNonEmptyWhereExpr(chartConfig.where)) {
    const whereLang = chartConfig.whereLanguage ?? 'sql';
    if (
      whereLang === 'sql' &&
      ctx.forbidUserSqlWhere &&
      isRestrictedSecurityContext(ctx.securityContext) &&
      !isStructuralCorrelationSqlWhere(chartConfig.where, ctx.securityContext!)
    ) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        'SQL filter mode is not allowed on sources with row or field restrictions',
        chartConfig.where,
      );
    }
    // Upstream renderWhere: `whereLanguage ?? 'sql'` (D28). An unset
    // aggConditionLanguage is left alone: upstream reads it as Lucene in the
    // -If copy and SQL here, and this port keeps both copies Lucene.
    const compiled = await compileFilter(
      chartConfig.where,
      whereLang,
      chartConfig,
      ctx,
    );
    if (compiled.statement.trim()) parts.push(compiled);
  }

  if (aggConditionsInWhere && Array.isArray(chartConfig.select)) {
    const orParts: SqlPP[] = [];
    for (const select of chartConfig.select) {
      if (isNonEmptyWhereExpr(select.aggCondition)) {
        const compiled = await compileFilter(
          select.aggCondition,
          select.aggConditionLanguage,
          chartConfig,
          ctx,
        );
        if (compiled.statement.trim()) orParts.push(compiled);
      }
    }
    const orExpr = joinOr(orParts);
    if (orExpr) parts.push(sqlpp`(${orExpr})`);
  }

  if (chartConfig.isRenderingRawSqlTemplate) {
    // Editable templates apply dashboard filters through $__filters rather than
    // inlining the current selection.
    parts.push(sqlpp`${{ Raw: '$__filters' }}`);
    return withRowPredicate(parts, ctx);
  }

  const filterParts: SqlPP[] = [];
  for (const filter of chartConfig.filters ?? []) {
    if (filter.type === 'sql_ast') {
      if (isRestrictedSecurityContext(ctx.securityContext)) {
        assertSqlExpressionFieldsAllowed(
          filter.left,
          ctx.securityContext!.fieldPolicy,
          { mapColumns: ctx.mapColumns, allowedAliases: ctx.allowedAliases },
        );
        assertSqlExpressionFieldsAllowed(
          filter.right,
          ctx.securityContext!.fieldPolicy,
          { mapColumns: ctx.mapColumns, allowedAliases: ctx.allowedAliases },
        );
      }
      filterParts.push(renderSqlAstFilterCouchbase(filter));
    } else if (filter.type === 'lucene' || filter.type === 'sql') {
      const compiled = await compileFilter(
        filter.condition,
        filter.type,
        chartConfig,
        ctx,
      );
      if (compiled.statement.trim()) filterParts.push(compiled);
    } else {
      throw new Error(`Unknown filter type: ${(filter as Filter).type}`);
    }
  }

  const combinedFilters =
    chartConfig.filtersLogicalOperator === 'OR'
      ? joinOr(filterParts)
      : joinAnd(filterParts);
  if (combinedFilters) {
    parts.push(sqlpp`(${combinedFilters})`);
  }

  return withRowPredicate(parts, ctx);
}

/**
 * `(rowPredicate) AND (rest)`: the security predicate is rendered separately
 * from every caller-supplied fragment, and the fragments are grouped as one
 * parenthesised unit, so no fragment can reorder or short-circuit the
 * predicate (defence in depth behind the structural fragment check).
 */
function withRowPredicate(
  parts: SqlPP[],
  ctx: RenderFilterContext,
): SqlPP | undefined {
  const rest = joinAnd(parts);
  const predicate = ctx.securityContext?.rowPredicate;
  if (!predicate) return rest;
  if (!rest) return sqlpp`(${predicate})`;
  return sqlpp`(${predicate}) AND (${rest})`;
}
