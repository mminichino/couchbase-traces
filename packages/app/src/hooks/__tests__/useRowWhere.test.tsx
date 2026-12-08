import SHA256 from 'crypto-js/sha256';
import {
  LEFT_UTF8_HASH_CODE_POINTS,
  leftUtf8Prefix,
} from '@couchbase-traces/common-utils/dist/core/utils';
import {
  columnJsType,
  ColumnMeta,
  JSDataType,
} from '@couchbase-traces/common-utils/dist/query';
import { renderHook } from '@testing-library/react';

import useRowWhere, { processRowToWhereClause } from '@/hooks/useRowWhere';

type Sha256WhereKind = 'json' | 'leftUtf8';

type Sha256TestCase = {
  /** ClickHouse expression this hash was verified against. */
  clickHouse: string;
  columnMeta: ColumnMeta[];
  input: string;
  expected: string;
  whereKind: Sha256WhereKind;
};

const SHA256_TEST_CASES: Record<string, Sha256TestCase> = {
  'simple JSON object': {
    clickHouse: 'lower(hex(SHA256(toString(\'{"key": "value"}\'))))',
    columnMeta: [{ name: 'data', type: 'object' as const }],
    input: '{"key": "value"}',
    expected:
      '9724c1e20e6e3e4d7f57ed25f9d4efb006e508590d528c90da597f6a775c13e5',
    whereKind: 'json',
  },
  'actual log line': {
    clickHouse: 'lower(hex(SHA256(<json log line>)))',
    columnMeta: [{ name: 'Body', type: 'object' as const }],
    input:
      '{"caller":"github.com/cloudzero/cloudzero-agent/app/domain/shipper/shipper.go:289","level":"info","message":"Successfully ran the shipper cycle","time":"2026-10-18T00:00:03Z","version":"5d05872b1f292e4bf481c61b187494b9bafff6a8.1.2.10-2026-03-24_02:00:46PM"}',
    expected:
      '9bf1e18eb79cfe32fa7abb7c2b5370085a73eb299ffaaa526393084c8681c0b8',
    whereKind: 'json',
  },
  '600-char string': {
    clickHouse: "lower(hex(SHA256(repeat('a', 600))))",
    columnMeta: [{ name: 'description', type: 'string' as const }],
    input: 'a'.repeat(600),
    expected:
      'ba35c170729417f1499e0886e7e12fcdb4ab00ad411110ae1e888c766d4ed70d',
    whereKind: 'leftUtf8',
  },
  '2000-char string truncated to 1000 code points': {
    clickHouse: "lower(hex(SHA256(leftUTF8(repeat('a', 2000), 1000))))",
    columnMeta: [{ name: 'description', type: 'string' as const }],
    input: 'a'.repeat(2000),
    expected:
      '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
    whereKind: 'leftUtf8',
  },
  '600 emoji code points': {
    clickHouse: "lower(hex(SHA256(leftUTF8(repeat('😀', 600), 1000))))",
    columnMeta: [{ name: 'description', type: 'string' as const }],
    input: '😀'.repeat(600),
    expected:
      '7f22fd88b289648f5f2a8f290d1010a0cefcf260777d613f34f9fb7948db3e43',
    whereKind: 'leftUtf8',
  },
};

function sha256RowWhere(
  columnName: string,
  whereKind: Sha256WhereKind,
  hash: string,
): string {
  if (whereKind === 'json') {
    return `lower(hex(SHA256(toString(${columnName}))))='${hash}'`;
  }
  return `lower(hex(SHA256(leftUTF8(${columnName}, 1000))))='${hash}'`;
}

function jsTypeForSha256Column(column: ColumnMeta): JSDataType {
  return columnJsType(column) ?? JSDataType.String;
}

function columnMapForSha256TestCase(testCase: Sha256TestCase) {
  const column = testCase.columnMeta[0]!;
  const { name } = column;
  return new Map([
    [
      name,
      {
        ...column,
        valueExpr: name,
        jsType: jsTypeForSha256Column(column),
      },
    ],
  ]);
}

describe('SHA256 matches ClickHouse lower(hex(SHA256(...)))', () => {
  it.each(Object.entries(SHA256_TEST_CASES))(
    'matches ClickHouse for %s',
    (_label, testCase) => {
      const inputForHash =
        testCase.whereKind === 'leftUtf8'
          ? leftUtf8Prefix(testCase.input, LEFT_UTF8_HASH_CODE_POINTS)
          : testCase.input;
      expect(SHA256(inputForHash).toString()).toBe(testCase.expected);
    },
  );
});

