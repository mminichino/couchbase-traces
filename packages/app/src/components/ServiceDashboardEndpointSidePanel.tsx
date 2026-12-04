import { useMemo } from 'react';
import { type Filter } from '@couchbase-traces/common-utils/dist/types';
import { Grid } from '@mantine/core';

import { ERROR_RATE_PERCENTAGE_NUMBER_FORMAT } from '@/ChartUtils';
import { ChartCard } from '@/components/charts/ChartCard';
import { DBTimeChart } from '@/components/DBTimeChart';
import ServiceDashboardEndpointPerformanceChart from '@/components/ServiceDashboardEndpointPerformanceChart';
import {
  buildSidePanelSourceBaseConfig,
  ServiceDashboardSidePanelDrawer,
  ServiceThroughputChartCard,
  useServiceDashboardSidePanelState,
} from '@/components/ServiceDashboardSidePanelLayout';
import SlowestEventsTile from '@/components/ServiceDashboardSlowestEventsTile';
import { EndpointLatencyChart } from '@/ServicesDashboardPage';

export default function ServiceDashboardEndpointSidePanel({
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
    value: endpoint,
    onClose,
  } = useServiceDashboardSidePanelState({
    sourceId,
    queryParam: 'endpoint',
  });

  const endpointFilters = useMemo(() => {
    if (!expressions) return [];

    const filters: Filter[] = [
      {
        type: 'sql',
        condition: `${expressions.endpoint} IN ('${endpoint}') AND ${expressions.isSpanKindServer}`,
      },
    ];
    if (service) {
      filters.push({
        type: 'sql',
        condition: `${expressions.service} IN ('${service}')`,
      });
    }
    return filters;
  }, [endpoint, service, expressions]);

  if (!endpoint || !source) {
    return null;
  }

  return (
    <ServiceDashboardSidePanelDrawer
      targetLabel={endpoint}
      service={service}
      onClose={onClose}
    >
      <Grid.Col span={6}>
        <ChartCard style={{ height: 350 }}>
          {source && expressions && (
            <DBTimeChart
              title="Request Error Rate"
              sourceId={source.id}
              hiddenSeries={['total_count', 'error_count']}
              config={{
                ...buildSidePanelSourceBaseConfig(source),
                select: [
                  {
                    valueExpression: '',
                    aggFn: 'count',
                    alias: 'error_count',
                    aggCondition: expressions.isError,
                    aggConditionLanguage: 'sql',
                  },
                  {
                    valueExpression: '',
                    aggFn: 'count',
                    alias: 'total_count',
                  },
                  {
                    valueExpression: 'error_count / total_count',
                    alias: 'Error Rate %',
                  },
                ],
                numberFormat: ERROR_RATE_PERCENTAGE_NUMBER_FORMAT,
                filters: endpointFilters,
                dateRange: searchedTimeRange,
              }}
              showDisplaySwitcher={false}
            />
          )}
        </ChartCard>
      </Grid.Col>
      <Grid.Col span={6}>
        <ServiceThroughputChartCard
          title="Request Throughput"
          source={expressions ? source : undefined}
          sourceId={source.id}
          filters={endpointFilters}
          searchedTimeRange={searchedTimeRange}
        />
      </Grid.Col>
      <Grid.Col span={6}>
        <ServiceDashboardEndpointPerformanceChart
          source={source}
          dateRange={searchedTimeRange}
          service={service}
          endpoint={endpoint}
        />
      </Grid.Col>
      <Grid.Col span={6}>
        <EndpointLatencyChart
          source={source}
          dateRange={searchedTimeRange}
          extraFilters={endpointFilters}
        />
      </Grid.Col>
      <Grid.Col span={12}>
        {expressions && (
          <SlowestEventsTile
            title="Slowest 5% of Transactions"
            source={source}
            dateRange={searchedTimeRange}
            extraFilters={endpointFilters}
          />
        )}
      </Grid.Col>
    </ServiceDashboardSidePanelDrawer>
  );
}
