import { Control, UseFormSetValue, useWatch } from 'react-hook-form';
import { TSource } from '@couchbase-traces/common-utils/dist/types';

import { useColumns } from '@/hooks/useMetadata';

import { DEFAULT_DATABASE } from './constants';

export interface TableModelProps {
  control: Control<TSource>;
  setValue: UseFormSetValue<TSource>;
  // Set when editing an existing source
  sourceId?: string;
}

export function useWatchedTableConnection(control: Control<TSource>) {
  const databaseName = useWatch({
    control,
    name: 'from.databaseName',
    defaultValue: DEFAULT_DATABASE,
  });
  const scopeName = useWatch({ control, name: 'from.scopeName' });
  const tableName = useWatch({ control, name: 'from.tableName' });
  const connectionId = useWatch({ control, name: 'connection' });

  const tableConnection = {
    databaseName,
    ...(scopeName != null ? { scopeName } : {}),
    tableName,
    connectionId,
  };
  const { data: columns } = useColumns(tableConnection);
  return {
    tableConnection,
    columns,
    databaseName,
    scopeName,
    tableName,
    connectionId,
  };
}
