import * as React from 'react';
import { parseAsString, useQueryState } from 'nuqs';
import {
  TLogSource,
  TMetricSource,
} from '@couchbase-traces/common-utils/dist/types';
import { Box, Card, Grid, ScrollArea } from '@mantine/core';

import DBRowSidePanel from '@/components/DBRowSidePanel';
import { KubeTimeline, useV2LogBatch } from '@/components/KubeComponents';
import {
  KUBE_SIDE_PANEL_CHART_HEIGHT,
  KubeDetailsDrawer,
  KubeDetailsProperty,
  KubeEntityLogsCard,
  KubePodResourceChartsRow,
  useKubeEntityPanelQueries,
} from '@/components/KubeDetailsSidePanel';
import { WithClause } from '@/hooks/useRowWhere';

const POD_ATTR_FIELDS = [
  'k8s.node.name',
  'k8s.pod.name',
  'k8s.pod.uid',
  'k8s.namespace.name',
  'k8s.deployment.name',
] as const;

const PodDetails = ({
  dateRange,
  logSource,
  podName,
}: {
  dateRange: [Date, Date];
  logSource: TLogSource;
  podName: string;
}) => {
  const { data: logsData } = useV2LogBatch<
    Record<(typeof POD_ATTR_FIELDS)[number], string>
  >({
    where: `${logSource.resourceAttributesExpression}.k8s.pod.name:"${podName}"`,
    whereLanguage: 'lucene',
    limit: 1,
    dateRange,
    logSource,
    order: 'desc',
    extraSelects: POD_ATTR_FIELDS.map(alias => ({
      valueExpression: `${logSource.resourceAttributesExpression}['${alias}']`,
      alias,
    })),
  });

  if (logsData?.data?.[0] == null) {
    return null;
  }

  const properties = logsData.data[0] ?? {};
  if (Object.values(properties).every(v => !v)) {
    return null;
  }

  return (
    <Grid.Col span={12}>
      <div className="p-2 gap-2 d-flex flex-wrap">
        <KubeDetailsProperty label="Node" value={properties['k8s.node.name']} />
        <KubeDetailsProperty label="Pod" value={properties['k8s.pod.name']} />
        <KubeDetailsProperty
          label="Pod UID"
          value={properties['k8s.pod.uid']}
        />
        <KubeDetailsProperty
          label="Namespace"
          value={properties['k8s.namespace.name']}
        />
        <KubeDetailsProperty
          label="Deployment"
          value={properties['k8s.deployment.name']}
        />
      </div>
    </Grid.Col>
  );
};

function PodDetailsSidePanelInner({
  logSource,
  metricSource,
  dateRange,
  podName,
  setPodName,
}: {
  logSource: TLogSource;
  metricSource: TMetricSource;
  dateRange: [Date, Date];
  podName: string;
  setPodName: (value: string | null) => void;
}) {
  const [rowId, setRowId] = React.useState<string | null>(null);
  const [aliasWith] = React.useState<WithClause[]>([]);
  const handleCloseRowSidePanel = React.useCallback(() => {
    setRowId(null);
  }, []);

  const [nodeName] = useQueryState('nodeName', parseAsString);
  const [namespaceName] = useQueryState('namespaceName', parseAsString);
  const isNested = !!nodeName || !!namespaceName;

  const { metricsWhere, logsWhere } = useKubeEntityPanelQueries({
    logSource,
    metricSource,
    dateRange,
    resourceAttrField: 'k8s.pod.name',
    entityName: podName,
  });

  const handleClose = React.useCallback(() => {
    if (rowId) return;
    setPodName(null);
  }, [rowId, setPodName]);

  if (!podName) {
    return null;
  }

  return (
    <KubeDetailsDrawer
      entityName={podName}
      onClose={handleClose}
      zIndexOffset={10 + (isNested ? 100 : 0)}
      size={isNested ? '70vw' : '80vw'}
      fullHeightBody
      panelTestId="k8s-pod-details-panel"
      afterBody={
        rowId ? (
          <DBRowSidePanel
            source={logSource}
            rowId={rowId}
            aliasWith={aliasWith}
            onClose={handleCloseRowSidePanel}
          />
        ) : null
      }
    >
      <PodDetails
        dateRange={dateRange}
        logSource={logSource}
        podName={podName}
      />
      <KubePodResourceChartsRow
        dateRange={dateRange}
        metricSource={metricSource}
        metricsWhere={metricsWhere}
        cpuCardTestId="pod-details-cpu-usage-chart"
        memCardTestId="pod-details-memory-usage-chart"
        memTitle="Memory Usage"
        showDisplaySwitcher={false}
      />
      <Grid.Col span={12}>
        <Card p="md">
          <Card.Section p="md" py="xs">
            Latest Pod Events
          </Card.Section>
          <Card.Section>
            <ScrollArea
              viewportProps={{
                style: { maxHeight: KUBE_SIDE_PANEL_CHART_HEIGHT },
              }}
            >
              <Box p="md" py="sm">
                <KubeTimeline
                  logSource={logSource}
                  q={`\`k8s.pod.name\`:"${podName}"`}
                  dateRange={dateRange}
                />
              </Box>
            </ScrollArea>
          </Card.Section>
        </Card>
      </Grid.Col>
      <Grid.Col span={12}>
        <KubeEntityLogsCard
          title="Latest Pod Logs & Spans"
          queryKeyPrefix="k8s-dashboard-pod-logs"
          logSource={logSource}
          where={logsWhere}
          dateRange={dateRange}
          includeContainerColumn
        />
      </Grid.Col>
    </KubeDetailsDrawer>
  );
}

export default function PodDetailsSidePanel(props: {
  logSource: TLogSource;
  metricSource: TMetricSource;
  dateRange: [Date, Date];
}) {
  const [podName, setPodName] = useQueryState(
    'podName',
    parseAsString.withDefault(''),
  );

  return (
    <PodDetailsSidePanelInner
      {...props}
      key={podName || 'empty'}
      podName={podName}
      setPodName={setPodName}
    />
  );
}
