import {
  FIXED_TIME_BUCKET_EXPR_ALIAS,
  isUsingGranularity,
  isUsingGroupBy,
  setChartSelectsAlias,
} from '@/core/chartConfig';
import {
  compileFormulaAst,
  type FormulaAst,
  validateFormula,
} from '@/core/formula';
import { GROUP_ALIAS } from '@/core/histogram';
import { CouchbaseUnsupportedError } from '@/couchbase/errors';
import {
  loadColumnsAndMapSet,
  validateBuilderClausesFieldSecurity,
} from '@/couchbase/render/fieldSecurity';
import {
  groupByItemName,
  groupByItems,
  groupByOutputRef,
} from '@/couchbase/render/groupBy';
import { couchbaseMetadataRef } from '@/couchbase/render/metadata';
import type { RenderSecurityOptions } from '@/couchbase/render/with';
import { disjointSqlParams, quoteIdent } from '@/couchbase/sqlpp';
import type {
  BuilderChartConfigWithOptDateRange,
  ChartConfigWithOptDateRange,
  QuerySettings,
} from '@/types';
import { MetricsDataType } from '@/types';

import { renderMultiSeriesOuterCouchbase } from './multiSeriesOuter';

const MULTI_SERIES_VALUE_ALIAS = '__cbt_value';
const MULTI_SERIES_IDX_ALIAS = '__cbt_series_idx';

