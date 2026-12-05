import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import type { McpContext } from '@/mcp/tools/types';
import { canSeeSource, type SourceLike } from '@/rbac';

/** Dropped or RBAC-unauthorized sources hidden from MCP agents. */
export function isHiddenSource(
  context: McpContext,
  source: { kind: SourceKind | string } & Partial<SourceLike>,
): boolean {
  if (source.kind === SourceKind.Promql || String(source.kind) === 'promql') {
    return true;
  }
  if (
    context.effectivePrivileges &&
    source.name != null &&
    source.connection != null &&
    source.from != null
  ) {
    return !canSeeSource(context.effectivePrivileges, {
      _id: source._id,
      id: source.id,
      name: source.name,
      alias: source.alias,
      kind: source.kind,
      connection: source.connection,
      from: source.from,
    });
  }
  return false;
}

export function isPromqlEnabled(_context: McpContext): boolean {
  return false;
}

export const PROMQL_SOURCE_USAGE = '';
