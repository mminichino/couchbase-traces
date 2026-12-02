import React from 'react';
import { BuilderChartConfigWithDateRange } from '@couchbase-traces/common-utils/dist/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

import {
  useColumns,
  useGetMetricNames,
  useMultipleAllFields,
  useMultipleGetKeyValues,
  useTableMetadata,
} from '@/hooks/useMetadata';
import * as metadataModule from '@/metadata';

jest.mock('@/api', () => ({
  __esModule: true,
  default: {
    useMe: jest.fn(() => ({ data: undefined, isLoading: false })),
  },
}));

jest.mock('@/source', () => ({
  __esModule: true,
  useSource: jest.fn(() => ({ data: undefined, isLoading: false })),
  useSources: jest.fn(() => ({ data: [], isLoading: false })),
}));

const sharedMetadata = metadataModule.getMetadata();

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe('useMetadata scopeName propagation', () => {
  let getColumns: jest.SpyInstance;
  let getTableMetadata: jest.SpyInstance;
  let getAllKeyValues: jest.SpyInstance;
  let getMetricNames: jest.SpyInstance;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(metadataModule, 'getMetadata').mockReturnValue(sharedMetadata);
    getColumns = jest.spyOn(sharedMetadata, 'getColumns').mockResolvedValue([
      {
        name: 'Body',
        type: 'String',
        default_type: '',
        default_expression: '',
        comment: '',
        codec_expression: '',
        ttl_expression: '',
      },
    ]);
    getTableMetadata = jest
      .spyOn(sharedMetadata, 'getTableMetadata')
      .mockResolvedValue({
        database: 'logs',
        name: 'events',
        uuid: '',
        engine: 'Couchbase',
        is_temporary: 0,
        data_paths: [],
        metadata_path: '',
        metadata_modification_time: '',
        metadata_version: 0,
        create_table_query: '',
        engine_full: '',
        as_select: '',
        partition_key: '',
        sorting_key: '',
        primary_key: '',
        sampling_key: '',
        storage_policy: '',
        total_rows: '0',
        total_bytes: '0',
        total_bytes_uncompressed: '0',
        parts: '0',
        active_parts: '0',
        total_marks: '0',
        comment: '',
      });
    getAllKeyValues = jest
      .spyOn(sharedMetadata, 'getAllKeyValues')
      .mockResolvedValue([{ key: 'ServiceName', value: ['logstash-app'] }]);
    getMetricNames = jest
      .spyOn(sharedMetadata, 'getMetricNames')
      .mockResolvedValue({
        names: ['system.cpu'],
        truncated: false,
      });
  });

  it('forwards non-default scopeName in useColumns and omits it when undefined', async () => {
    const { result: scoped } = renderHook(
      () =>
        useColumns({
          databaseName: 'logs',
          scopeName: 'app',
          tableName: 'events',
          connectionId: 'conn-1',
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(scoped.current.isSuccess).toBe(true));
    expect(getColumns).toHaveBeenCalledWith({
      databaseName: 'logs',
      scopeName: 'app',
      tableName: 'events',
      connectionId: 'conn-1',
    });

    getColumns.mockClear();
    const { result: unscoped } = renderHook(
      () =>
        useColumns({
          databaseName: 'logs',
          tableName: 'events',
          connectionId: 'conn-1',
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(unscoped.current.isSuccess).toBe(true));
    expect(getColumns).toHaveBeenCalledWith({
      databaseName: 'logs',
      tableName: 'events',
      connectionId: 'conn-1',
    });
  });

  it('forwards non-default scopeName in useTableMetadata', async () => {
    const { result } = renderHook(
      () =>
        useTableMetadata({
          databaseName: 'logs',
          scopeName: 'app',
          tableName: 'events',
          connectionId: 'conn-1',
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getTableMetadata).toHaveBeenCalledWith({
      databaseName: 'logs',
      scopeName: 'app',
      tableName: 'events',
      connectionId: 'conn-1',
    });
  });

  it('forwards non-default scopeName in useMultipleAllFields', async () => {
    const { result } = renderHook(
      () =>
        useMultipleAllFields([
          {
            databaseName: 'logs',
            scopeName: 'app',
            tableName: 'events',
            connectionId: 'conn-1',
          },
        ]),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getColumns).toHaveBeenCalledWith({
      databaseName: 'logs',
      scopeName: 'app',
      tableName: 'events',
      connectionId: 'conn-1',
    });
  });

  it('forwards non-default scopeName in useMultipleGetKeyValues (mode: all)', async () => {
    const chartConfig: BuilderChartConfigWithDateRange = {
      connection: 'conn-1',
      from: { databaseName: 'logs', scopeName: 'app', tableName: 'events' },
      timestampValueExpression: 'Timestamp',
      select: '',
      where: '',
      whereLanguage: 'lucene',
      dateRange: [new Date('2026-01-01'), new Date('2026-01-02')],
    };

    const { result } = renderHook(
      () =>
        useMultipleGetKeyValues({
          chartConfigs: [chartConfig],
          keys: ['ServiceName'],
          mode: 'all',
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() =>
      expect(getAllKeyValues).toHaveBeenCalledWith(
        expect.objectContaining({
          databaseName: 'logs',
          scopeName: 'app',
          tableName: 'events',
          connectionId: 'conn-1',
          keyExpressions: ['ServiceName'],
        }),
      ),
    );
    expect(result.current.error).toBeNull();
  });

  it('forwards non-default scopeName in useGetMetricNames', async () => {
    const { result } = renderHook(
      () =>
        useGetMetricNames({
          databaseName: 'logs',
          scopeName: 'app',
          tableName: 'otel_metrics_gauge',
          timestampValueExpression: 'TimeUnix',
          dateRange: [new Date('2026-01-01'), new Date('2026-01-02')],
          connectionId: 'conn-1',
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getMetricNames).toHaveBeenCalledWith(
      expect.objectContaining({
        databaseName: 'logs',
        scopeName: 'app',
        tableName: 'otel_metrics_gauge',
        connectionId: 'conn-1',
      }),
    );
  });
});
