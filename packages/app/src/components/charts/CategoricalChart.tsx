import { useMemo } from 'react';
import { hasNonEmptyOrderBy } from '@couchbase-traces/common-utils/dist/core/utils';
import { isBuilderChartConfig } from '@couchbase-traces/common-utils/dist/guards';
import { ChartConfigWithOptTimestamp } from '@couchbase-traces/common-utils/dist/types';

import {
  convertToCategoricalChartConfig,
  formatResponseForCategoricalChart,
} from '@/ChartUtils';
import { useQueriedChartConfig } from '@/hooks/useChartConfig';
import { useMVOptimizationExplanation } from '@/hooks/useMVOptimizationExplanation';
import { useSingleSeriesNumberFormat, useSource } from '@/source';
import { getColorProps } from '@/utils';
import { stripClientSideConfigFields } from '@/utils/chartConfig';

import { ChartErrorStateVariant } from './ChartErrorState';
import { useChartToolbarItems } from './useChartToolbarItems';

/** Props shared by every categorical (pie/bar) chart */
export interface CategoricalChartProps {
  config: ChartConfigWithOptTimestamp;
  title?: React.ReactNode;
  enabled?: boolean;
  queryKeyPrefix?: string;
  showMVOptimizationIndicator?: boolean;
  toolbarPrefix?: React.ReactNode[];
  toolbarSuffix?: React.ReactNode[];
  errorVariant?: ChartErrorStateVariant;
}

/**
 * Runs the categorical chart query and derives everything both pie and bar
 * charts need.
 */
export function useCategoricalChart({
  config,
  enabled = true,
  queryKeyPrefix,
  showMVOptimizationIndicator = true,
  toolbarPrefix,
  toolbarSuffix,
}: CategoricalChartProps) {
  const { data: source } = useSource({ id: config.source });

  const queriedConfig = useMemo(() => {
    if (isBuilderChartConfig(config)) {
      return convertToCategoricalChartConfig(config);
    }
    return config;
  }, [config]);

  const resolvedNumberFormat = useSingleSeriesNumberFormat(queriedConfig);

  const builderQueriedConfig = isBuilderChartConfig(queriedConfig)
    ? queriedConfig
    : undefined;
  const { data: mvOptimizationData } =
    useMVOptimizationExplanation(builderQueriedConfig);

  const { data, isLoading, isError, error, isPlaceholderData } =
    useQueriedChartConfig(queriedConfig, {
      placeholderData: (prev: any) => prev,
      queryKey: [queryKeyPrefix, stripClientSideConfigFields(queriedConfig)],
      enabled,
    });

  const toolbarItems = useChartToolbarItems({
    toolbarPrefix,
    toolbarSuffix,
    source,
    showMVOptimizationIndicator,
    mvIndicatorKey: 'db-categorical-chart-mv-indicator',
    builderConfig: builderQueriedConfig,
    mvOptimizationData,
    originalDateRange: queriedConfig.dateRange,
  });

  const [chartData, responseFormatError] = useMemo<
    [ReturnType<typeof formatResponseForCategoricalChart>, Error | null]
  >(() => {
    if (!data) return [[], null];
    try {
      const hasOrderBy =
        isBuilderChartConfig(queriedConfig) &&
        hasNonEmptyOrderBy(queriedConfig.orderBy);

      // Builder charts apply seriesLimit as a SQL LIMIT. Prometheus returns
      // every series, so a PromQL limit trims the largest-first rows here.
      const rawLimit = queriedConfig.seriesLimit;
      const maxGroups = rawLimit != null && rawLimit > 0 ? rawLimit : undefined;

      return [
        formatResponseForCategoricalChart(
          data,
          getColorProps,
          !hasOrderBy,
          maxGroups,
        ),
        null,
      ];
    } catch (error) {
      return [[], error instanceof Error ? error : new Error(String(error))];
    }
  }, [data, queriedConfig]);

  return {
    resolvedNumberFormat,
    toolbarItems,
    data,
    isLoading,
    // True while a refetch (e.g. dashboard refresh) shows the previous result
    isPlaceholderData,
    isError,
    error,
    chartData,
    responseFormatError,
  };
}
