import * as React from 'react';
import { pick } from 'lodash';
import { parseAsString, useQueryState } from 'nuqs';
import {
  DisplayType,
  type Filter,
  pickSampleWeightExpressionProps,
  SourceKind,
  TSource,
} from '@couchbase-traces/common-utils/dist/types';
import { Drawer, Grid, Text } from '@mantine/core';
import { IconServer } from '@tabler/icons-react';

import { IsolatedChartSyncProvider } from '@/chartSync';
import { INTEGER_NUMBER_FORMAT } from '@/ChartUtils';
import { ChartCard } from '@/components/charts/ChartCard';
import { DBTimeChart } from '@/components/DBTimeChart';
import { DrawerBody, DrawerHeader } from '@/components/DrawerUtils';
import { useServiceDashboardExpressions } from '@/serviceDashboard';
import { useSource } from '@/source';
import { useZIndex, ZIndexContext } from '@/zIndex';

import styles from '@/../styles/LogSidePanel.module.scss';

export function useServiceDashboardSidePanelState({
  sourceId,
  queryParam,
}: {
  sourceId?: string;
  queryParam: string;
}) {
  const { data: source } = useSource({
    id: sourceId,
    kinds: [SourceKind.Trace],
  });
  const { expressions } = useServiceDashboardExpressions({ source });
  const [value, setValue] = useQueryState(queryParam, parseAsString);
  const onClose = React.useCallback(() => {
    setValue(null);
  }, [setValue]);
  return { source, expressions, value, onClose };
}

export function buildSidePanelSourceBaseConfig(source: TSource) {
  return {
    source: source.id,
    ...pick(source, ['timestampValueExpression', 'connection', 'from']),
    ...pickSampleWeightExpressionProps(source),
    where: '',
    whereLanguage: 'sql' as const,
  };
}

export function ServiceThroughputChartCard({
  title,
  source,
  sourceId,
  filters,
  searchedTimeRange,
}: {
  title: string;
  source?: TSource;
  sourceId?: string;
  filters: Filter[];
  searchedTimeRange: [Date, Date];
}) {
  return (
    <ChartCard style={{ height: 350 }}>
      {source && (
        <DBTimeChart
          title={title}
          sourceId={sourceId ?? source.id}
          config={{
            ...buildSidePanelSourceBaseConfig(source),
            select: [
              {
                aggFn: 'count' as const,
                valueExpression: 'value',
                alias: 'Requests',
                aggCondition: '',
                aggConditionLanguage: 'sql',
              },
            ],
            displayType: DisplayType.Line,
            numberFormat: {
              ...INTEGER_NUMBER_FORMAT,
              unit: 'requests',
            },
            filters,
            dateRange: searchedTimeRange,
          }}
        />
      )}
    </ChartCard>
  );
}

export function ServiceDashboardSidePanelDrawer({
  targetLabel,
  service,
  onClose,
  children,
}: {
  targetLabel: string;
  service?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const contextZIndex = useZIndex();
  const drawerZIndex = contextZIndex + 10;

  return (
    <Drawer
      opened
      onClose={onClose}
      position="right"
      size="80vw"
      withCloseButton={false}
      zIndex={drawerZIndex}
      styles={{
        body: {
          padding: 0,
        },
      }}
    >
      <ZIndexContext value={drawerZIndex}>
        <IsolatedChartSyncProvider>
          <div className={styles.panel}>
            <DrawerHeader
              header={
                <>
                  Details for {targetLabel}
                  {service && (
                    <Text component="span" c="gray" fz="xs">
                      <IconServer size={14} className="ms-3 me-1" />
                      {service}
                    </Text>
                  )}
                </>
              }
              onClose={onClose}
            />
            <DrawerBody>
              <Grid grow={false} w="100%" maw="100%">
                {children}
              </Grid>
            </DrawerBody>
          </div>
        </IsolatedChartSyncProvider>
      </ZIndexContext>
    </Drawer>
  );
}
