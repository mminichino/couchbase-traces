import type { ChartConfigWithOptDateRangeEx } from '@/core/chartConfig';
import {
  hasMetricFormulas,
  isMetricChartConfig,
  isNonEmptyWhereExpr,
} from '@/core/chartConfig';
import { resolvePercentileAggFn } from '@/core/utils';
import {
  CouchbaseQueryError,
  CouchbaseUnsupportedError,
} from '@/couchbase/errors';
import { concatSqlPP, sqlpp } from '@/couchbase/sqlpp';
import { isBuilderChartConfig, isRawSqlChartConfig } from '@/guards';
import { isRestrictedSecurityContext } from '@/rbac/securityContext';
import { assertSqlExpressionFieldsAllowed } from '@/rbac/sqlClausePolicy';
import type {
  BuilderChartConfigWithOptDateRange,
  QuerySettings,
} from '@/types';
import { substituteChartConfigVariables } from '@/variables';

import {
  isStructuralCorrelationSqlWhere,
  loadColumnsAndMapSet,
  validateBuilderClausesFieldSecurity,
} from './fieldSecurity';
import { renderFromCouchbase, renderFromWithRowIdCouchbase } from './from';
import { renderHavingCouchbase } from './having';
import { renderLimitCouchbase } from './limit';
import { couchbaseMetadataRef } from './metadata';
import { renderMultiSeriesMetricChartConfigCouchbase } from './metrics/multiSeries';
import { translateMetricChartConfigCouchbase } from './metrics/translate';
import { renderOrderByCouchbase } from './orderBy';
import { renderRawSqlChartConfigCouchbase } from './rawSql';
import { parseRowIdWhere } from './rowId';
import {
  renderGroupByCouchbase,
  renderSelectCouchbase,
  renderTimeBucketPartsCouchbase,
} from './select';
import { renderSeriesLimitCteCouchbase } from './seriesLimit';
import { renderWhereCouchbase } from './where';
import {
  letAliasNames,
  renderLetCouchbase,
  type RenderSecurityOptions,
  renderWithCouchbase,
} from './with';

export type { RenderSecurityOptions };

export type SqlppQuery = {
  sql: string;
  params: Record<string, unknown>;
};

