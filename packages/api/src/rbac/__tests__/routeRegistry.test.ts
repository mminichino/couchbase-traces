import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import apiApp from '@/api-app';
import dataApiApp from '@/dataApi/app';
import mcpApp from '@/mcp/app';
import { createServer as createMcpServer } from '@/mcp/mcpServer';
import opampApp from '@/opamp/app';
import {
  discoverExpressRoutes,
  HTTP_ROUTE_PRIVILEGES,
  MCP_TOOL_PRIVILEGES,
} from '@/rbac';

describe('RBAC exhaustive route & MCP tool registry', () => {
  it('declares and attaches privilege enforcement for 100% of HTTP routes across api-app, external API v2, MCP HTTP, and OpAMP', () => {
    const mainRoutes = discoverExpressRoutes(apiApp);
    const mcpRoutes = discoverExpressRoutes(mcpApp, { mountPrefix: '/mcp' });
    const opampRoutes = discoverExpressRoutes(opampApp, {
      keyNamespace: 'opamp:',
    });
    const dataRoutes = discoverExpressRoutes(dataApiApp, {
      keyNamespace: 'data:',
    });
    const allRoutes = [
      ...mainRoutes,
      ...mcpRoutes,
      ...opampRoutes,
      ...dataRoutes,
    ];

    const missingAttachment = allRoutes
      .filter(r => r.declaredSpec == null)
      .map(r => r.key);

    expect(missingAttachment).toEqual([]);

    const discoveredKeys = new Set(allRoutes.map(r => r.key));
    const registryKeys = new Set(Object.keys(HTTP_ROUTE_PRIVILEGES));

    const undeclaredRoutes = [...discoveredKeys]
      .filter(k => !registryKeys.has(k))
      .sort();
    const staleRegistryEntries = [...registryKeys]
      .filter(k => !discoveredKeys.has(k))
      .sort();

    expect(undeclaredRoutes).toEqual([]);
    expect(staleRegistryEntries).toEqual([]);
  });

  it('declares privilege specs for 100% of registered MCP tools with zero stale entries', () => {
    const registeredToolNames: string[] = [];
    const registerSpy = jest.spyOn(McpServer.prototype, 'registerTool');

    try {
      createMcpServer({
        teamId: 'team_test',
        userId: 'user_test',
      });
      for (const call of registerSpy.mock.calls) {
        const toolName = call[0];
        if (typeof toolName === 'string') {
          registeredToolNames.push(toolName);
        }
      }
    } finally {
      registerSpy.mockRestore();
    }

    const actualTools = new Set(registeredToolNames);
    const declaredTools = new Set(Object.keys(MCP_TOOL_PRIVILEGES));

    const undeclaredTools = [...actualTools]
      .filter(t => !declaredTools.has(t))
      .sort();
    const staleTools = [...declaredTools]
      .filter(t => !actualTools.has(t))
      .sort();

    expect(undeclaredTools).toEqual([]);
    expect(staleTools).toEqual([]);
  });
});
