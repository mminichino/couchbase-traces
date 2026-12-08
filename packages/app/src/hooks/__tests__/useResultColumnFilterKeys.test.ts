import type {
  ColumnMeta,
  ColumnType,
} from '@couchbase-traces/common-utils/dist/couchbase/columnType';
import {
  BuilderChartConfig,
  MetricsDataType,
} from '@couchbase-traces/common-utils/dist/types';

import {
  getBuilderFilterKeys,
  getPromqlFilterKeys,
  getRawSqlFilterKeys,
} from '@/hooks/useResultColumnFilterKeys';

const meta = (...columns: [string, ColumnType][]): ColumnMeta[] =>
  columns.map(([name, type]) => ({ name, ...type }));

const STRING: ColumnType = { type: 'string' };
const UNSIGNED: ColumnType = { type: 'number', hint: 'unsigned' };
const FLOAT: ColumnType = { type: 'number', hint: 'float' };
const DATETIME: ColumnType = { type: 'string', hint: 'datetime' };
const STRING_ARRAY: ColumnType = { type: 'array', items: { type: 'string' } };

describe('getBuilderFilterKeys', () => {
  const builder = (
    overrides: Partial<BuilderChartConfig>,
  ): BuilderChartConfig => ({
    select: [{ aggFn: 'count', valueExpression: '' }],
    from: { databaseName: 'default', tableName: 'logs' },
    where: '',
    timestampValueExpression: 'Timestamp',
    connection: 'local',
    ...overrides,
  });

  it('keys each group-by column by its expression, without the alias', () => {
    const keys = getBuilderFilterKeys(
      builder({ groupBy: "ServiceName, LogAttributes['k'] AS k" }),
      meta(
        ['count()', UNSIGNED],
        ['ServiceName', STRING],
        ['k', STRING],
        ['__cbt_time_bucket', DATETIME],
      ),
    );
    expect(Object.fromEntries(keys)).toEqual({
      ServiceName: 'ServiceName',
      k: "LogAttributes['k']",
    });
  });

  it('uses the value expression of a structured group-by', () => {
    const keys = getBuilderFilterKeys(
      builder({
        groupBy: [{ valueExpression: 'lower(ServiceName)', alias: 'svc' }],
      }),
      meta(['count()', UNSIGNED], ['svc', STRING]),
    );
    expect(Object.fromEntries(keys)).toEqual({ svc: 'lower(ServiceName)' });
  });

  it('keys a renamed column by its result name', () => {
    const keys = getBuilderFilterKeys(
      builder({ groupBy: "LogAttributes['k']" }),
      meta(['count()', UNSIGNED], ["arrayElement(LogAttributes, 'k')", STRING]),
    );
    expect(Object.fromEntries(keys)).toEqual({
      "arrayElement(LogAttributes, 'k')": "LogAttributes['k']",
    });
  });

  it('counts every value column ahead of the group-by', () => {
    const keys = getBuilderFilterKeys(
      builder({
        select: [
          { aggFn: 'count', valueExpression: '' },
          { aggFn: 'max', valueExpression: 'Duration' },
        ],
        groupBy: 'ServiceName',
      }),
      meta(
        ['count()', UNSIGNED],
        ['max(Duration)', FLOAT],
        ['ServiceName', STRING],
      ),
    );
    expect(Object.fromEntries(keys)).toEqual({ ServiceName: 'ServiceName' });
  });

  it('expands variables in the group-by', () => {
    const keys = getBuilderFilterKeys(
      builder({
        groupBy: 'LogAttributes[$attr]',
        variables: [{ name: 'attr', values: ['region'] }],
      }),
      meta(['count()', UNSIGNED], ["LogAttributes['region']", STRING]),
    );
    expect(Object.fromEntries(keys)).toEqual({
      "LogAttributes['region']": "LogAttributes['region']",
    });
  });

  it('leaves out DateTime group-by columns', () => {
    const keys = getBuilderFilterKeys(
      builder({ groupBy: 'toStartOfHour(Timestamp) AS hour, ServiceName' }),
      meta(['count()', UNSIGNED], ['hour', DATETIME], ['ServiceName', STRING]),
    );
    expect(Object.fromEntries(keys)).toEqual({ ServiceName: 'ServiceName' });
  });

  it('has no keys for histograms, which pack their group-by into one column', () => {
    const keys = getBuilderFilterKeys(
      builder({
        select: [
          {
            aggFn: 'quantile',
            level: 0.5,
            valueExpression: 'Value',
            metricName: 'latency',
            metricType: MetricsDataType.Histogram,
          },
        ],
        groupBy: 'ServiceName',
      }),
      meta(['group', STRING_ARRAY], ['quantile(latency)', FLOAT]),
    );
    expect(keys.size).toBe(0);
  });

  it('keys the group-by columns of histograms mixed with other metrics', () => {
    const keys = getBuilderFilterKeys(
      builder({
        select: [
          {
            aggFn: 'avg',
            valueExpression: 'Value',
            metricName: 'cpu',
            metricType: MetricsDataType.Gauge,
          },
          {
            aggFn: 'quantile',
            level: 0.5,
            valueExpression: 'Value',
            metricName: 'latency',
            metricType: MetricsDataType.Histogram,
          },
        ],
        groupBy: 'ServiceName',
      }),
      meta(
        ['avg(cpu)', FLOAT],
        ['quantile(latency)', FLOAT],
        ['ServiceName', STRING],
      ),
    );
    expect(Object.fromEntries(keys)).toEqual({ ServiceName: 'ServiceName' });
  });

  it('has no keys without a group-by', () => {
    expect(
      getBuilderFilterKeys(builder({}), meta(['count()', UNSIGNED])).size,
    ).toBe(0);
  });
});

