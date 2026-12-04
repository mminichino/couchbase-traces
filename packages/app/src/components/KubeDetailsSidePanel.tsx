import * as React from 'react';
import { tcFromSource } from '@couchbase-traces/common-utils/dist/core/metadata';
import { convertDateRangeToGranularityString } from '@couchbase-traces/common-utils/dist/core/utils';
import {
  TLogSource,
  TMetricSource,
} from '@couchbase-traces/common-utils/dist/types';
import {
  Card,
  Drawer,
  Flex,
  Grid,
  SegmentedControl,
  Text,
} from '@mantine/core';

import { IsolatedChartSyncProvider } from '@/chartSync';
import {
  convertV1ChartConfigToV2,
  K8S_CPU_PERCENTAGE_NUMBER_FORMAT,
  K8S_MEM_NUMBER_FORMAT,
} from '@/ChartUtils';
import { Badge } from '@/components/Badge/Badge';
import DBSqlRowTableWithSideBar from '@/components/DBSqlRowTableWithSidebar';
import { DBTimeChart } from '@/components/DBTimeChart';
import { DrawerBody, DrawerHeader } from '@/components/DrawerUtils';
import { useGetKeyValues, useTableMetadata } from '@/hooks/useMetadata';
import { getEventBody } from '@/source';
import { useZIndex, ZIndexContext } from '@/zIndex';

import styles from '@styles/LogSidePanel.module.scss';

export const KUBE_SIDE_PANEL_CHART_HEIGHT = 300;

export const KubeDetailsProperty = React.memo(
  ({ label, value }: { label: string; value?: React.ReactNode }) => {
    if (!value) return null;
    return (
      <div className="pe-4">
        <Text size="xs" c="gray">
          {label}
        </Text>
        <Text size="sm">{value}</Text>
      </div>
    );
  },
);

export function useKubeMetricLastValues({
  metricSource,
  dateRange,
  series,
}: {
  metricSource?: TMetricSource;
  dateRange: [Date, Date];
  series: Array<{
    field: string;
    aggFn: 'last_value' | undefined;
    where: string;
    groupBy: string[];
  }>;
}) {
  return convertV1ChartConfigToV2(
    {
      series: series.map(s => ({
        table: 'metrics' as const,
        type: 'table' as const,
        ...s,
      })),
      dateRange,
      seriesReturnType: 'column',
    },
    { metric: metricSource },
  );
}

export function KubeReadyStatusProperty({ ready }: { ready: unknown }) {
  if (ready === undefined) return null;
  return (
    <KubeDetailsProperty
      label="Status"
      value={
        ready === 1 ? (
          <Badge text="Ready" state="success" />
        ) : (
          <Badge text="Not Ready" state="danger" />
        )
      }
    />
  );
}

export function useKubeEntityPanelQueries({
  logSource,
  metricSource,
  dateRange,
  resourceAttrField,
  entityName,
}: {
  logSource: TLogSource;
  metricSource?: TMetricSource;
  dateRange: [Date, Date];
  resourceAttrField: string;
  entityName: string;
}) {
  const metricsWhere = React.useMemo(
    () =>
      `${metricSource?.resourceAttributesExpression}.${resourceAttrField}:"${entityName}"`,
    [entityName, metricSource, resourceAttrField],
  );

  const { data: logsTableMetadata } = useTableMetadata(tcFromSource(logSource));

  const doesPrimaryOrSortingKeysContainServiceExpression = Boolean(
    logSource?.serviceNameExpression &&
      ((logsTableMetadata?.primary_key &&
        logsTableMetadata.primary_key.includes(
          logSource.serviceNameExpression,
        )) ||
        (logsTableMetadata?.sorting_key &&
          logsTableMetadata.sorting_key.includes(
            logSource.serviceNameExpression,
          ))),
  );

  const entityLogsWhere = `${logSource?.resourceAttributesExpression}.${resourceAttrField}:"${entityName}"`;

  const { data: logServiceNames } = useGetKeyValues(
    {
      chartConfig: {
        source: logSource.id,
        from: logSource.from,
        where: entityLogsWhere,
        whereLanguage: 'lucene',
        select: '',
        timestampValueExpression: logSource.timestampValueExpression ?? '',
        connection: logSource.connection,
        dateRange,
      },
      keys: [logSource.serviceNameExpression ?? ''],
      limit: 10,
      disableRowLimit: false,
    },
    {
      enabled:
        !!entityName &&
        !!logSource.serviceNameExpression &&
        doesPrimaryOrSortingKeysContainServiceExpression,
    },
  );

  // Craft where clause for logs when ServiceName is part of the primary/sorting key
  const logsWhere = React.useMemo(() => {
    if (
      logServiceNames &&
      logServiceNames[0].value.length > 0 &&
      doesPrimaryOrSortingKeysContainServiceExpression
    ) {
      const svs: string[] = logServiceNames[0].value;
      const key = logServiceNames[0].key;
      return `(${svs.map(sv => `${key}:"${sv}"`).join(' OR ')}) AND ${entityLogsWhere}`;
    }
    return entityLogsWhere;
  }, [
    doesPrimaryOrSortingKeysContainServiceExpression,
    entityLogsWhere,
    logServiceNames,
  ]);

  return { metricsWhere, logsWhere };
}