export async function renderChartConfigCouchbase(
  rawChartConfig: ChartConfigWithOptDateRangeEx,
  metadata: unknown,
  querySettings: QuerySettings | undefined,
  renderOptions?: RenderSecurityOptions,
): Promise<SqlppQuery> {
  const isRenderingRawSqlTemplate = rawChartConfig.isRenderingRawSqlTemplate;
  const securityContext = renderOptions?.securityContext;

  if (isRawSqlChartConfig(rawChartConfig)) {
    if (isRestrictedSecurityContext(securityContext)) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        'Raw SQL queries are not allowed on sources with row or field restrictions',
        rawChartConfig.sqlTemplate,
      );
    }
    return renderRawSqlChartConfigCouchbase(rawChartConfig, metadata);
  }
  if (!isBuilderChartConfig(rawChartConfig)) {
    const kind =
      'configType' in rawChartConfig
        ? String(rawChartConfig.configType)
        : 'chart';
    throw new CouchbaseUnsupportedError(`charts: unsupported ${kind}`);
  }

  const variableSubstituted = substituteChartConfigVariables(rawChartConfig);
  const substituted = Array.isArray(variableSubstituted.select)
    ? {
        ...variableSubstituted,
        select: variableSubstituted.select.map(resolvePercentileAggFn),
      }
    : variableSubstituted;

  const enforceUserSqlWhereLockout =
    isRestrictedSecurityContext(securityContext) &&
    renderOptions?.forbidUserSqlWhere !== false;
  if (enforceUserSqlWhereLockout) {
    if (
      isNonEmptyWhereExpr(substituted.where) &&
      (substituted.whereLanguage ?? 'sql') === 'sql' &&
      !isStructuralCorrelationSqlWhere(substituted.where, securityContext!)
    ) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        'SQL filter mode is not allowed on sources with row or field restrictions',
        substituted.where,
      );
    }
    for (const f of substituted.filters ?? []) {
      if (f.type === 'sql' && isNonEmptyWhereExpr(f.condition)) {
        assertSqlExpressionFieldsAllowed(
          f.condition,
          securityContext!.fieldPolicy,
        );
      }
    }
  }

  if (
    isMetricChartConfig(substituted) &&
    Array.isArray(substituted.select) &&
    (substituted.select.length > 1 ||
      (substituted.select.length === 1 && hasMetricFormulas(substituted)))
  ) {
    return renderMultiSeriesMetricChartConfigCouchbase(
      substituted,
      metadata,
      querySettings,
      renderChartConfigCouchbase,
      renderOptions,
    );
  }

  const translated = isMetricChartConfig(substituted)
    ? await translateMetricChartConfigCouchbase(substituted, metadata)
    : substituted;

  const chartConfig: BuilderChartConfigWithOptDateRange & {
    isRenderingRawSqlTemplate?: boolean;
  } = {
    ...translated,
    isRenderingRawSqlTemplate,
  };

  const metaRef = couchbaseMetadataRef(metadata);
  const mapColumns =
    securityContext && !securityContext.fieldPolicy.unrestricted
      ? (await loadColumnsAndMapSet(chartConfig, metaRef)).mapColumns
      : undefined;

  // Validate LET aliases BEFORE trusting their names in downstream clauses.
  const letClause = renderLetCouchbase(chartConfig, {
    securityContext,
    mapColumns,
  });
  const allowedAliases = new Set<string>(letAliasNames(chartConfig));

  const ctx = {
    metadata: metaRef,
    timeBucket: renderTimeBucketPartsCouchbase(chartConfig),
    securityContext,
    mapColumns,
    allowedAliases,
    forbidUserSqlWhere: isMetricChartConfig(substituted)
      ? false
      : (renderOptions?.forbidUserSqlWhere ??
        isRestrictedSecurityContext(securityContext)),
  };

  validateBuilderClausesFieldSecurity(chartConfig, ctx);

  const withClause = await renderWithCouchbase(
    chartConfig,
    metadata,
    querySettings,
    renderChartConfigCouchbase,
    renderOptions,
  );
  const select = await renderSelectCouchbase(chartConfig, ctx);
  const pureRowId =
    (chartConfig.whereLanguage ?? 'sql') === 'sql' &&
    isNonEmptyWhereExpr(chartConfig.where)
      ? parseRowIdWhere(chartConfig.where ?? '')
      : undefined;
  const fromTerm =
    pureRowId != null
      ? renderFromWithRowIdCouchbase(chartConfig, pureRowId)
      : renderFromCouchbase(chartConfig);
  const from = letClause ? sqlpp`${fromTerm} LET ${letClause}` : fromTerm;
  let where =
    pureRowId != null
      ? await renderWhereCouchbase(
          { ...chartConfig, where: '', whereLanguage: 'sql' },
          ctx,
        )
      : await renderWhereCouchbase(chartConfig, ctx);
  const groupBy = await renderGroupByCouchbase(chartConfig, ctx);
  const having = await renderHavingCouchbase(chartConfig, ctx);
  const orderBy = renderOrderByCouchbase(chartConfig, ctx);
  const limit = renderLimitCouchbase(chartConfig);

  const seriesCap = await renderSeriesLimitCteCouchbase(chartConfig, metadata, {
    from,
    where,
    groupBy,
  });

  let withSql = withClause;
  if (seriesCap) {
    withSql = withSql
      ? concatSqlPP(', ', withSql, seriesCap.cte)
      : seriesCap.cte;
    where = where
      ? concatSqlPP(' AND ', where, seriesCap.predicate)
      : seriesCap.predicate;
  }

  const head = withSql?.statement ? sqlpp`WITH ${withSql}` : sqlpp``;
  const statement = sqlpp`${head} SELECT ${select} ${from}${
    where?.statement ? sqlpp` WHERE ${where}` : sqlpp``
  }${groupBy?.statement ? sqlpp` GROUP BY ${groupBy}` : sqlpp``}${
    having?.statement ? sqlpp` HAVING ${having}` : sqlpp``
  }${orderBy?.statement ? sqlpp` ORDER BY ${orderBy}` : sqlpp``}${
    limit?.statement ? sqlpp` ${limit}` : sqlpp``
  }`;

  return {
    sql: statement.statement,
    params: statement.parameters,
  };
}

export { getStableSampleExpressionCouchbase } from './eventDeltas';
export {
  parseRowIdWhere,
  ROW_ID_ALIAS,
  rowIdSelect,
  rowIdUseKeys,
  rowIdWhere,
  rowIdWhereLiteral,
} from './rowId';
