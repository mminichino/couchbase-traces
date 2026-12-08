import {
  arrayOf,
  BOOLEAN_TYPE,
  type ColumnMeta,
  type ColumnType,
  DATETIME_TYPE,
  FLOAT_TYPE,
  INTEGER_TYPE,
  isIntegerColumn,
  MAP_TYPE,
  OBJECT_TYPE,
  STRING_TYPE,
} from './columnType';

// Anchored with bounded repetition only, so matching is linear.

const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const ISO_FRACTION_RE = /^\.\d{1,9}/;
const ISO_ZONE_RE = /^(?:Z|[+-]\d{2}:?\d{2})$/;

/** `YYYY-MM-DDTHH:MM:SS`, optional 1-9 digit fraction, then `Z` or an offset. */
export function isIsoDateTime(v: string): boolean {
  const head = ISO_DATETIME_RE.exec(v);
  if (head == null) return false;
  const rest = v.slice(head[0].length);
  const fraction = ISO_FRACTION_RE.exec(rest);
  return ISO_ZONE_RE.test(fraction ? rest.slice(fraction[0].length) : rest);
}
// 2^63; doubles cannot represent 2^63 - 1 exactly.
const INT64_LIMIT = 2 ** 63;

type Kind =
  | 'datetime'
  | 'string'
  | 'int'
  | 'float'
  | 'bool'
  | 'object'
  | 'array';

function kindOf(v: unknown): Kind {
  if (typeof v === 'string') {
    return isIsoDateTime(v) ? 'datetime' : 'string';
  }
  if (typeof v === 'number') {
    return Number.isInteger(v) && Math.abs(v) < INT64_LIMIT ? 'int' : 'float';
  }
  if (typeof v === 'bigint') return 'int';
  if (typeof v === 'boolean') return 'bool';
  if (Array.isArray(v)) return 'array';
  return 'object';
}

function arrayInnerType(elements: unknown[]): ColumnType {
  const nonNull = elements.filter(e => e != null);
  if (nonNull.length === 0) return STRING_TYPE;
  const kinds = new Set(nonNull.map(kindOf));
  if (kinds.has('array')) return OBJECT_TYPE;
  const inner = typeForNonNull(nonNull, kinds);
  return inner.type === 'string' && kinds.size > 1 && !onlyStrings(kinds)
    ? OBJECT_TYPE
    : inner;
}

function onlyStrings(kinds: Set<Kind>): boolean {
  return [...kinds].every(k => k === 'string' || k === 'datetime');
}

function typeForNonNull(values: unknown[], kinds: Set<Kind>): ColumnType {
  if (kinds.size === 1 && kinds.has('datetime')) return DATETIME_TYPE;
  if (onlyStrings(kinds)) return STRING_TYPE;
  if ([...kinds].every(k => k === 'int' || k === 'float')) {
    return kinds.has('float') ? FLOAT_TYPE : INTEGER_TYPE;
  }
  if (kinds.size === 1 && kinds.has('bool')) return BOOLEAN_TYPE;
  if (kinds.size === 1 && kinds.has('object')) {
    const allStringValues = values.every(
      o =>
        typeof o === 'object' &&
        o !== null &&
        Object.values(o).every(x => typeof x === 'string'),
    );
    return allStringValues ? MAP_TYPE : OBJECT_TYPE;
  }
  if (kinds.size === 1 && kinds.has('array')) {
    return arrayOf(
      arrayInnerType(values.flatMap(v => (Array.isArray(v) ? v : []))),
    );
  }
  return STRING_TYPE;
}

/**
 * Type of one column's values, MISSING and NULL excluded. A column with no
 * other value is `null`.
 */
export function inferColumnType(values: unknown[]): ColumnType {
  const nonNull = values.filter(v => v != null);
  if (nonNull.length === 0) return { type: 'null' };
  return typeForNonNull(nonNull, new Set(nonNull.map(kindOf)));
}

function sameType(a: ColumnType, b: ColumnType): boolean {
  if (a.type !== b.type || a.hint !== b.hint) return false;
  if (a.items == null || b.items == null) return a.items === b.items;
  return sameType(a.items, b.items);
}

export function widenType(a: ColumnType, b: ColumnType): ColumnType {
  if (a.type === 'null') return b;
  if (b.type === 'null' || sameType(a, b)) return a;
  const numeric = new Set([a.hint, b.hint]);
  if (numeric.size === 2 && numeric.has('integer') && numeric.has('float')) {
    return FLOAT_TYPE;
  }
  return STRING_TYPE;
}

export function inferMeta(
  rows: Record<string, unknown>[],
  hints?: { columns?: string[]; columnTypes?: Record<string, ColumnType> },
): ColumnMeta[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const c of hints?.columns ?? []) {
    if (!seen.has(c)) {
      seen.add(c);
      order.push(c);
    }
  }
  const values = new Map<string, unknown[]>();
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (!seen.has(k)) {
        seen.add(k);
        order.push(k);
      }
      let list = values.get(k);
      if (!list) {
        list = [];
        values.set(k, list);
      }
      list.push(v);
    }
  }
  const hinted = new Map(Object.entries(hints?.columnTypes ?? {}));
  return order.map(name => ({
    name,
    ...(hinted.get(name) ?? inferColumnType(values.get(name) ?? [])),
  }));
}

/**
 * Applies the JSON output conventions to one value. 64-bit integers, signed
 * or not, are decimal strings, so no precision is lost past 2^53; count
 * columns are `unsigned` (render/postprocess.ts).
 */
export function encodeValue(type: ColumnType, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (isIntegerColumn(type)) {
    if (typeof v === 'number' || typeof v === 'bigint') return String(v);
    return typeof v === 'string' ? v : JSON.stringify(v);
  }
  if (type.type === 'string' && type.hint !== 'datetime') {
    return typeof v === 'string' ? v : JSON.stringify(v);
  }
  return v;
}

export function encodeRow(
  meta: ColumnMeta[],
  row: Record<string, unknown>,
): Record<string, unknown> {
  const values = new Map(Object.entries(row));
  const out = new Map<string, unknown>();
  for (const column of meta) {
    out.set(column.name, encodeValue(column, values.get(column.name)));
  }
  // Keys not yet described by meta keep their raw value rather than vanish.
  for (const [k, v] of values) {
    if (!out.has(k)) out.set(k, v);
  }
  return Object.fromEntries(out);
}
