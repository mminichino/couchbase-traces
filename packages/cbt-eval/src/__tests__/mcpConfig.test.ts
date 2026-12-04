import { configMcpNames, enabledMcpNames, type EvalConfig } from '@/cbt/config';
import { pluginCliArgs } from '@/harness/claudeSpawn';
import { allowedToolsPattern, buildMcpConfig } from '@/harness/mcpConfig';
import {
  buildSettings,
  DENIED_BUILT_IN_TOOLS,
  deniedToolsFor,
} from '@/harness/settingsFile';
import type { McpDefinition } from '@/harness/types';

const cbtDef: McpDefinition = {
  type: 'http',
  url: 'http://localhost:30196/mcp',
  headers: { Authorization: 'Bearer test-access-key' },
  toolPattern: 'mcp__cbt__*',
  label: 'Couchbase Traces',
  brandTerms: ['Couchbase Traces', 'cbt'],
  deniedTools: [
    'mcp__cbt__cbt_delete_dashboard',
    'mcp__cbt__cbt_get_dashboard',
    'mcp__cbt__cbt_save_dashboard',
    'mcp__cbt__cbt_query_tile',
    'mcp__cbt__cbt_get_saved_search',
    'mcp__cbt__cbt_save_saved_search',
    'mcp__cbt__cbt_get_alert',
    'mcp__cbt__cbt_get_webhook',
    'mcp__cbt__cbt_save_alert',
  ],
};

const clickhouseDef: McpDefinition = {
  type: 'stdio',
  command: 'uv',
  args: [
    'run',
    '--with',
    'mcp-clickhouse==0.3.0',
    '--python',
    '3.10',
    'mcp-clickhouse',
  ],
  env: {
    CLICKHOUSE_HOST: 'localhost',
    CLICKHOUSE_PORT: '30596',
    CLICKHOUSE_USER: 'default',
    CLICKHOUSE_PASSWORD: '',
    CLICKHOUSE_SECURE: 'false',
    CLICKHOUSE_VERIFY: 'false',
    CLICKHOUSE_SEND_RECEIVE_TIMEOUT: '10',
  },
  toolPattern: 'mcp__clickhouse__*',
  label: 'ClickHouse MCP',
  brandTerms: ['ClickHouse MCP', 'clickhouse'],
};

describe('buildMcpConfig', () => {
  it('emits Couchbase Traces HTTP transport with bearer token header', () => {
    const json = buildMcpConfig(cbtDef, 'cbt');
    expect(json).toEqual({
      mcpServers: {
        cbt: {
          type: 'http',
          url: 'http://localhost:30196/mcp',
          headers: { Authorization: 'Bearer test-access-key' },
        },
      },
    });
  });

  it('emits ClickHouse stdio transport via uv with pinned version + env', () => {
    const json = buildMcpConfig(clickhouseDef, 'clickhouse') as {
      mcpServers: {
        clickhouse: {
          command: string;
          args: string[];
          env: Record<string, string>;
        };
      };
    };
    expect(json.mcpServers.clickhouse.command).toBe('uv');
    expect(json.mcpServers.clickhouse.args).toEqual([
      'run',
      '--with',
      'mcp-clickhouse==0.3.0',
      '--python',
      '3.10',
      'mcp-clickhouse',
    ]);
    expect(json.mcpServers.clickhouse.env.CLICKHOUSE_HOST).toBe('localhost');
    expect(json.mcpServers.clickhouse.env.CLICKHOUSE_PORT).toBe('30596');
    expect(json.mcpServers.clickhouse.env.CLICKHOUSE_SECURE).toBe('false');
  });

  it('uses the MCP key name as the server key (supports arbitrary names)', () => {
    const json = buildMcpConfig(cbtDef, 'my-custom-mcp');
    expect(json).toHaveProperty('mcpServers.my-custom-mcp');
  });
});

describe('allowedToolsPattern', () => {
  it('returns the toolPattern from the definition', () => {
    expect(allowedToolsPattern(cbtDef)).toBe('mcp__cbt__*');
    expect(allowedToolsPattern(clickhouseDef)).toBe('mcp__clickhouse__*');
  });
});

describe('buildSettings', () => {
  it("allowlists only the run condition's MCP tools when no tempdir given", () => {
    expect(buildSettings(cbtDef)).toEqual({
      permissions: {
        allow: ['mcp__cbt__*'],
        deny: [...deniedToolsFor('baseline', cbtDef)],
      },
    });
    expect(buildSettings(clickhouseDef)).toEqual({
      permissions: {
        allow: ['mcp__clickhouse__*'],
        deny: [...DENIED_BUILT_IN_TOOLS],
      },
    });
  });

  it('adds a scoped Read allow rule when tempdir is provided', () => {
    const settings = buildSettings(cbtDef, 'baseline', '/tmp/cbt-eval-abc') as {
      permissions: { allow: string[] };
    };
    expect(settings.permissions.allow).toEqual([
      'mcp__cbt__*',
      'Read(/tmp/cbt-eval-abc/*)',
    ]);
  });

  it('denies the built-in filesystem/shell tools so the agent cannot access the source tree', () => {
    const settings = buildSettings(cbtDef) as {
      permissions: { deny: string[] };
    };
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining(['Bash', 'Glob', 'Grep', 'Write', 'Edit']),
    );
    // Read is NOT denied — it is allowed with a path scope via the allow list
    expect(settings.permissions.deny).not.toContain('Read');
  });

  it('includes per-MCP denied tools from the definition', () => {
    const settings = buildSettings(cbtDef) as {
      permissions: { deny: string[] };
    };
    expect(settings.permissions.deny).toContain(
      'mcp__cbt__cbt_delete_dashboard',
    );
  });

  it('does not include per-MCP denied tools for MCPs without deniedTools', () => {
    const settings = buildSettings(clickhouseDef) as {
      permissions: { deny: string[] };
    };
    // Should only have built-in tools denied, no MCP-specific ones
    expect(settings.permissions.deny).toEqual([...DENIED_BUILT_IN_TOOLS]);
  });
});

describe('enabledMcpNames', () => {
  const cfg: EvalConfig = {
    mcps: {
      alpha: { ...cbtDef, label: 'Alpha' },
      beta: { ...clickhouseDef, label: 'Beta', enabled: true },
      gamma: { ...cbtDef, label: 'Gamma', enabled: false },
    },
  };

  it('returns all MCP names from configMcpNames regardless of enabled', () => {
    expect(configMcpNames(cfg).sort()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('excludes MCPs where enabled is explicitly false', () => {
    expect(enabledMcpNames(cfg).sort()).toEqual(['alpha', 'beta']);
  });

  it('treats missing enabled field as true', () => {
    expect(enabledMcpNames(cfg)).toContain('alpha');
  });
});

describe('pluginCliArgs', () => {
  it('returns --plugin-url args for a url plugin', () => {
    expect(
      pluginCliArgs({ label: 'P', url: 'https://example.com/p.zip' }),
    ).toEqual(['--plugin-url', 'https://example.com/p.zip']);
  });

  it('returns --plugin-dir args for a dir plugin', () => {
    expect(pluginCliArgs({ label: 'P', dir: '/abs/path/to/plugin' })).toEqual([
      '--plugin-dir',
      '/abs/path/to/plugin',
    ]);
  });

  it('returns no args for the no-plugin baseline', () => {
    expect(pluginCliArgs(undefined)).toEqual([]);
  });
});
