import {
  arrayOf,
  BOOLEAN_TYPE,
  type ColumnType,
  DATETIME_TYPE,
  FLOAT_TYPE,
  INTEGER_TYPE,
  MAP_TYPE,
  OBJECT_TYPE,
  STRING_TYPE,
} from '@/couchbase/columnType';
import {
  encodeRow,
  encodeValue,
  inferColumnType,
  inferMeta,
  widenType,
} from '@/couchbase/inferMeta';

describe('inferColumnType', () => {
  it.each<[string, unknown[], ColumnType]>([
    [
      'ISO date-times',
      ['2026-01-01T00:00:00Z', '2026-01-01T00:00:00.123456789+05:30'],
      DATETIME_TYPE,
    ],
    [
      'date-time without zone is a string',
      ['2026-01-01T00:00:00'],
      STRING_TYPE,
    ],
    ['other strings', ['a', '2026-01-01T00:00:00Z'], STRING_TYPE],
    ['integers', [1, -2, 0], INTEGER_TYPE],
    ['bigint', [BigInt(5)], INTEGER_TYPE],
    ['any non-integer', [1, 2.5], FLOAT_TYPE],
    ['integer beyond 64 bits', [1e20], FLOAT_TYPE],
    ['booleans', [true, false], BOOLEAN_TYPE],
    ['string-valued objects', [{ a: 'x' }, { b: 'y' }], MAP_TYPE],
    ['other objects', [{ a: 'x' }, { b: 1 }], OBJECT_TYPE],
    ['arrays of ints', [[1, 2], [3]], arrayOf(INTEGER_TYPE)],
    ['arrays of strings', [['a'], []], arrayOf(STRING_TYPE)],
    ['empty arrays', [[], []], arrayOf(STRING_TYPE)],
    ['mixed arrays', [[1, 'a']], arrayOf(OBJECT_TYPE)],
    ['nested arrays', [[[1]]], arrayOf(OBJECT_TYPE)],
    ['mixed kinds', [1, 'a'], STRING_TYPE],
    ['no values', [], { type: 'null' }],
    ['only nulls', [null, null], { type: 'null' }],
    ['nulls do not change the type of ints', [1, null], INTEGER_TYPE],
    [
      'nulls do not change the type of dates',
      [null, '2026-01-01T00:00:00Z'],
      DATETIME_TYPE,
    ],
    ['arrays with nulls', [[1], null], arrayOf(INTEGER_TYPE)],
    ['maps with nulls', [{ a: 'b' }, null], MAP_TYPE],
    ['objects with nulls', [{ a: 1 }, null], OBJECT_TYPE],
  ])('%s', (_name, values, type) => {
    expect(inferColumnType(values)).toEqual(type);
  });
});

describe('widenType', () => {
  it.each<[string, ColumnType, ColumnType, ColumnType]>([
    ['same', INTEGER_TYPE, INTEGER_TYPE, INTEGER_TYPE],
    ['integer and float', INTEGER_TYPE, FLOAT_TYPE, FLOAT_TYPE],
    ['float and integer', FLOAT_TYPE, INTEGER_TYPE, FLOAT_TYPE],
    ['integer and string', INTEGER_TYPE, STRING_TYPE, STRING_TYPE],
    ['boolean and integer', BOOLEAN_TYPE, INTEGER_TYPE, STRING_TYPE],
    ['null yields to anything', { type: 'null' }, FLOAT_TYPE, FLOAT_TYPE],
    ['anything absorbs null', INTEGER_TYPE, { type: 'null' }, INTEGER_TYPE],
    ['object and map', OBJECT_TYPE, MAP_TYPE, STRING_TYPE],
    [
      'arrays of different items',
      arrayOf(INTEGER_TYPE),
      arrayOf(STRING_TYPE),
      STRING_TYPE,
    ],
  ])('%s', (_name, a, b, out) => {
    expect(widenType(a, b)).toEqual(out);
  });
});

describe('inferMeta', () => {
  it('orders hinted columns first, then first-seen keys', () => {
    const meta = inferMeta(
      [
        { b: 1, a: 'x' },
        { c: true, a: 'y' },
      ],
      { columns: ['c', 'z'] },
    );
    expect(meta.map(m => m.name)).toEqual(['c', 'z', 'b', 'a']);
    expect(meta.find(m => m.name === 'z')?.type).toBe('null');
  });

  it('excludes MISSING values from inference', () => {
    expect(inferMeta([{ a: 1 }, { b: 2 }])).toEqual([
      { name: 'a', ...INTEGER_TYPE },
      { name: 'b', ...INTEGER_TYPE },
    ]);
  });

  it('applies columnTypes overrides', () => {
    expect(
      inferMeta([{ ts: 1700000000000 }], {
        columnTypes: { ts: DATETIME_TYPE },
      }),
    ).toEqual([{ name: 'ts', ...DATETIME_TYPE }]);
  });
});

describe('encodeValue', () => {
  it('encodes 64-bit integers as decimal strings', () => {
    expect(encodeValue(INTEGER_TYPE, 42)).toBe('42');
    expect(encodeValue({ type: 'number', hint: 'unsigned' }, BigInt(7))).toBe(
      '7',
    );
    expect(encodeValue(INTEGER_TYPE, '9')).toBe('9');
    expect(encodeValue(INTEGER_TYPE, true)).toBe('true');
  });

  it('stringifies non-strings in string columns', () => {
    expect(encodeValue(STRING_TYPE, { a: 1 })).toBe('{"a":1}');
    expect(encodeValue(STRING_TYPE, 5)).toBe('5');
    expect(encodeValue(STRING_TYPE, 'x')).toBe('x');
  });

  it('maps null and missing to null', () => {
    expect(encodeValue(INTEGER_TYPE, null)).toBeNull();
    expect(encodeValue(STRING_TYPE, undefined)).toBeNull();
  });

  it('passes other types through', () => {
    const obj = { a: 'b' };
    expect(encodeValue(MAP_TYPE, obj)).toBe(obj);
    expect(encodeValue(FLOAT_TYPE, 1.5)).toBe(1.5);
    expect(encodeValue(BOOLEAN_TYPE, false)).toBe(false);
    expect(encodeValue(DATETIME_TYPE, '2026-01-01T00:00:00Z')).toBe(
      '2026-01-01T00:00:00Z',
    );
  });

  it('encodeRow fills missing columns with null and keeps undescribed keys', () => {
    expect(
      encodeRow(
        [
          { name: 'a', ...INTEGER_TYPE },
          { name: 'b', ...STRING_TYPE },
        ],
        { a: 1, extra: true },
      ),
    ).toEqual({ a: '1', b: null, extra: true });
  });
});
