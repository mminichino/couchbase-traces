import SqlString from 'sqlstring';
import type { TSource } from '@couchbase-traces/common-utils/dist/types';
import {
  Filter,
  isLogSource,
  isTraceSource,
  pickSampleWeightExpressionProps,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import { HARD_LINES_LIMIT } from '@/CBTMultiSeriesTimeChart';
import { MS_NUMBER_FORMAT } from '@/ChartUtils';
import { useConnectionKind } from '@/couchbase/connection';
import {
  elapsedMinutesExpr,
  SqlDialect,
  zipSeriesSqlpp,
} from '@/couchbase/dialectExpr';
import {
  getExpressions,
  useServiceDashboardExpressions,
} from '@/serviceDashboard';
import { useSource } from '@/source';

import { AppliedConfig } from './types';

export function useServiceDashboardTabSources(
  sourceId: string | null | undefined,
) {
  const { data: source } = useSource({
    id: sourceId ?? undefined,
    kinds: [SourceKind.Trace],
  });
  const dialect = useConnectionKind(source?.connection);
  const { expressions } = useServiceDashboardExpressions({ source });
  return { source, dialect, expressions };
}

export function buildZippedSeriesCte({
  dialect,
  connection,
  cteName,
  fromTable,
  groupColumn,
  valuesAlias,
  timestampValueExpression = '',
}: {
  dialect: SqlDialect;
  connection: string;
  cteName: string;
  fromTable: string;
  groupColumn: string;
  valuesAlias: string;
  timestampValueExpression?: string;
}) {
  if (dialect === 'couchbase') {
    return {
      name: cteName,
      sql: {
        sql: zipSeriesSqlpp({
          fromTable,
          groupColumn,
          valuesAlias,
        }),
        params: {},
      },
    };
  }
  return {
    name: cteName,
    isSubquery: true as const,
    chartConfig: {
      timestampValueExpression,
      connection,
      select: [
        { valueExpression: groupColumn },
        {
          valueExpression: `arrayJoin(arrayZip(${valuesAlias}, __cbt_time_buckets))`,
          alias: 'zipped',
        },
      ],
      from: {
        databaseName: '',
        tableName: fromTable,
      },
      where: '',
    },
  };
}

export function buildDurationPercentileSelects({
  expressions,
  p95Alias = 'p95_duration_ns',
  p50Alias = 'p50_duration_ns',
  roundDigits,
}: {
  expressions: ReturnType<typeof getExpressions>;
  p95Alias?: string;
  p50Alias?: string;
  roundDigits?: number;
}) {
  const toMsExpr = (nsAlias: string) => {
    const raw = `${nsAlias} / ${expressions.durationDivisorForMillis}`;
    return roundDigits != null ? `round(${raw}, ${roundDigits})` : raw;
  };
  return [
    {
      alias: p95Alias,
      aggFn: 'quantile' as const,
      level: 0.95 as const,
      valueExpression: expressions.duration,
      aggCondition: '',
    },
    {
      alias: 'P95',
      valueExpression: toMsExpr(p95Alias),
      numberFormat: MS_NUMBER_FORMAT,
    },
    {
      alias: p50Alias,
      aggFn: 'quantile' as const,
      level: 0.5 as const,
      valueExpression: expressions.duration,
      aggCondition: '',
    },
    {
      alias: 'Median',
      valueExpression: toMsExpr(p50Alias),
      numberFormat: MS_NUMBER_FORMAT,
    },
  ];
}

/** `count` per minute of the searched range (upstream `x / age('mi', …)`). */
export function perMinuteExpr(
  count: string,
  [start, end]: [Date, Date],
  dialect: SqlDialect,
): string {
  return `${count} / ${elapsedMinutesExpr(start, end, dialect)}`;
}

// Extract common chart config fields from a source.
// This avoids union type issues with lodash `pick` on discriminated unions.
export function pickSourceConfigFields(source: TSource) {
  return {
    timestampValueExpression: source.timestampValueExpression,
    connection: source.connection,
    from: source.from,
    ...(isLogSource(source) || isTraceSource(source)
      ? {
          implicitColumnExpression: source.implicitColumnExpression,
          useTextIndexForImplicitColumn: source.useTextIndexForImplicitColumn,
        }
      : {}),
    // Logs-only body fallback for bare-text Lucene search.
    ...(isLogSource(source) ? { bodyExpression: source.bodyExpression } : {}),
    ...pickSampleWeightExpressionProps(source),
  };
}

export const MAX_NUM_SERIES = HARD_LINES_LIMIT;

export function buildInFilterCondition(
  columnExpression: string,
  value: string,
): string {
  return SqlString.format('? IN (?)', [SqlString.raw(columnExpression), value]);
}

export function getScopedFilters({
  appliedConfig,
  expressions,
  includeIsSpanKindServer = true,
  includeNonEmptyEndpointFilter = false,
}: {
  appliedConfig: AppliedConfig;
  expressions: ReturnType<typeof getExpressions>;
  includeIsSpanKindServer?: boolean;
  includeNonEmptyEndpointFilter?: boolean;
}): Filter[] {
  const filters: Filter[] = [...(appliedConfig.additionalFilters || [])];
  // Database spans are of kind Client. To be cleaned up in HDX-1219
  if (includeIsSpanKindServer) {
    filters.push({
      type: 'sql',
      condition: expressions.isSpanKindServer,
    });
  }
  if (appliedConfig.service) {
    filters.push({
      type: 'sql',
      condition: buildInFilterCondition(
        expressions.service,
        appliedConfig.service,
      ),
    });
  }
  if (includeNonEmptyEndpointFilter) {
    filters.push({
      type: 'sql',
      condition: expressions.isEndpointNonEmpty,
    });
  }
  return filters;
}
