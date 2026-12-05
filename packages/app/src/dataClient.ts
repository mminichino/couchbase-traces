import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import {
  DataClient,
  type DataClientOptions,
  getDataClient as createDataClient,
} from '@couchbase-traces/common-utils/dist/dataLayer/browser';
import type { QueryAttribution } from '@couchbase-traces/common-utils/dist/query/attribution';
import { mergeQueryAttribution } from '@couchbase-traces/common-utils/dist/query/attribution';
import type { ResponseJSON } from '@couchbase-traces/common-utils/dist/query/types';
import type { ColumnMeta } from '@couchbase-traces/common-utils/dist/query/types';
import { useQuery, UseQueryOptions } from '@tanstack/react-query';

import {
  useMetadataQueryAttribution,
  useQueryAttribution,
} from '@/queryAttribution';

import api from './api';
import { DEFAULT_QUERY_TIMEOUT } from './defaults';

export type { DataClientOptions };

export const getDataClient = (
  options: DataClientOptions & { attribution: QueryAttribution },
): DataClient => createDataClient(options);

/** Team / default queryTimeout is seconds; the data client expects ms. */
export function queryTimeoutToRequestTimeoutMs(
  queryTimeoutSec: number | null | undefined,
): number | undefined {
  if (queryTimeoutSec == null) return undefined;
  if (queryTimeoutSec <= 0) return 0; // unlimited (client treats 0 as no AbortSignal cap when wired)
  return queryTimeoutSec * 1000;
}

export const useDataClient = (options: DataClientOptions = {}): DataClient => {
  const { data: me } = api.useMe();
  const queryTimeout = me?.team?.queryTimeout ?? DEFAULT_QUERY_TIMEOUT;
  const surfaceAttribution = useQueryAttribution();
  const attribution = mergeQueryAttribution(
    surfaceAttribution,
    options.attribution,
  );
  return getDataClient({
    ...options,
    requestTimeout: queryTimeoutToRequestTimeoutMs(queryTimeout),
    attribution,
  });
};

function namesToColumnMetaResponse(names: string[]): ResponseJSON<ColumnMeta> {
  return {
    data: names.map(name => ({ name, type: 'String' })),
    meta: [{ name: 'name', type: 'String' }],
  } as ResponseJSON<ColumnMeta>;
}

export function useDatabasesDirect(
  { connectionId }: { connectionId: string },
  options?: Omit<UseQueryOptions<ResponseJSON<ColumnMeta>, Error>, 'queryKey'>,
) {
  const client = getDataClient({
    attribution: useMetadataQueryAttribution(),
  });
  return useQuery<ResponseJSON<ColumnMeta>, Error>({
    queryKey: [`direct_datasources/databases`, connectionId],
    queryFn: async () => {
      const keyspaces = await getMetadata(client).listKeyspaces({
        connectionId,
      });
      const buckets = Array.from(
        new Set(keyspaces.map(k => k.bucket).filter(Boolean)),
      ).sort();
      return namesToColumnMetaResponse(buckets);
    },
    staleTime: 1000 * 60 * 5,
    ...options,
  });
}

export function useTablesDirect(
  { database, connectionId }: { database: string; connectionId: string },
  options?: Omit<UseQueryOptions<ResponseJSON<ColumnMeta>, Error>, 'queryKey'>,
) {
  const client = getDataClient({
    attribution: useMetadataQueryAttribution(),
  });
  return useQuery<ResponseJSON<ColumnMeta>, Error>({
    queryKey: [`direct_datasources/databases/${database}/tables`, connectionId],
    queryFn: async () => {
      const keyspaces = await getMetadata(client).listKeyspaces({
        connectionId,
      });
      const collections = Array.from(
        new Set(
          keyspaces
            .filter(k => k.bucket === database)
            .map(k => k.collection)
            .filter(Boolean),
        ),
      ).sort();
      return namesToColumnMetaResponse(collections);
    },
    staleTime: 1000 * 60 * 5,
    ...options,
  });
}