describe('processRowToWhereClause', () => {
  it('should handle string columns', () => {
    const columnMap = new Map([
      [
        'name',
        {
          name: 'name',
          type: 'string' as const,
          valueExpr: 'name',
          jsType: JSDataType.String,
        },
      ],
    ]);

    const row = { name: 'test' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe("name='test'");
  });

  it('should handle date columns', () => {
    const columnMap = new Map([
      [
        'created_at',
        {
          name: 'created_at',
          type: 'string' as const,
          hint: 'datetime' as const,
          valueExpr: 'created_at',
          jsType: JSDataType.Date,
        },
      ],
    ]);

    const row = { created_at: '2024-01-01T00:00:00Z' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe(
      "created_at=parseDateTime64BestEffort('2024-01-01T00:00:00Z', 9)",
    );
  });

  it('should handle array columns', () => {
    const columnMap = new Map([
      [
        'tags',
        {
          name: 'tags',
          type: 'array' as const,
          items: { type: 'string' as const },
          valueExpr: 'tags',
          jsType: JSDataType.Array,
        },
      ],
    ]);

    const row = { tags: ['tag1', 'tag2'] };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe("tags=JSONExtract('tag1', 'tag2', 'array')");
  });

  it('should handle map columns', () => {
    const columnMap = new Map([
      [
        'attributes',
        {
          name: 'attributes',
          type: 'object' as const,
          hint: 'map' as const,
          valueExpr: 'attributes',
          jsType: JSDataType.Map,
        },
      ],
    ]);

    const row = { attributes: { key: 'value' } };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe("attributes=JSONExtract(`key` = 'value', 'object')");
  });

  it.each(Object.entries(SHA256_TEST_CASES))(
    'SHA256 row WHERE matches ClickHouse for %s',
    (_label, testCase) => {
      const columnName = testCase.columnMeta[0]!.name;
      const result = processRowToWhereClause(
        { [columnName]: testCase.input },
        columnMapForSha256TestCase(testCase),
      );

      expect(result).toBe(
        sha256RowWhere(columnName, testCase.whereKind, testCase.expected),
      );
    },
  );

  it('should handle Dynamic columns with null value', () => {
    const columnMap = new Map([
      [
        'dynamic_field',
        {
          name: 'dynamic_field',
          type: 'object' as const,
          valueExpr: 'dynamic_field',
          jsType: JSDataType.Dynamic,
        },
      ],
    ]);

    const row = { dynamic_field: 'null' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe('isNull(dynamic_field)');
  });

  it('should handle Dynamic columns with a null value on a quoted name', () => {
    const columnMap = new Map([
      [
        'x-host-header',
        {
          name: 'x-host-header',
          type: 'object' as const,
          valueExpr: '`x-host-header`',
          jsType: JSDataType.Dynamic,
        },
      ],
      [
        'lowered',
        {
          name: 'lowered',
          type: 'object' as const,
          valueExpr: 'lower(Body)',
          jsType: JSDataType.Dynamic,
        },
      ],
    ]);

    const row = { 'x-host-header': 'null', lowered: 'null' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe('isNull(`x-host-header`) AND isNull(lower(Body))');
  });

  it('should handle Dynamic columns with quoted string', () => {
    const columnMap = new Map([
      [
        'dynamic_field',
        {
          name: 'dynamic_field',
          type: 'object' as const,
          valueExpr: 'dynamic_field',
          jsType: JSDataType.Dynamic,
        },
      ],
    ]);

    const row = { dynamic_field: '"quoted_value"' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe(
      "toJSONString(dynamic_field) = coalesce(toJSONString(JSONExtract('\\\"quoted_value\\\"', 'Dynamic')), toJSONString('\\\"quoted_value\\\"'))",
    );
  });

  it('should handle Dynamic columns with escaped values', () => {
    const columnMap = new Map([
      [
        'dynamic_field',
        {
          name: 'dynamic_field',
          type: 'object' as const,
          valueExpr: 'dynamic_field',
          jsType: JSDataType.Dynamic,
        },
      ],
    ]);

    const row = { dynamic_field: '{\\"took\\":7, not a valid json' };
    const result = processRowToWhereClause(row, columnMap);
    expect(result).toBe(
      "toJSONString(dynamic_field) = coalesce(toJSONString(JSONExtract('{\\\\\\\"took\\\\\\\":7, not a valid json', 'Dynamic')), toJSONString('{\\\\\\\"took\\\\\\\":7, not a valid json'))",
    );
  });

  it('should handle Dynamic columns with nested values', () => {
    const columnMap = new Map([
      [
        'dynamic_field',
        {
          name: 'dynamic_field',
          type: 'object' as const,
          valueExpr: 'dynamic_field',
          jsType: JSDataType.Dynamic,
        },
      ],
    ]);

    const row = { dynamic_field: "{'foo': {'bar': 'baz'}}" };
    const result = processRowToWhereClause(row, columnMap);
    expect(result).toBe(
      "toJSONString(dynamic_field) = coalesce(toJSONString(JSONExtract('{\\'foo\\': {\\'bar\\': \\'baz\\'}}', 'Dynamic')), toJSONString('{\\'foo\\': {\\'bar\\': \\'baz\\'}}'))",
    );
  });

  it('should handle Dynamic columns with array values', () => {
    const columnMap = new Map([
      [
        'dynamic_field',
        {
          name: 'dynamic_field',
          type: 'object' as const,
          valueExpr: 'dynamic_field',
          jsType: JSDataType.Dynamic,
        },
      ],
    ]);

    const row = { dynamic_field: "['foo', 'bar']" };
    const result = processRowToWhereClause(row, columnMap);
    expect(result).toBe(
      "toJSONString(dynamic_field) = coalesce(toJSONString(JSONExtract('[\\'foo\\', \\'bar\\']', 'Dynamic')), toJSONString('[\\'foo\\', \\'bar\\']'))",
    );
  });

  it('should handle multiple columns with AND', () => {
    const columnMap = new Map([
      [
        'name',
        {
          name: 'name',
          type: 'string' as const,
          valueExpr: 'name',
          jsType: JSDataType.String,
        },
      ],
      [
        'age',
        {
          name: 'age',
          type: 'number' as const,
          hint: 'integer' as const,
          valueExpr: 'age',
          jsType: JSDataType.Number,
        },
      ],
    ]);

    const row = { name: 'test', age: 25 };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe("name='test' AND age=25");
  });

  it('should use custom valueExpr when provided', () => {
    const columnMap = new Map([
      [
        'alias_name',
        {
          name: 'alias_name',
          type: 'string' as const,
          valueExpr: 'original_column',
          jsType: JSDataType.String,
        },
      ],
    ]);

    const row = { alias_name: 'test' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe("original_column='test'");
  });

  it('should handle Tuple columns', () => {
    const columnMap = new Map([
      [
        'coordinates',
        {
          name: 'coordinates',
          type: 'array' as const,
          valueExpr: 'coordinates',
          jsType: JSDataType.Tuple,
        },
      ],
    ]);

    const row = { coordinates: '{"s": "city", "i": 123}' };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe(
      'toJSONString(coordinates)=\'{\\"s\\": \\"city\\", \\"i\\": 123}\'',
    );
  });

  it('should handle null value on Date column', () => {
    const columnMap = new Map([
      [
        'event_created',
        {
          name: 'event_created',
          type: 'string' as const,
          hint: 'datetime' as const,
          valueExpr: 'event_created',
          jsType: JSDataType.Date,
        },
      ],
    ]);

    const row = { event_created: null };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe('isNull(event_created)');
  });

  it('should handle null value in default block', () => {
    const columnMap = new Map([
      [
        'name',
        {
          name: 'name',
          type: 'string' as const,
          valueExpr: 'name',
          jsType: JSDataType.String,
        },
      ],
    ]);

    const row = { name: null };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe('isNull(name)');
  });

  it('should handle undefined value in default block', () => {
    const columnMap = new Map([
      [
        'description',
        {
          name: 'description',
          type: 'string' as const,
          valueExpr: 'description',
          jsType: JSDataType.String,
        },
      ],
    ]);

    const row = { description: undefined };
    const result = processRowToWhereClause(row, columnMap);

    expect(result).toBe('isNull(description)');
  });

  it('skips columns whose type is not yet in metadata', () => {
    const columnMap = new Map();
    const row = { unknown_column: 'test' };
    expect(processRowToWhereClause(row, columnMap)).toBe('');
  });

  it('skips columns whose valueExpr is missing', () => {
    const columnMap = new Map([
      [
        'test',
        {
          name: 'test',
          type: 'string' as const,
          valueExpr: null as any,
          jsType: JSDataType.String,
        },
      ],
    ]);
    const row = { test: 'value' };
    expect(processRowToWhereClause(row, columnMap)).toBe('');
  });
});

describe('useRowWhere', () => {
  it('should return a function that processes rows', () => {
    const meta: ColumnMeta[] = [
      { name: 'id', type: 'string' as const },
      { name: 'status', type: 'string' as const },
    ];

    const { result } = renderHook(() => useRowWhere({ meta }));

    expect(typeof result.current).toBe('function');
  });

  it('should handle rows with meta', () => {
    const meta: ColumnMeta[] = [
      { name: 'id', type: 'string' as const },
      { name: 'status', type: 'string' as const },
    ];

    const { result } = renderHook(() => useRowWhere({ meta }));

    const row = { id: '123', status: 'active' };
    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).toBe("id='123' AND status='active'");
    expect(rowWhereResult.aliasWith).toEqual([]);
  });

  it('should handle aliasMap correctly', () => {
    const meta: ColumnMeta[] = [
      { name: 'user_id', type: 'string' as const },
      { name: 'user_status', type: 'string' as const },
    ];

    const aliasMap = {
      user_id: 'users.id',
      user_status: 'users.status',
    };

    const { result } = renderHook(() => useRowWhere({ meta, aliasMap }));

    const row = { user_id: '123', user_status: 'active' };
    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).toBe(
      "users.id='123' AND users.status='active'",
    );
    expect(rowWhereResult.aliasWith).toEqual([
      {
        name: 'user_id',
        sql: { sql: 'users.id', params: {} },
        isSubquery: false,
      },
      {
        name: 'user_status',
        sql: { sql: 'users.status', params: {} },
        isSubquery: false,
      },
    ]);
  });

  it('should use column name when alias not found in aliasMap', () => {
    const meta: ColumnMeta[] = [
      { name: 'id', type: 'string' as const },
      { name: 'status', type: 'string' as const },
    ];

    const aliasMap = {
      id: 'users.id',
      // status is not in aliasMap
    };

    const { result } = renderHook(() => useRowWhere({ meta, aliasMap }));

    const row = { id: '123', status: 'active' };
    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).toBe("users.id='123' AND status='active'");
    expect(rowWhereResult.aliasWith).toEqual([
      { name: 'id', sql: { sql: 'users.id', params: {} }, isSubquery: false },
    ]);
  });

  it('should quote column names that are not bare identifiers', () => {
    const meta: ColumnMeta[] = [
      { name: 'x-host-header', type: 'string' as const },
      { name: "ResourceAttributes['service.name']", type: 'string' as const },
    ];

    const { result } = renderHook(() => useRowWhere({ meta, aliasMap: {} }));

    const row = {
      'x-host-header': '136.124.33.174',
      "ResourceAttributes['service.name']": 'api',
    };
    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).toBe(
      "`x-host-header`='136.124.33.174' AND ResourceAttributes['service.name']='api'",
    );
  });

  it('should not quote a projected literal', () => {
    const meta: ColumnMeta[] = [
      { name: '1', type: 'number' as const, hint: 'integer' as const },
    ];

    const { result } = renderHook(() => useRowWhere({ meta, aliasMap: {} }));

    expect(result.current({ '1': 1 }).where).toBe('1=1');
  });

  it('should prefer the alias expression over quoting the column name', () => {
    const meta: ColumnMeta[] = [
      { name: 'x-host-header', type: 'string' as const },
    ];

    const aliasMap = { 'x-host-header': 'client_ip' };

    const { result } = renderHook(() => useRowWhere({ meta, aliasMap }));

    const rowWhereResult = result.current({
      'x-host-header': '136.124.33.174',
    });

    expect(rowWhereResult.where).toBe("client_ip='136.124.33.174'");
    expect(rowWhereResult.aliasWith).toEqual([
      {
        name: 'x-host-header',
        sql: { sql: 'client_ip', params: {} },
        isSubquery: false,
      },
    ]);
  });

  it('should handle undefined alias values in aliasMap', () => {
    const meta: ColumnMeta[] = [
      { name: 'id', type: 'string' as const },
      { name: 'status', type: 'string' as const },
    ];

    const aliasMap = {
      id: 'users.id',
      status: undefined,
    };

    const { result } = renderHook(() => useRowWhere({ meta, aliasMap }));

    const row = { id: '123', status: 'active' };
    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).toBe("users.id='123' AND status='active'");
    expect(rowWhereResult.aliasWith).toEqual([
      { name: 'id', sql: { sql: 'users.id', params: {} }, isSubquery: false },
    ]);
  });

  it('should memoize the column map', () => {
    const meta: ColumnMeta[] = [{ name: 'id', type: 'string' as const }];

    const { result, rerender } = renderHook(props => useRowWhere(props), {
      initialProps: { meta },
    });

    const firstCallback = result.current;

    // Rerender with same props
    rerender({ meta });

    const secondCallback = result.current;

    // Callback should be the same reference
    expect(firstCallback).toBe(secondCallback);
  });

  it('should update callback when meta changes', () => {
    const meta1: ColumnMeta[] = [{ name: 'id', type: 'string' as const }];

    const meta2: ColumnMeta[] = [
      { name: 'id', type: 'string' as const },
      { name: 'status', type: 'string' as const },
    ];

    const { result, rerender } = renderHook(props => useRowWhere(props), {
      initialProps: { meta: meta1 },
    });

    const firstCallback = result.current;

    // Rerender with different meta
    rerender({ meta: meta2 });

    const secondCallback = result.current;

    // Callback should be different
    expect(firstCallback).not.toBe(secondCallback);
  });

  it('should handle empty meta', () => {
    const { result } = renderHook(() => useRowWhere({ meta: [] }));

    const row = { id: '123' };

    expect(result.current(row)).toEqual({ where: '', aliasWith: [] });
  });

  it('should handle undefined meta', () => {
    const { result } = renderHook(() => useRowWhere({ meta: undefined }));

    const row = { id: '123' };

    expect(result.current(row)).toEqual({ where: '', aliasWith: [] });
  });

  it('should filter to only primaryKeyColumns when provided', () => {
    const meta: ColumnMeta[] = [
      { name: 'Timestamp', type: 'string' as const, hint: 'datetime' as const },
      { name: 'ServiceName', type: 'string' as const },
      { name: 'Body', type: 'string' as const },
      { name: '__cbt_pk_id', type: 'string' as const },
    ];

    const primaryKeyColumns = new Set([
      'Timestamp',
      'ServiceName',
      '__cbt_pk_id',
    ]);

    const { result } = renderHook(() =>
      useRowWhere({ meta, primaryKeyColumns }),
    );

    const row = {
      Timestamp: '2024-01-01T00:00:00Z',
      ServiceName: 'my-service',
      Body: 'a very long log message that should not be in the WHERE clause',
      __cbt_pk_id: 'abc123',
    };
    const rowWhereResult = result.current(row);

    // Body should NOT be in the WHERE clause
    expect(rowWhereResult.where).not.toContain('Body');
    expect(rowWhereResult.where).toContain('Timestamp');
    expect(rowWhereResult.where).toContain('ServiceName');
    expect(rowWhereResult.where).toContain('__cbt_pk_id');
  });

  it('should use all columns when primaryKeyColumns is not provided', () => {
    const meta: ColumnMeta[] = [
      { name: 'id', type: 'string' as const },
      { name: 'Body', type: 'string' as const },
    ];

    const { result } = renderHook(() => useRowWhere({ meta }));

    const row = { id: '123', Body: 'hello' };
    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).toBe("id='123' AND Body='hello'");
  });

  // Tests matching actual ClickHouse schemas in docker/otel-collector/schema/seed/
  // These simulate the full row data a user would see and verify that only
  // PK + partition + block columns end up in the WHERE clause.

  it('otel_logs schema: only PK/partition/block columns in WHERE, Body and SeverityText excluded', () => {
    // meta only contains actual columns — expression-based PK entries like
    // toStartOfFiveMinutes(Timestamp) don't appear as result columns.
    const meta: ColumnMeta[] = [
      { name: 'Timestamp', type: 'string' as const, hint: 'datetime' as const },
      { name: 'ServiceName', type: 'string' as const },
      { name: 'SeverityText', type: 'string' as const },
      { name: 'Body', type: 'string' as const },
      {
        name: '_block_number',
        type: 'number' as const,
        hint: 'unsigned' as const,
      },
      {
        name: '_block_offset',
        type: 'number' as const,
        hint: 'unsigned' as const,
      },
    ];

    // primaryKeyColumns includes expression names from the raw PK even though
    // they won't match any row key — the filter silently skips them.
    const primaryKeyColumns = new Set([
      'Timestamp',
      'ServiceName',
      'toDate(Timestamp)',
      'toStartOfFiveMinutes(Timestamp)',
      '_block_number',
      '_block_offset',
    ]);

    const { result } = renderHook(() =>
      useRowWhere({ meta, primaryKeyColumns }),
    );

    const row = {
      Timestamp: '2026-05-20T21:20:00.123456789Z',
      ServiceName: 'api-server',
      SeverityText: 'ERROR',
      Body: 'Connection refused to downstream service after 30s timeout',
      _block_number: '2668',
      _block_offset: '4',
    };

    const rowWhereResult = result.current(row);

    // Non-PK columns must NOT appear
    expect(rowWhereResult.where).not.toContain('Body');
    expect(rowWhereResult.where).not.toContain('SeverityText');

    // Actual PK column references and block columns must appear
    expect(rowWhereResult.where).toContain('Timestamp');
    expect(rowWhereResult.where).toContain('ServiceName');
    expect(rowWhereResult.where).toContain('_block_number');
    expect(rowWhereResult.where).toContain('_block_offset');
  });

  it('otel_traces schema: only PK/partition/block columns in WHERE, Duration and StatusCode excluded', () => {
    const meta: ColumnMeta[] = [
      { name: 'Timestamp', type: 'string' as const, hint: 'datetime' as const },
      { name: 'ServiceName', type: 'string' as const },
      { name: 'SpanName', type: 'string' as const },
      { name: 'Duration', type: 'number' as const, hint: 'integer' as const },
      { name: 'StatusCode', type: 'string' as const },
      {
        name: '_block_number',
        type: 'number' as const,
        hint: 'unsigned' as const,
      },
      {
        name: '_block_offset',
        type: 'number' as const,
        hint: 'unsigned' as const,
      },
    ];

    const primaryKeyColumns = new Set([
      'Timestamp',
      'ServiceName',
      'SpanName',
      'toDate(Timestamp)',
      'toDateTime(Timestamp)',
      '_block_number',
      '_block_offset',
    ]);

    const { result } = renderHook(() =>
      useRowWhere({ meta, primaryKeyColumns }),
    );

    const row = {
      Timestamp: '2026-05-20T21:20:00.123456789Z',
      ServiceName: 'api-server',
      SpanName: 'GET /api/users',
      Duration: '150000000',
      StatusCode: 'STATUS_CODE_ERROR',
      _block_number: '100',
      _block_offset: '7',
    };

    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).not.toContain('Duration');
    expect(rowWhereResult.where).not.toContain('StatusCode');

    expect(rowWhereResult.where).toContain('ServiceName');
    expect(rowWhereResult.where).toContain('SpanName');
    expect(rowWhereResult.where).toContain('_block_number');
    expect(rowWhereResult.where).toContain('_block_offset');
  });

  it('otel_logs schema with __cbt_pk_id in PK: hash column included, Body excluded', () => {
    const meta: ColumnMeta[] = [
      { name: 'Timestamp', type: 'string' as const, hint: 'datetime' as const },
      { name: 'ServiceName', type: 'string' as const },
      { name: 'SeverityText', type: 'string' as const },
      { name: 'Body', type: 'string' as const },
      { name: '__cbt_pk_id', type: 'string' as const },
      {
        name: '_block_number',
        type: 'number' as const,
        hint: 'unsigned' as const,
      },
      {
        name: '_block_offset',
        type: 'number' as const,
        hint: 'unsigned' as const,
      },
    ];

    const primaryKeyColumns = new Set([
      'Timestamp',
      'ServiceName',
      '__cbt_pk_id',
      'toDate(Timestamp)',
      'toStartOfFiveMinutes(Timestamp)',
      '_block_number',
      '_block_offset',
    ]);

    const { result } = renderHook(() =>
      useRowWhere({ meta, primaryKeyColumns }),
    );

    const row = {
      Timestamp: '2026-05-20T21:20:00.123456789Z',
      ServiceName: 'api-server',
      SeverityText: 'INFO',
      Body: 'Request completed successfully with 200 OK',
      __cbt_pk_id: 'a1b2c3d4e5f6',
      _block_number: '500',
      _block_offset: '12',
    };

    const rowWhereResult = result.current(row);

    expect(rowWhereResult.where).not.toContain('Body');
    expect(rowWhereResult.where).not.toContain('SeverityText');

    expect(rowWhereResult.where).toContain('Timestamp');
    expect(rowWhereResult.where).toContain('__cbt_pk_id');
    expect(rowWhereResult.where).toContain('ServiceName');
    expect(rowWhereResult.where).toContain('_block_number');
    expect(rowWhereResult.where).toContain('_block_offset');
  });
});
