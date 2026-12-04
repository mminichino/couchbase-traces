import type { TSource } from '@couchbase-traces/common-utils/dist/types';

export function buildDistinctTraceSourceQueryConfig({
  source,
  alias,
  valueExpression,
  where,
  dateRange,
}: {
  source: TSource | undefined;
  alias: string;
  valueExpression: string | undefined;
  where: string;
  dateRange: [Date, Date];
}) {
  return {
    source: source?.id,
    timestampValueExpression: source?.timestampValueExpression || '',
    from: {
      databaseName: source?.from.databaseName || '',
      ...(source?.from.scopeName != null
        ? { scopeName: source.from.scopeName }
        : {}),
      tableName: source?.from.tableName || '',
    },
    connection: source?.connection || '',
    select: [
      {
        alias,
        valueExpression: `distinct(${valueExpression})`,
      },
    ],
    where,
    whereLanguage: 'sql' as const,
    limit: { limit: 10000 },
    dateRange,
  };
}