function compileFormulaAstCouchbase(
  ast: FormulaAst,
  resolveSeriesRef: (index: number) => string,
): string {
  return compileFormulaAst(ast, resolveSeriesRef)
    .replace(/\bcoalesce\(/gi, 'IFNULL(')
    .replace(/\bnullif\(/gi, 'NULLIF(');
}

function isHistogramClassSelect(select: { metricType?: string }): boolean {
  return (
    select.metricType === MetricsDataType.Histogram ||
    select.metricType === MetricsDataType.ExponentialHistogram
  );
}

/**
 * NULL pads for a histogram branch, one per scalar group column. SQL++
 * UNION ALL merges rows by field name, so each pad takes its column's name
 * (upstream's positional `__cbt_group_pad_<n>`). A group expression with no
 * single name needs none: over a histogram row it evaluates to MISSING, and
 * the packed `group` keeps those rows apart anyway.
 */
function groupPads(groupExprs: string[]): string[] {
  return groupExprs.flatMap(ref => {
    if (/^`[^`]+`$/.test(ref)) return [`NULL AS ${ref}`];
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) {
      return [`NULL AS ${quoteIdent(ref)}`];
    }
    return [];
  });
}

type RenderChartFn = (
  config: ChartConfigWithOptDateRange,
  metadata: unknown,
  querySettings: QuerySettings | undefined,
  renderOptions?: RenderSecurityOptions,
) => Promise<{ sql: string; params: Record<string, unknown> }>;

/**
 * Multi-series metric charts: one branch per select (recurse through the
 * single-series path), UNION ALL, then pivot with MAX(CASE…) and formulas.
 */
export async function renderMultiSeriesMetricChartConfigCouchbase(
  rawChartConfig: BuilderChartConfigWithOptDateRange,
  metadata: unknown,
  querySettings: QuerySettings | undefined,
  renderChart: RenderChartFn,
  renderOptions?: RenderSecurityOptions,
): Promise<{ sql: string; params: Record<string, unknown>; dialect: 'sqlpp' }> {
  const chartConfig = setChartSelectsAlias(rawChartConfig);
  const select = chartConfig.select;
  if (!Array.isArray(select) || select.length === 0) {
    throw new CouchbaseUnsupportedError('metrics: multiSeries select');
  }

  const metaRef = couchbaseMetadataRef(metadata);
  if (
    renderOptions?.securityContext &&
    !renderOptions.securityContext.fieldPolicy.unrestricted
  ) {
    const firstTable =
      select[0]?.metricType && chartConfig.metricTables?.[select[0].metricType]
        ? chartConfig.metricTables[select[0].metricType]!
        : chartConfig.from.tableName;
    const { mapColumns } = await loadColumnsAndMapSet(
      {
        connection: chartConfig.connection,
        from: { ...chartConfig.from, tableName: firstTable },
      },
      metaRef,
    );
    validateBuilderClausesFieldSecurity(chartConfig, {
      metadata: metaRef,
      securityContext: renderOptions.securityContext,
      mapColumns,
    });
  }

  const formulas = chartConfig.formulas ?? [];
  const outputNames: string[] = [];
  const formulaColumns: { name: string; ast: FormulaAst }[] = [];
  {
    const seen = new Set<string>();
    const uniqueName = (base: string, columnIdx: number) => {
      const name = seen.has(base) ? `${base}__${columnIdx}` : base;
      seen.add(name);
      return name;
    };
    select.forEach((s, splitIdx) => {
      outputNames.push(uniqueName(s.alias ?? '', splitIdx));
    });
    formulas.forEach((f, formulaIdx) => {
      const parsed = validateFormula(f.expression, {
        seriesCount: select.length,
      });
      if (!parsed.ok) {
        throw new Error(
          `Invalid formula "${f.expression}": ${parsed.errors
            .map(e => e.message)
            .join('; ')}`,
        );
      }
      formulaColumns.push({
        name: uniqueName(f.alias || f.expression, select.length + formulaIdx),
        ast: parsed.ast,
      });
    });
  }

  const hasGranularity = isUsingGranularity(chartConfig);
  const includeGroupBy =
    isUsingGroupBy(chartConfig) && chartConfig.selectGroupBy !== false;
  const groupItems = includeGroupBy ? groupByItems(chartConfig) : [];
  const groupExprs = groupItems.map(groupByOutputRef);
  const anyHistogram = select.some(isHistogramClassSelect);
  // Scalar (gauge, sum) branches project each group column; histogram
  // branches pack them into `group`. Upstream keeps both in a mixed chart:
  // scalar branches pad `group` with [] and histogram branches pad each
  // scalar group column with NULL, so the two classes never share a key.
  const hasScalarGroups =
    includeGroupBy && select.some(s => !isHistogramClassSelect(s));
  const hasFormulas = formulaColumns.length > 0;
  const isRatio =
    !hasFormulas &&
    chartConfig.seriesReturnType === 'ratio' &&
    select.length === 2;

  const branches = disjointSqlParams(
    await Promise.all(
      select.map(async (s, splitIdx) => {
        // HAVING, ORDER BY and LIMIT apply to the joined result, not to each
        // series (renderMultiSeriesOuterCouchbase).
        const branchConfig: ChartConfigWithOptDateRange = {
          ...chartConfig,
          select: [{ ...s, alias: MULTI_SERIES_VALUE_ALIAS }],
          formulas: undefined,
          showOperandSeries: undefined,
          having: undefined,
          orderBy: undefined,
          limit: undefined,
        };
        const rendered = await renderChart(
          branchConfig,
          metadata,
          querySettings,
          renderOptions,
        );
        return {
          sql: rendered.sql,
          params: rendered.params,
          isHistogram: isHistogramClassSelect(s),
          splitIdx,
        };
      }),
    ),
  );

  const wrappers = branches.map(branch => {
    const cols: string[] = [
      `TONUMBER(${quoteIdent(MULTI_SERIES_VALUE_ALIAS)}) AS ${quoteIdent(MULTI_SERIES_VALUE_ALIAS)}`,
    ];
    if (hasGranularity) {
      cols.push(quoteIdent(FIXED_TIME_BUCKET_EXPR_ALIAS));
    }
    if (includeGroupBy) {
      if (branch.isHistogram) {
        if (hasScalarGroups) cols.push(...groupPads(groupExprs));
        cols.push(quoteIdent(GROUP_ALIAS));
      } else {
        cols.push(...groupExprs);
        if (anyHistogram) cols.push(`[] AS ${quoteIdent(GROUP_ALIAS)}`);
      }
    }
    cols.push(`${branch.splitIdx} AS ${quoteIdent(MULTI_SERIES_IDX_ALIAS)}`);
    return {
      // SQL++ requires an alias on every FROM subquery.
      sql: `SELECT ${cols.join(', ')} FROM (${branch.sql}) AS b${branch.splitIdx}`,
      params: branch.params,
    };
  });

  let unionSql = '';
  const params: Record<string, unknown> = {};
  wrappers.forEach((part, i) => {
    if (i > 0) unionSql += ' UNION ALL ';
    unionSql += `(${part.sql})`;
    Object.assign(params, part.params);
  });

  const valueExprFor = (splitIdx: number) =>
    `MAX(CASE WHEN ${quoteIdent(MULTI_SERIES_IDX_ALIAS)} = ${splitIdx} THEN ${quoteIdent(MULTI_SERIES_VALUE_ALIAS)} END)`;

  const projection: string[] = [];
  let ratioColumn: string | undefined;
  if (hasFormulas) {
    if (chartConfig.showOperandSeries !== false) {
      outputNames.forEach((outputName, splitIdx) => {
        projection.push(
          `${valueExprFor(splitIdx)} AS ${quoteIdent(outputName)}`,
        );
      });
    }
    formulaColumns.forEach(({ name, ast }) => {
      projection.push(
        `${compileFormulaAstCouchbase(ast, valueExprFor)} AS ${quoteIdent(name)}`,
      );
    });
  } else if (isRatio) {
    const numerator = `IFNULL(${valueExprFor(0)}, 0)`;
    // per_group: each row divides by its own denominator. share_of_total:
    // by the denominator total across the bucket's groups (upstream
    // `sum(…) OVER (PARTITION BY bucket)`), so grouped lines sum to the
    // ungrouped rate. SQL++ evaluates the window over the grouped rows; SUM
    // skips a group with no denominator.
    const denominator =
      chartConfig.ratioMode === 'share_of_total'
        ? `SUM(${valueExprFor(1)}) OVER (${
            hasGranularity
              ? `PARTITION BY ${quoteIdent(FIXED_TIME_BUCKET_EXPR_ALIAS)}`
              : ''
          })`
        : valueExprFor(1);
    ratioColumn = `${outputNames[0]}/${outputNames[1].replace(/__\d+$/, '')}`;
    projection.push(
      `(${numerator} / NULLIF(${denominator}, 0)) AS ${quoteIdent(ratioColumn)}`,
    );
  } else {
    outputNames.forEach((outputName, splitIdx) => {
      projection.push(`${valueExprFor(splitIdx)} AS ${quoteIdent(outputName)}`);
    });
  }

  const groupCols: string[] = [];
  if (hasGranularity) {
    projection.push(quoteIdent(FIXED_TIME_BUCKET_EXPR_ALIAS));
    groupCols.push(quoteIdent(FIXED_TIME_BUCKET_EXPR_ALIAS));
  }
  if (hasScalarGroups) {
    projection.push(...groupExprs);
    groupCols.push(...groupExprs);
  }
  if (includeGroupBy && anyHistogram) {
    projection.push(quoteIdent(GROUP_ALIAS));
    groupCols.push(quoteIdent(GROUP_ALIAS));
  }

  let sql = `SELECT ${projection.join(', ')} FROM (${unionSql}) AS multi`;
  if (groupCols.length > 0) {
    sql += ` GROUP BY ${groupCols.join(', ')}`;
  }

  const operandsProjected =
    !isRatio && !(hasFormulas && chartConfig.showOperandSeries === false);
  const outputColumns = [
    ...(operandsProjected ? outputNames : []),
    ...formulaColumns.map(f => f.name),
    ...(ratioColumn != null ? [ratioColumn] : []),
    ...(hasScalarGroups ? groupItems.map(groupByItemName) : []),
    ...(hasGranularity ? [FIXED_TIME_BUCKET_EXPR_ALIAS] : []),
  ];
  const rendered = await renderMultiSeriesOuterCouchbase({
    chartConfig,
    core: { statement: sql, parameters: params },
    outputColumns,
    groupItems,
    packedGroups: includeGroupBy && !hasScalarGroups,
    paddedGroups: hasScalarGroups && anyHistogram,
    hasGranularity,
    ctx: {
      metadata: metaRef,
      securityContext: renderOptions?.securityContext,
    },
  });

  return {
    sql: rendered.statement,
    params: rendered.parameters,
    dialect: 'sqlpp',
  };
}
