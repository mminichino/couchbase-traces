import { describeColumns } from '@couchbase-traces/common-utils/dist/couchbase/describeColumns';
import type { MetricKindTable } from '@couchbase-traces/common-utils/dist/couchbase/metricQueries';
import type { SqlPP } from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import { eventTimestampExpr } from '@couchbase-traces/common-utils/dist/couchbase/timestampColumns';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import type { ColumnMeta } from '@couchbase-traces/common-utils/dist/query/types';
import type {
  FieldPolicy,
  SecurityContext,
} from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import { getConnectionById } from '@/controllers/connection';
import { getSource } from '@/controllers/sources';
import { MCP_DATA_CLIENT_OPTIONS } from '@/mcp/tools/query/helpers';
import type { McpErrorResult } from '@/mcp/utils/errors';
import { mcpUserError } from '@/mcp/utils/errors';
import { assertMcpSliceForConnection } from '@/mcp/utils/mcpSlice';
import type { ISource } from '@/metadata/schemas/source';
import { DataClient } from '@/query';
import {
  assertContextSourceReadable,
  compileSourceSecurityContext,
  getQueryAuthContext,
  withInternalMetadataBypass,
} from '@/rbac';

/** Couchbase source fields the metric discovery tools read. */
export type MetricSourceFields = {
  from: { databaseName: string; scopeName?: string };
  timestampValueExpression: string;
  timestampFormat?: MetricKindTable['timestampFormat'];
};

type ColumnLookup = Parameters<typeof describeColumns>[0];

export function metricKindTable(
  source: MetricSourceFields,
  tableName: string,
): MetricKindTable {
  return {
    databaseName: source.from.databaseName,
    scopeName: source.from.scopeName,
    tableName,
    timestampValueExpression: source.timestampValueExpression,
    timestampFormat: source.timestampFormat,
  };
}

/**
 * Columns of one metric kind's collection. A missing collection throws, as
 * upstream's query on a missing table did; an empty OTel collection reports
 * its declared schema (Q25).
 */
export async function metricKindColumns(
  metadata: ColumnLookup,
  connectionId: string,
  table: MetricKindTable,
  fieldPolicy?: FieldPolicy,
): Promise<{ columns: ColumnMeta[]; known: boolean }> {
  const { columns, origin } = await describeColumns(metadata, {
    connectionId,
    databaseName: table.databaseName,
    scopeName: table.scopeName,
    tableName: table.tableName,
    fieldPolicy,
  });
  if (origin === 'missing') {
    throw new Error(
      `Collection ${table.databaseName}.${table.scopeName || 'default'}.${table.tableName} does not exist`,
    );
  }
  return { columns, known: origin !== 'empty' };
}

/**
 * SQL++ reads a field a document lacks as MISSING instead of failing, so a
 * kind pointed at a non-metric collection would look empty. Upstream's query
 * failed on the missing columns; this keeps that failure (partialFailure,
 * not the "no data" hint). Skipped when the collection's fields are unknown.
 */
export function assertMetricColumns(
  table: MetricKindTable,
  found: { columns: ColumnMeta[]; known: boolean },
): void {
  if (!found.known) return;
  const names = new Set(found.columns.map(c => c.name));
  const ts = eventTimestampExpr(table.timestampValueExpression)
    .split('.')[0]
    .replace(/`/g, '');
  const missing = ['MetricName', ts].filter(c => !names.has(c));
  if (missing.length > 0) {
    throw new Error(
      `Missing columns: ${missing.join(', ')} in ${table.tableName}`,
    );
  }
}

/** Runs a built SQL++ statement and returns its rows. */
export async function metricRows<T>(
  dataClient: Pick<DataClient, 'query'>,
  q: SqlPP,
  connectionId: string,
  signal?: AbortSignal,
): Promise<T[]> {
  const result = await withInternalMetadataBypass(() =>
    dataClient.query({
      query: q.statement,
      query_params: q.parameters,
      format: 'JSONEachRow',
      connectionId,
      abort_signal: signal,
    }),
  );
  return result.json<T>();
}

export async function resolveMetricConnectionClient(
  teamId: string,
  sourceId: string,
  connectionId: string,
): Promise<
  | McpErrorResult
  | {
      dataClient: DataClient;
      metadata: ReturnType<typeof getMetadata>;
    }
> {
  const connection = await getConnectionById(teamId, connectionId, true);
  if (!connection) {
    return mcpUserError(`Connection not found for source "${sourceId}".`);
  }

  const sliceErr = await assertMcpSliceForConnection(connectionId);
  if (sliceErr) return sliceErr;

  const dataClient = new DataClient(MCP_DATA_CLIENT_OPTIONS);
  const metadata = getMetadata(dataClient);
  return { dataClient, metadata };
}

export async function resolveMetricSecurityContext(
  source: ISource,
  dataClient: DataClient,
): Promise<SecurityContext | undefined> {
  const authCtx = getQueryAuthContext();
  if (!authCtx || authCtx.effectivePrivileges.superuser) {
    return undefined;
  }
  return compileSourceSecurityContext({
    eff: authCtx.effectivePrivileges,
    source,
    unrestrictedMetadata: getMetadata(dataClient),
  });
}

export async function resolveReadableMetricSource(
  teamId: string,
  sourceId: string,
  toolHint: string,
): Promise<
  | { error: McpErrorResult }
  | { source: Extract<ISource, { kind: SourceKind.Metric }> }
> {
  const source = await getSource(teamId, sourceId);
  if (!source) {
    return {
      error: mcpUserError(
        `Source "${sourceId}" not found. Call cbt_list_sources to see available source IDs.`,
      ),
    };
  }
  try {
    await assertContextSourceReadable(source);
  } catch (err) {
    return {
      error: mcpUserError(err instanceof Error ? err.message : 'Forbidden'),
    };
  }
  if (source.kind !== SourceKind.Metric) {
    return {
      error: mcpUserError(
        `Source "${sourceId}" is a "${source.kind}" source, not a metric source. ${toolHint}`,
      ),
    };
  }
  return { source };
}