export function KubeEntityLogsCard({
  title,
  queryKeyPrefix,
  dateRange,
  logSource,
  where,
  includeContainerColumn = false,
}: {
  title: string;
  queryKeyPrefix: string;
  dateRange: [Date, Date];
  logSource: TLogSource;
  where: string;
  includeContainerColumn?: boolean;
}) {
  const [resultType, setResultType] = React.useState<'all' | 'error'>('all');
  const fullWhere = where + (resultType === 'error' ? ' Severity:err' : '');

  const config = React.useMemo(() => {
    const select = [
      {
        valueExpression: logSource.timestampValueExpression,
        alias: 'Timestamp',
      },
      {
        valueExpression: `${logSource.severityTextExpression}`,
        alias: 'Severity',
      },
      {
        valueExpression: `${logSource.serviceNameExpression}`,
        alias: 'Service',
      },
      ...(includeContainerColumn
        ? [
            {
              valueExpression: `${logSource.resourceAttributesExpression}['k8s.container.name']`,
              alias: 'Container',
            },
          ]
        : []),
      {
        valueExpression: `${getEventBody(logSource)}`,
        alias: 'Message',
      },
    ];

    if (includeContainerColumn) {
      return {
        from: logSource.from,
        where: fullWhere,
        whereLanguage: 'lucene' as const,
        timestampValueExpression: logSource.timestampValueExpression,
        implicitColumnExpression: logSource.implicitColumnExpression,
        bodyExpression: logSource.bodyExpression,
        useTextIndexForImplicitColumn: logSource.useTextIndexForImplicitColumn,
        connection: logSource.connection,
        select,
        orderBy: `${logSource.timestampValueExpression} DESC`,
        limit: { limit: 200, offset: 0 },
        dateRange,
      };
    }

    return {
      ...logSource,
      where: fullWhere,
      whereLanguage: 'lucene' as const,
      select,
      orderBy: [
        {
          valueExpression: logSource.timestampValueExpression,
          ordering: 'DESC' as const,
        },
      ],
      limit: { limit: 200, offset: 0 },
      dateRange,
    };
  }, [dateRange, fullWhere, includeContainerColumn, logSource]);

  return (
    <Card p="md">
      <Card.Section p="md" py="xs">
        <Flex justify="space-between" align="center">
          {title}
          <Flex gap="xs" align="center">
            <SegmentedControl
              size="xs"
              value={resultType}
              onChange={(value: string) => {
                if (value === 'all' || value === 'error') {
                  setResultType(value);
                }
              }}
              data={[
                { label: 'All', value: 'all' },
                { label: 'Errors', value: 'error' },
              ]}
            />
          </Flex>
        </Flex>
      </Card.Section>
      <Card.Section p="md" py="sm" h={KUBE_SIDE_PANEL_CHART_HEIGHT}>
        <DBSqlRowTableWithSideBar
          sourceId={logSource.id}
          config={config}
          isLive={false}
          queryKeyPrefix={queryKeyPrefix}
        />
      </Card.Section>
    </Card>
  );
}

