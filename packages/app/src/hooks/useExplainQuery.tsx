import { ChartConfigWithOptDateRange } from '@couchbase-traces/common-utils/dist/types';
import { useQuery, UseQueryOptions } from '@tanstack/react-query';

import { useDataClient } from '@/query';
import { useSource } from '@/source';

export function useExplainQuery(
  _config: ChartConfigWithOptDateRange,
  options?: Omit<UseQueryOptions<any>, 'queryKey' | 'queryFn'>,
) {
  const { enabled, ...restOptions } = options ?? {};

  const config = {
    ..._config,
    with: undefined,
  };
  const dataClient = useDataClient();

  const { data: source, isLoading: isSourceLoading } = useSource({
    id: config.source,
  });

  return useQuery({
    queryKey: ['explain', config],
    queryFn: async ({ signal }) => {
      const response = await dataClient.queryConfig<'JSONEachRow'>({
        config,
        querySettings: source?.querySettings,
        explain: true,
        format: 'JSONEachRow',
        abort_signal: signal,
      });
      return response.json();
    },
    retry: false,
    staleTime: 1000 * 60,
    enabled: enabled && !isSourceLoading,
    ...restOptions,
  });
}
