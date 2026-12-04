import { useCallback, useMemo, useState } from 'react';
import { convertDateRangeToGranularityString } from '@couchbase-traces/common-utils/dist/core/utils';
import {
  BuilderChartConfigWithDateRange,
  CteChartConfig,
  DisplayType,
  NumberFormat,
  TSource,
} from '@couchbase-traces/common-utils/dist/types';
import { Grid } from '@mantine/core';
import { IconFilter, IconTable } from '@tabler/icons-react';

import { INTEGER_NUMBER_FORMAT, MS_NUMBER_FORMAT } from '@/ChartUtils';
import { ChartCard } from '@/components/charts/ChartCard';
import DisplaySwitcher from '@/components/charts/DisplaySwitcher';
import DBListBarChart from '@/components/DBListBarChart';
import DBTableChart from '@/components/DBTableChart';
import { DBTimeChart } from '@/components/DBTimeChart';
import { getStoredLanguage } from '@/components/SearchInput/SearchWhereInput';
import {
  groupArrayExpr,
  SqlDialect,
  tupleElementExpr,
} from '@/couchbase/dialectExpr';
import { getExpressions } from '@/serviceDashboard';

import {
  buildDurationPercentileSelects,
  buildZippedSeriesCte,
  getScopedFilters,
  MAX_NUM_SERIES,
  perMinuteExpr,
  pickSourceConfigFields,
  useServiceDashboardTabSources,
} from './helpers';
import { AppliedConfig } from './types';

function buildDbTopQueriesSeriesConfig({
  source,
  expressions,
  appliedConfig,
  searchedTimeRange,
  dialect,
  baseCteName,
  topCteName,
  valuesSelect,
  valuesAlias,
  seriesDisplayAlias,
  numberFormat,
}: {
  source: TSource;
  expressions: ReturnType<typeof getExpressions>;
  appliedConfig: AppliedConfig;
  searchedTimeRange: [Date, Date];
  dialect: SqlDialect;
  baseCteName: string;
  topCteName: string;
  valuesSelect: CteChartConfig['select'];
  valuesAlias: string;
  seriesDisplayAlias: string;
  numberFormat: NumberFormat;
}): BuilderChartConfigWithDateRange {
  return {
    with: [
      {
        name: baseCteName,
        isSubquery: true,
        chartConfig: {
          ...pickSourceConfigFields(source),
          where: appliedConfig.where || '',
          whereLanguage:
            (appliedConfig.whereLanguage ?? getStoredLanguage()) || 'sql',
          select: [
            ...(Array.isArray(valuesSelect) ? valuesSelect : []),
            {
              alias: 'Statement',
              valueExpression: expressions.dbStatement,
            },
          ],
          groupBy: 'Statement',
          filters: [
            ...getScopedFilters({
              expressions,
              appliedConfig,
              includeIsSpanKindServer: false,
            }),
            { type: 'sql', condition: expressions.isDbSpan },
          ],
          dateRange: searchedTimeRange,
          granularity: convertDateRangeToGranularityString(searchedTimeRange),
        } as CteChartConfig,
      },
      {
        name: topCteName,
        isSubquery: true,
        chartConfig: {
          connection: source.connection,
          select: [
            { valueExpression: 'Statement' },
            {
              valueExpression: groupArrayExpr(valuesAlias, dialect),
              alias: valuesAlias,
            },
            {
              valueExpression: groupArrayExpr('__cbt_time_bucket', dialect),
              alias: '__cbt_time_buckets',
            },
          ],
          from: { databaseName: '', tableName: baseCteName },
          groupBy: 'Statement',
          where: '',
          orderBy: `max(${baseCteName}.${valuesAlias}) DESC`,
          limit: { limit: MAX_NUM_SERIES },
          timestampValueExpression: '',
        },
      },
      buildZippedSeriesCte({
        dialect,
        connection: source.connection,
        cteName: 'zipped_series',
        fromTable: topCteName,
        groupColumn: 'Statement',
        valuesAlias,
      }),
    ],
    select: [
      { valueExpression: 'Statement' },
      {
        valueExpression: tupleElementExpr('zipped', 1, dialect),
        alias: seriesDisplayAlias,
      },
      {
        valueExpression: tupleElementExpr('zipped', 2, dialect),
        alias: 'series_time_bucket',
      },
    ],
    from: { databaseName: '', tableName: 'zipped_series' },
    where: '',
    displayType: DisplayType.StackedBar,
    numberFormat,
    groupBy: 'Statement, zipped',
    dateRange: searchedTimeRange,
    timestampValueExpression: 'series_time_bucket',
    connection: source.connection,
    source: source.id,
  };
}

