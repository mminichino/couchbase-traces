import { pinSourceTimestamps } from '@/rbac/sourceTimestamps';

const source = {
  id: 's1',
  name: 'Traces',
  kind: 'trace' as const,
  timestampValueExpression: 'Timestamp',
  from: { databaseName: 'otel', tableName: 'otel_traces' },
  connection: 'c1',
};

const cteConfig = (outerTs: string) => ({
  source: 's1',
  connection: 'c1',
  timestampValueExpression: outerTs,
  from: { databaseName: '', tableName: 'min_max_calc' },
  with: [
    {
      name: 'min_max_calc',
      chartConfig: {
        source: 's1',
        connection: 'c1',
        timestampValueExpression: 'attacker',
        from: { databaseName: 'otel', tableName: 'otel_traces' },
      },
    },
  ],
});

describe('pinSourceTimestamps', () => {
  it('replaces a client timestamp with the stored source value', () => {
    const r = pinSourceTimestamps(
      { source: 's1', timestampValueExpression: 'evil' },
      [source],
    );
    expect(r).toEqual({
      ok: true,
      config: { source: 's1', timestampValueExpression: 'Timestamp' },
    });
  });

  it('keeps a CTE column timestamp on a config that reads from its CTE', () => {
    const r = pinSourceTimestamps(cteConfig('__cbt_time_bucket'), [source]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.timestampValueExpression).toBe('__cbt_time_bucket');
  });

  it('still pins the CTE body to its own source timestamp', () => {
    const r = pinSourceTimestamps(cteConfig('__cbt_time_bucket'), [source]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.config.with[0].chartConfig.timestampValueExpression).toBe(
      'Timestamp',
    );
  });

  it('rejects a structurally invalid CTE column expression', () => {
    const r = pinSourceTimestamps(cteConfig('x) OR 1=1 --'), [source]);
    expect(r.ok).toBe(false);
  });
});
