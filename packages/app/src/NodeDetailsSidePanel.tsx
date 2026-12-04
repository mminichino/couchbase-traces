import * as React from 'react';
import { parseAsString, useQueryState } from 'nuqs';
import {
  TLogSource,
  TMetricSource,
} from '@couchbase-traces/common-utils/dist/types';
import { Grid } from '@mantine/core';

import { convertV1ChartConfigToV2 } from '@/ChartUtils';
import {
  KubeDetailsDrawer,
  KubeDetailsProperty,
  KubeEntityLogsCard,
  KubePodResourceChartsRow,
  KubeReadyStatusProperty,
  useKubeEntityPanelQueries,
} from '@/components/KubeDetailsSidePanel';
import { useQueriedChartConfig } from '@/hooks/useChartConfig';
import { InfraPodsStatusTable } from '@/KubernetesDashboardPage';
import { formatUptime } from '@/utils';

const NodeDetails = ({
  name,
  dateRange,
  metricSource,
}: {
  name: string;
  dateRange: [Date, Date];
  metricSource: TMetricSource;
}) => {
  const where = `${metricSource.resourceAttributesExpression}.k8s.node.name:"${name}"`;
  const groupBy = ['k8s.node.name'];

  const { data } = useQueriedChartConfig(
    convertV1ChartConfigToV2(
      {
        series: [
          {
            table: 'metrics',
            field: 'k8s.node.condition_ready - Gauge',
            type: 'table',
            aggFn: 'last_value',
            where,
            groupBy,
          },
          {
            table: 'metrics',
            field: 'k8s.node.uptime - Sum',
            type: 'table',
            aggFn: undefined,
            where,
            groupBy,
          },
        ],
        dateRange,
        seriesReturnType: 'column',
      },
      { metric: metricSource },
    ),
  );

  const ready = data?.data?.[0]?.['last_value(k8s.node.condition_ready)'];
  const uptime = data?.data?.[0]?.['undefined(k8s.node.uptime)'];

  return (
    <Grid.Col span={12}>
      <div className="p-2 gap-2 d-flex flex-wrap">
        <KubeDetailsProperty label="Node" value={name} />
        <KubeReadyStatusProperty ready={ready} />
        {uptime && (
          <KubeDetailsProperty label="Uptime" value={formatUptime(uptime)} />
        )}
      </div>
    </Grid.Col>
  );
};

function NodeDetailsSidePanelInner({
  metricSource,
  logSource,
  dateRange,
  nodeName,
  setNodeName,
}: {
  metricSource: TMetricSource;
  logSource: TLogSource;
  dateRange: [Date, Date];
  nodeName: string;
  setNodeName: (value: string | null) => void;
}) {
  const { metricsWhere, logsWhere } = useKubeEntityPanelQueries({
    logSource,
    metricSource,
    dateRange,
    resourceAttrField: 'k8s.node.name',
    entityName: nodeName,
  });

  const handleClose = React.useCallback(() => {
    setNodeName(null);
  }, [setNodeName]);

  if (!nodeName) {
    return null;
  }

  return (
    <KubeDetailsDrawer
      entityName={nodeName}
      onClose={handleClose}
      panelTestId="k8s-node-details-panel"
    >
      <NodeDetails
        name={nodeName}
        dateRange={dateRange}
        metricSource={metricSource}
      />
      <KubePodResourceChartsRow
        dateRange={dateRange}
        metricSource={metricSource}
        metricsWhere={metricsWhere}
        cpuCardTestId="nodes-details-cpu-usage-chart"
        memColTestId="nodes-details-memory-usage-chart"
      />
      <Grid.Col span={12}>
        {metricSource && (
          <InfraPodsStatusTable
            metricSource={metricSource}
            dateRange={dateRange}
            where={metricsWhere}
          />
        )}
      </Grid.Col>
      <Grid.Col span={12}>
        {logSource && (
          <KubeEntityLogsCard
            title="Latest Node Logs & Spans"
            queryKeyPrefix="k8s-dashboard-node-logs"
            where={logsWhere}
            dateRange={dateRange}
            logSource={logSource}
          />
        )}
      </Grid.Col>
    </KubeDetailsDrawer>
  );
}

export default function NodeDetailsSidePanel(props: {
  metricSource: TMetricSource;
  logSource: TLogSource;
  dateRange: [Date, Date];
}) {
  const [nodeName, setNodeName] = useQueryState(
    'nodeName',
    parseAsString.withDefault(''),
  );

  return (
    <NodeDetailsSidePanelInner
      {...props}
      key={nodeName || 'empty'}
      nodeName={nodeName}
      setNodeName={setNodeName}
    />
  );
}