function DatabaseTab({
  searchedTimeRange,
  appliedConfig,
}: {
  searchedTimeRange: [Date, Date];
  appliedConfig: AppliedConfig;
}) {
  const { source, dialect, expressions } = useServiceDashboardTabSources(
    appliedConfig.source,
  );

  const [chartType, setChartType] = useState<'table' | 'list'>('list');

  const getRowSearchLink = useCallback((row: any) => {
    const searchParams = new URLSearchParams(window.location.search);
    searchParams.set('dbquery', `${row['Statement']}`);
    return window.location.pathname + '?' + searchParams.toString();
  }, []);

  const totalTimePerQueryConfig =
    useMemo<BuilderChartConfigWithDateRange | null>(() => {
      if (!source || !expressions) return null;
      return buildDbTopQueriesSeriesConfig({
        source,
        expressions,
        appliedConfig,
        searchedTimeRange,
        dialect,
        baseCteName: 'queries_by_total_time',
        topCteName: 'top_queries_by_total_time',
        valuesSelect: [
          {
            alias: 'total_query_time_ns',
            aggFn: 'sum',
            valueExpression: expressions.duration,
            aggCondition: '',
          },
          {
            alias: 'total_query_time_ms',
            valueExpression: `total_query_time_ns / ${expressions.durationDivisorForMillis}`,
          },
        ],
        valuesAlias: 'total_query_time_ms',
        seriesDisplayAlias: 'Total Query Time',
        numberFormat: MS_NUMBER_FORMAT,
      });
    }, [appliedConfig, expressions, searchedTimeRange, source, dialect]);

  const totalThroughputPerQueryConfig =
    useMemo<BuilderChartConfigWithDateRange | null>(() => {
      if (!source || !expressions) return null;
      return buildDbTopQueriesSeriesConfig({
        source,
        expressions,
        appliedConfig,
        searchedTimeRange,
        dialect,
        baseCteName: 'queries_by_total_count',
        topCteName: 'top_queries_by_total_count',
        valuesSelect: [
          {
            alias: 'total_query_count',
            aggFn: 'count',
            valueExpression: '',
            aggCondition: '',
          },
        ],
        valuesAlias: 'total_query_count',
        seriesDisplayAlias: 'Total Query Count',
        numberFormat: {
          ...INTEGER_NUMBER_FORMAT,
          unit: 'queries',
        },
      });
    }, [appliedConfig, expressions, searchedTimeRange, source, dialect]);

  const topQueriesConfig =
    useMemo<BuilderChartConfigWithDateRange | null>(() => {
      if (!source || !expressions) return null;
      return {
        source: source.id,
        ...pickSourceConfigFields(source),
        where: appliedConfig.where || '',
        whereLanguage:
          (appliedConfig.whereLanguage ?? getStoredLanguage()) || 'sql',
        dateRange: searchedTimeRange,
        groupBy: 'Statement',
        selectGroupBy: false,
        orderBy: '"Total" DESC',
        select: [
          {
            alias: 'Statement',
            valueExpression: expressions.dbStatement,
          },
          {
            alias: 'total_duration_ns',
            aggFn: 'sum',
            valueExpression: expressions.duration,
            aggCondition: '',
          },
          {
            alias: 'Total',
            valueExpression: `total_duration_ns / ${expressions.durationDivisorForMillis}`,
            numberFormat: MS_NUMBER_FORMAT,
          },
          {
            alias: 'total_queries',
            aggFn: 'count',
            valueExpression: '',
          },
          {
            alias: 'Queries/Min',
            valueExpression: perMinuteExpr(
              'total_queries',
              searchedTimeRange,
              dialect,
            ),
            numberFormat: INTEGER_NUMBER_FORMAT,
          },
          ...buildDurationPercentileSelects({ expressions }),
        ],
        filters: [
          ...getScopedFilters({
            appliedConfig,
            expressions,
            includeIsSpanKindServer: false,
          }),
          { type: 'sql', condition: expressions.isDbSpan },
        ],
        limit: { limit: 20 },
        numberFormat: INTEGER_NUMBER_FORMAT,
      };
    }, [appliedConfig, dialect, expressions, searchedTimeRange, source]);

  const topQueriesHiddenCols = [
    'total_duration_ns',
    'total_queries',
    'p95_duration_ns',
    'p50_duration_ns',
  ];

  const displaySwitcher = (
    <DisplaySwitcher
      key="display-switcher"
      value={chartType}
      onChange={setChartType}
      options={[
        {
          label: 'Show as List',
          icon: <IconFilter size={14} />,
          value: 'list',
        },
        {
          label: 'Show as Table',
          icon: <IconTable size={14} />,
          value: 'table',
        },
      ]}
    />
  );

  return (
    <Grid mt="md" grow={false} w="100%" maw="100%">
      <Grid.Col span={6}>
        <ChartCard style={{ height: 350 }}>
          {source && totalTimePerQueryConfig && (
            <DBTimeChart
              title="Total Time Consumed per Query"
              sourceId={source.id}
              config={totalTimePerQueryConfig}
              disableDrillDown
              disableQueryChunking
            />
          )}
        </ChartCard>
      </Grid.Col>
      <Grid.Col span={6}>
        <ChartCard style={{ height: 350 }}>
          {source && totalThroughputPerQueryConfig && (
            <DBTimeChart
              title="Throughput per Query"
              sourceId={source.id}
              config={totalThroughputPerQueryConfig}
              disableQueryChunking
              disableDrillDown
            />
          )}
        </ChartCard>
      </Grid.Col>
      <Grid.Col span={12}>
        <ChartCard style={{ height: 350, overflow: 'auto' }}>
          {topQueriesConfig &&
            (chartType === 'list' ? (
              <DBListBarChart
                title="Top 20 Most Time Consuming Queries"
                toolbarItems={[displaySwitcher]}
                groupColumn="Statement"
                valueColumn="Total"
                hoverCardPosition="top-start"
                getRowSearchLink={getRowSearchLink}
                hiddenSeries={topQueriesHiddenCols}
                config={topQueriesConfig}
              />
            ) : (
              <DBTableChart
                title="Top 20 Most Time Consuming Queries"
                toolbarSuffix={[displaySwitcher]}
                getRowSearchLink={getRowSearchLink}
                hiddenColumns={topQueriesHiddenCols}
                config={topQueriesConfig}
              />
            ))}
        </ChartCard>
      </Grid.Col>
    </Grid>
  );
}

export default DatabaseTab;
