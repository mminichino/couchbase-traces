import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import type { SecurityContext } from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import { getSource } from '@/controllers/sources';
import { parseTimeRange } from '@/mcp/tools/query/helpers';
import type { McpErrorResult } from '@/mcp/utils/errors';
import { mcpUserError } from '@/mcp/utils/errors';
import type { ISource } from '@/metadata/schemas/source';
import type { DataClient } from '@/query';
import {
  assertContextSourceReadable,
  compileSourceSecurityContext,
  getQueryAuthContext,
} from '@/rbac';

import { requireMcpDataClient } from './shared';

export async function resolveTraceToolContext(
  teamId: string,
  toolName: string,
  input: { sourceId: string; startTime?: string; endTime?: string },
): Promise<
  | McpErrorResult
  | {
      startDate: Date;
      endDate: Date;
      source: Extract<ISource, { kind: SourceKind.Trace }>;
      dataClient: DataClient;
      securityContext?: SecurityContext;
    }
> {
  const timeRange = parseTimeRange(input.startTime, input.endTime);
  if ('error' in timeRange) {
    return mcpUserError(timeRange.error);
  }
  const { startDate, endDate } = timeRange;

  const source = await getSource(teamId, input.sourceId);
  if (!source) {
    return mcpUserError(
      `Source not found: ${input.sourceId}. Call cbt_list_sources to find available source IDs.`,
    );
  }
  try {
    await assertContextSourceReadable(source);
  } catch (err) {
    return mcpUserError(err instanceof Error ? err.message : 'Forbidden');
  }
  if (source.kind !== SourceKind.Trace) {
    return mcpUserError(
      `Source ${input.sourceId} is kind="${source.kind}". ${toolName} requires a source of kind="trace".`,
    );
  }

  const dataClient = await requireMcpDataClient(
    teamId,
    source.connection.toString(),
  );
  if ('isError' in dataClient) {
    return dataClient;
  }

  let securityContext: SecurityContext | undefined;
  const authCtx = getQueryAuthContext();
  if (authCtx && !authCtx.effectivePrivileges.superuser) {
    try {
      securityContext = await compileSourceSecurityContext({
        eff: authCtx.effectivePrivileges,
        source,
        unrestrictedMetadata: getMetadata(dataClient),
      });
    } catch (err) {
      return mcpUserError(err instanceof Error ? err.message : 'Forbidden');
    }
  }

  return { startDate, endDate, source, dataClient, securityContext };
}
