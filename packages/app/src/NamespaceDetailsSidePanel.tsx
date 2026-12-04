import * as React from 'react';
import { parseAsString, useQueryState } from 'nuqs';
import {
  TLogSource,
  TMetricSource,
} from '@couchbase-traces/common-utils/dist/types';
import { Grid } from '@mantine/core';

import {
  KubeDetailsDrawer,
  KubeDetailsProperty,
  KubeEntityLogsCard,
  KubePodResourceChartsRow,
  KubeReadyStatusProperty,
  useKubeEntityPanelQueries,
  useKubeMetricLastValues,
} from '@/components/KubeDetailsSidePanel';
import { useQueriedChartConfig } from '@/hooks/useChartConfig';
import { InfraPodsStatusTable } from '@/KubernetesDashboardPage';

const NamespaceDetails = ({
  name,
  dateRange,
  metricSource,
}: {
  name: string;
  dateRange: [Date, Date];
  metricSource?: TMetricSource;
}) => {
  const where = `${metricSource?.resourceAttributesExpression}.k8s.namespace.name:"${name}"`;

  const { data } = useQueriedChartConfig(
    useKubeMetricLastValues({
      metricSource,
      dateRange,
      series: [
        {
          field: 'k8s.namespace.phase - Gauge',
          aggFn: 'last_value',
          where,
          groupBy: ['k8s.namespace.name'],
        },
      ],
    }),
  );

  const ready = data?.data?.[0]?.['last_value(k8s.namespace.phase)'];

  return (
    <Grid.Col span={12}>
      <div
        className="p-2 gap-2 d-flex flex-wrap"
        data-testid="k8s-namespace-details-panel"
      >
        <KubeDetailsProperty label="Namespace" value={name} />
        <KubeReadyStatusProperty ready={ready} />
      </div>
    </Grid.Col>
  );
};

function NamespaceDetailsSidePanelInner({
  metricSource,
  logSource,
  dateRange,
  namespaceName,
  setNamespaceName,
}: {
  metricSource: TMetricSource;
  logSource: TLogSource;
  dateRange: [Date, Date];
  namespaceName: string;
  setNamespaceName: (value: string | null) => void;
}) {
  const { metricsWhere, logsWhere } = useKubeEntityPanelQueries({
    logSource,
    metricSource,
    dateRange,
    resourceAttrField: 'k8s.namespace.name',
    entityName: namespaceName,
  });

  const handleClose = React.useCallback(() => {
    setNamespaceName(null);
  }, [setNamespaceName]);

  if (!namespaceName) {
    return null;
  }

  return (
    <KubeDetailsDrawer entityName={namespaceName} onClose={handleClose}>
      <NamespaceDetails
        name={namespaceName}
        dateRange={dateRange}
        metricSource={metricSource}
      />
      <KubePodResourceChartsRow
        dateRange={dateRange}
        metricSource={metricSource}
        metricsWhere={metricsWhere}
        cpuCardTestId="namespace-details-cpu-usage-chart"
        memCardTestId="namespace-details-memory-usage-chart"
      />
      <Grid.Col span={12}>
        {metricSource && (
          <InfraPodsStatusTable
            dateRange={dateRange}
            metricSource={metricSource}
            where={metricsWhere}
          />
        )}
      </Grid.Col>
      <Grid.Col span={12}>
        {logSource && (
          <KubeEntityLogsCard
            title="Latest Namespace Logs & Spans"
            queryKeyPrefix="k8s-dashboard-namespace-logs"
            where={logsWhere}
            dateRange={dateRange}
            logSource={logSource}
          />
        )}
      </Grid.Col>
    </KubeDetailsDrawer>
  );
}

export default function NamespaceDetailsSidePanel(props: {
  metricSource: TMetricSource;
  logSource: TLogSource;
  dateRange: [Date, Date];
}) {
  const [namespaceName, setNamespaceName] = useQueryState(
    'namespaceName',
    parseAsString.withDefault(''),
  );

  return (
    <NamespaceDetailsSidePanelInner
      {...props}
      key={namespaceName || 'empty'}
      namespaceName={namespaceName}
      setNamespaceName={setNamespaceName}
    />
  );
}
