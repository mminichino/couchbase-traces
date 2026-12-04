import React, { useMemo } from 'react';
import { omit } from 'lodash';
import {
  BuilderChartConfigWithDateRange,
  BuilderChartConfigWithOptDateRange,
  TSource,
} from '@couchbase-traces/common-utils/dist/types';

import { buildMVDateRangeIndicator } from '@/ChartUtils';
import MVOptimizationIndicator from '@/components/MaterializedViews/MVOptimizationIndicator';
import { useQueriedChartConfig } from '@/hooks/useChartConfig';
import {
  MVOptimizationExplanationResult,
  useMVOptimizationExplanation,
} from '@/hooks/useMVOptimizationExplanation';

export function useOmittedGranularityChartQuery(
  config: BuilderChartConfigWithDateRange,
  queryKeyPrefix: string | undefined,
  enabled: boolean | undefined,
) {
  const queriedConfig = omit(config, ['granularity']);
  const query = useQueriedChartConfig(queriedConfig, {
    placeholderData: (prev: any) => prev,
    queryKey: [queryKeyPrefix, queriedConfig],
    enabled,
  });
  const { data: mvOptimizationData } =
    useMVOptimizationExplanation(queriedConfig);
  return { queriedConfig, mvOptimizationData, ...query };
}

export function useChartToolbarItems({
  toolbarPrefix,
  toolbarSuffix,
  source,
  showMVOptimizationIndicator,
  mvIndicatorKey,
  builderConfig,
  mvOptimizationData,
  originalDateRange,
}: {
  toolbarPrefix?: React.ReactNode[];
  toolbarSuffix?: React.ReactNode[];
  source: TSource | undefined;
  showMVOptimizationIndicator?: boolean;
  mvIndicatorKey: string;
  builderConfig: BuilderChartConfigWithOptDateRange | undefined;
  mvOptimizationData?: MVOptimizationExplanationResult;
  originalDateRange: [Date, Date];
}): React.ReactNode[] {
  return useMemo(() => {
    const items: React.ReactNode[] = [];
    if (toolbarPrefix && toolbarPrefix.length > 0) {
      items.push(...toolbarPrefix);
    }
    if (source && showMVOptimizationIndicator && builderConfig) {
      items.push(
        <MVOptimizationIndicator
          key={mvIndicatorKey}
          config={builderConfig}
          source={source}
          variant="icon"
        />,
      );
    }
    const dateRangeIndicator = buildMVDateRangeIndicator({
      mvOptimizationData,
      originalDateRange,
    });
    if (dateRangeIndicator) {
      items.push(dateRangeIndicator);
    }
    if (toolbarSuffix && toolbarSuffix.length > 0) {
      items.push(...toolbarSuffix);
    }
    return items;
  }, [
    toolbarPrefix,
    toolbarSuffix,
    source,
    showMVOptimizationIndicator,
    mvIndicatorKey,
    builderConfig,
    mvOptimizationData,
    originalDateRange,
  ]);
}