export function KubePodResourceChartsRow({
  dateRange,
  metricSource,
  metricsWhere,
  cpuCardTestId,
  memCardTestId,
  memColTestId,
  memTitle = 'Memory Usage by Pod',
  showDisplaySwitcher,
}: {
  dateRange: [Date, Date];
  metricSource: TMetricSource;
  metricsWhere: string;
  cpuCardTestId: string;
  memCardTestId?: string;
  memColTestId?: string;
  memTitle?: string;
  showDisplaySwitcher?: boolean;
}) {
  const granularity = convertDateRangeToGranularityString(dateRange);
  return (
    <>
      <Grid.Col span={6}>
        <Card p="md" data-testid={cpuCardTestId}>
          <Card.Section p="md" py="sm" h={KUBE_SIDE_PANEL_CHART_HEIGHT}>
            <DBTimeChart
              title="CPU Usage by Pod"
              config={convertV1ChartConfigToV2(
                {
                  dateRange,
                  granularity,
                  seriesReturnType: 'column',
                  series: [
                    {
                      type: 'time',
                      groupBy: ['k8s.pod.name'],
                      where: metricsWhere,
                      table: 'metrics',
                      aggFn: 'avg',
                      field: 'k8s.pod.cpu.utilization - Gauge',
                      numberFormat: K8S_CPU_PERCENTAGE_NUMBER_FORMAT,
                    },
                  ],
                },
                { metric: metricSource },
              )}
              showDisplaySwitcher={showDisplaySwitcher}
            />
          </Card.Section>
        </Card>
      </Grid.Col>
      <Grid.Col span={6} data-testid={memColTestId}>
        <Card p="md" data-testid={memCardTestId}>
          <Card.Section p="md" py="sm" h={KUBE_SIDE_PANEL_CHART_HEIGHT}>
            <DBTimeChart
              title={memTitle}
              config={convertV1ChartConfigToV2(
                {
                  dateRange,
                  granularity,
                  seriesReturnType: 'column',
                  series: [
                    {
                      type: 'time',
                      groupBy: ['k8s.pod.name'],
                      where: metricsWhere,
                      table: 'metrics',
                      aggFn: 'avg',
                      field: 'k8s.pod.memory.usage - Gauge',
                      numberFormat: K8S_MEM_NUMBER_FORMAT,
                    },
                  ],
                },
                { metric: metricSource },
              )}
              showDisplaySwitcher={showDisplaySwitcher}
            />
          </Card.Section>
        </Card>
      </Grid.Col>
    </>
  );
}

export function KubeDetailsDrawer({
  entityName,
  onClose,
  zIndexOffset = 10,
  size = '80vw',
  fullHeightBody = false,
  panelTestId,
  afterBody,
  children,
}: {
  entityName: string;
  onClose: () => void;
  zIndexOffset?: number;
  size?: string;
  fullHeightBody?: boolean;
  panelTestId?: string;
  afterBody?: React.ReactNode;
  children: React.ReactNode;
}) {
  const contextZIndex = useZIndex();
  const drawerZIndex = contextZIndex + zIndexOffset;

  return (
    <Drawer
      opened={!!entityName}
      onClose={onClose}
      position="right"
      size={size}
      withCloseButton={false}
      zIndex={drawerZIndex}
      styles={{
        body: {
          padding: 0,
          ...(fullHeightBody ? { height: '100vh' } : {}),
        },
      }}
    >
      <ZIndexContext value={drawerZIndex}>
        <IsolatedChartSyncProvider>
          <div className={styles.panel} data-testid={panelTestId}>
            <DrawerHeader
              header={`Details for ${entityName}`}
              onClose={onClose}
            />
            <DrawerBody>
              <Grid>{children}</Grid>
            </DrawerBody>
            {afterBody}
          </div>
        </IsolatedChartSyncProvider>
      </ZIndexContext>
    </Drawer>
  );
}
