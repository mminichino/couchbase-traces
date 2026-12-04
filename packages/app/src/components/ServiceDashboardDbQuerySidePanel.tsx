import { useMemo } from 'react';
import {
  DisplayType,
  type Filter,
} from '@couchbase-traces/common-utils/dist/types';
import { Grid } from '@mantine/core';

import { MS_NUMBER_FORMAT } from '@/ChartUtils';
import { ChartCard } from '@/components/charts/ChartCard';
import { DBTimeChart } from '@/components/DBTimeChart';
import {
  buildSidePanelSourceBaseConfig,
  ServiceDashboardSidePanelDrawer,
  ServiceThroughputChartCard,
  useServiceDashboardSidePanelState,
} from '@/components/ServiceDashboardSidePanelLayout';
import SlowestEventsTile from '@/components/ServiceDashboardSlowestEventsTile';
import { inList, makeDbStatementCondition } from '@/serviceDashboard';

export default function ServiceDashboardDbQuerySidePanel({
  sourceId,
  service,
  searchedTimeRange,
}: {
  sourceId?: string;
  service?: string;
  searchedTimeRange: [Date, Date];
}) {
  const {
    source,
    expressions,
    value: dbQuery,
    onClose,
  } = useServiceDashboardSidePanelState({
    sourceId,
    queryParam: 'dbquery',
  });

  const dbQueryFilters = useMemo(() => {
    if (!expressions || !dbQuery) {
      return [];
    }

    const filters: Filter[] = [
      {
        type: 'sql',
        condition: makeDbStatementCondition({
          expressions,
          statement: dbQuery,
        }),
      },
    ];
    if (service) {
      filters.push({
        type: 'sql',
        condition: inList(expressions.service, service),
      });
    }
    return filters;
  }, [dbQuery, expressions, service]);

  if (!dbQuery) {
    return null;
  }

  return (
    <ServiceDashboardSidePanelDrawer
      targetLabel={dbQuery}
      service={service}
      onClose={onClose}
    >
      <Grid.Col span={6}>
        <ChartCard style={{ height: 350 }}>
          {source && expressions && (
            <DBTimeChart
              title="Total Query Time"
              sourceId={sourceId}
              hiddenSeries={['total_duration_ns']}
              config={{
                ...buildSidePanelSourceBaseConfig(source),
                select: [
                  {
                    aggFn: 'sum',
                    valueExpression: expressions.duration,
                    alias: 'total_duration_ns',
                    aggCondition: '',
                  },
                  {
                    valueExpression: `total_duration_ns / ${expressions.durationDivisorForMillis}`,
                    alias: 'Total Query Time',
                  },
                ],
                displayType: DisplayType.Line,
                numberFormat: MS_NUMBER_FORMAT,
                filters: dbQueryFilters,
                dateRange: searchedTimeRange,
              }}
            />
          )}
        </ChartCard>
      </Grid.Col>
      <Grid.Col span={6}>
        <ServiceThroughputChartCard
          title="Query Throughput"
          source={expressions ? source : undefined}
          sourceId={sourceId}
          filters={dbQueryFilters}
          searchedTimeRange={searchedTimeRange}
        />
      </Grid.Col>
      <Grid.Col span={12}>
        {source && (
          <SlowestEventsTile
            title="Slowest 5% of Queries"
            source={source}
            dateRange={searchedTimeRange}
            extraFilters={dbQueryFilters}
          />
        )}
      </Grid.Col>
    </ServiceDashboardSidePanelDrawer>
  );
}
