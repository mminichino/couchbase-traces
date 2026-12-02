import {
  buildMcpSaveSourceSchema,
  buildSourceInput,
  extractSourceConfig,
} from '@/mcp/tools/sources/schemas';

describe('MCP source schemas scopeName round-tripping', () => {
  const schema = buildMcpSaveSourceSchema(true);

  it('preserves scopeName in buildSourceInput and extractSourceConfig', () => {
    const parsed = schema.parse({
      name: 'Logstash Events',
      kind: 'log',
      connection: 'conn-1',
      databaseName: 'logs',
      scopeName: 'app',
      tableName: 'events',
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Body',
    });

    const sourceInput = buildSourceInput(parsed);
    expect(sourceInput.from).toEqual({
      databaseName: 'logs',
      scopeName: 'app',
      tableName: 'events',
    });

    const extracted = extractSourceConfig({
      _id: 'src-1',
      ...sourceInput,
    });
    expect(extracted).toMatchObject({
      id: 'src-1',
      databaseName: 'logs',
      scopeName: 'app',
      tableName: 'events',
    });
  });

  it('omits scopeName when unset', () => {
    const parsed = schema.parse({
      name: 'Default Logs',
      kind: 'log',
      connection: 'conn-1',
      databaseName: 'otel',
      tableName: 'otel_logs',
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Body',
    });

    const sourceInput = buildSourceInput(parsed);
    expect(sourceInput.from).toEqual({
      databaseName: 'otel',
      tableName: 'otel_logs',
    });

    const extracted = extractSourceConfig({
      _id: 'src-2',
      ...sourceInput,
    });
    expect(extracted.scopeName).toBeUndefined();
  });
});
