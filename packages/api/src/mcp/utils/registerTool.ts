import { SUPERUSER_EFFECTIVE_PRIVILEGES } from '@couchbase-traces/common-utils/dist/rbac';
import type {
  McpServer,
  ToolCallback,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AnyZodObject } from 'zod';

import type { McpContext, RegisterToolFn } from '@/mcp/tools/types';
import {
  evaluateRoutePrivilegeSpec,
  MCP_TOOL_PRIVILEGES,
  type RoutePrivilegeSpec,
  withQueryAuthContext,
} from '@/rbac';

import { mcpUserError } from './errors';
import { withToolTracing } from './tracing';

const MCP_TOOL_PRIVILEGE_MAP: ReadonlyMap<string, RoutePrivilegeSpec> = new Map(
  Object.entries(MCP_TOOL_PRIVILEGES),
);

/**
 * Creates a `registerTool` function bound to a specific server and context.
 * Automatically wraps every handler with RBAC tool-level privilege enforcement
 * (`MCP_TOOL_PRIVILEGES`) and `withToolTracing`.
 */
export function createRegisterTool(
  server: McpServer,
  context: McpContext,
): RegisterToolFn {
  return (name, config, handler) => {
    const guardedHandler: typeof handler = async args => {
      const spec = MCP_TOOL_PRIVILEGE_MAP.get(name);
      if (!spec) {
        return mcpUserError(
          `Tool "${name}" is not declared in MCP_TOOL_PRIVILEGES`,
        );
      }
      const eff = context.effectivePrivileges ?? SUPERUSER_EFFECTIVE_PRIVILEGES;
      const decision = evaluateRoutePrivilegeSpec(eff, spec);
      if (!decision.allowed) {
        return mcpUserError(decision.reason ?? 'Forbidden');
      }
      return withQueryAuthContext(
        {
          teamId: context.teamId,
          effectivePrivileges: eff,
          actorId: context.userId ?? null,
          actorType: 'org_key',
        },
        () => handler(args),
      );
    };

    const traced: ToolCallback<AnyZodObject> = withToolTracing(
      name,
      context,
      guardedHandler,
    );
    // Directory listings read the display name from annotations.title, not
    // the top-level title, so mirror it there.
    server.registerTool<AnyZodObject, AnyZodObject>(
      name,
      {
        ...config,
        annotations: { title: config.title, ...config.annotations },
      },
      traced,
    );
  };
}