describe('getRawSqlFilterKeys', () => {
  it('keys grouped columns by the expression behind them, leaving out aggregates', () => {
    const keys = getRawSqlFilterKeys(
      {
        sql: 'SELECT ServiceName AS svc, StatusCode, any(Body) AS body, count() FROM logs GROUP BY svc, StatusCode',
        params: {},
      },
      meta(
        ['svc', STRING],
        ['StatusCode', UNSIGNED],
        ['body', STRING],
        ['count()', UNSIGNED],
      ),
    );
    expect(Object.fromEntries(keys)).toEqual({
      svc: 'ServiceName',
      StatusCode: 'StatusCode',
    });
  });

  it('leaves out DateTime group-by columns', () => {
    const keys = getRawSqlFilterKeys(
      {
        sql: 'SELECT toStartOfHour(Timestamp) AS hour, ServiceName, count() FROM logs GROUP BY hour, ServiceName',
        params: {},
      },
      meta(['hour', DATETIME], ['ServiceName', STRING], ['count()', UNSIGNED]),
    );
    expect(Object.fromEntries(keys)).toEqual({ ServiceName: 'ServiceName' });
  });

  it('falls back to string columns when the query has no GROUP BY', () => {
    const keys = getRawSqlFilterKeys(
      {
        sql: 'SELECT ServiceName AS svc, Timestamp, Duration FROM logs',
        params: {},
      },
      meta(['svc', STRING], ['Timestamp', DATETIME], ['Duration', UNSIGNED]),
    );
    expect(Object.fromEntries(keys)).toEqual({ svc: 'ServiceName' });
  });

  it('falls back when the SELECT list does not line up with the result columns', () => {
    const keys = getRawSqlFilterKeys(
      {
        sql: 'SELECT ServiceName AS svc, count() FROM logs GROUP BY svc',
        params: {},
      },
      meta(['svc', STRING], ['extra', STRING], ['count()', UNSIGNED]),
    );
    expect(Object.fromEntries(keys)).toEqual({
      svc: 'ServiceName',
      extra: 'extra',
    });
  });

  it('quotes fallback column names that need it', () => {
    const keys = getRawSqlFilterKeys(
      { sql: 'SELECT * FROM logs', params: {} },
      meta(['x-host', STRING], ['count', UNSIGNED]),
    );
    expect(Object.fromEntries(keys)).toEqual({ 'x-host': '`x-host`' });
  });

  it('leaves out fallback columns holding DateTimes', () => {
    const keys = getRawSqlFilterKeys(
      { sql: 'SELECT * FROM logs', params: {} },
      meta(
        ['ServiceName', STRING],
        ['times', { type: 'array', items: DATETIME }],
        ['firstSeen', { type: 'object', hint: 'map', items: DATETIME }],
      ),
    );
    expect(Object.fromEntries(keys)).toEqual({ ServiceName: 'ServiceName' });
  });
});

describe('getPromqlFilterKeys', () => {
  it('keys each label column by its label, leaving out the time column', () => {
    const keys = getPromqlFilterKeys(
      meta(
        ['Timestamp', DATETIME],
        ['job', STRING],
        ['instance', STRING],
        ['Value', FLOAT],
      ),
    );
    expect(Object.fromEntries(keys)).toEqual({
      job: 'job',
      instance: 'instance',
    });
  });
});
