import { z } from 'zod';

/**
 * The one column-type vocabulary. Query responses, field metadata and the
 * describe tools all report columns in these terms.
 */

/** Values of SQL++ TYPE(), per the Couchbase type functions reference. */
export const SQLPP_TYPES = [
  'missing',
  'null',
  'boolean',
  'number',
  'string',
  'array',
  'object',
  'binary',
] as const;
export type SqlppType = (typeof SQLPP_TYPES)[number];

/**
 * Refinement the UI needs and TYPE() cannot give. `category` marks a string
 * column worth listing by default in the search sidebar (a small set of
 * distinct values, such as a service name or severity).
 */
export const SQLPP_TYPE_HINTS = [
  'integer',
  'unsigned',
  'float',
  'datetime',
  'map',
  'category',
] as const;
export type SqlppTypeHint = (typeof SQLPP_TYPE_HINTS)[number];

/** A type without a name: what an array element or a bare field is. */
export type ColumnType = {
  type: SqlppType;
  hint?: SqlppTypeHint;
  /** Element type of an `array`; absent when elements are mixed or unknown. */
  items?: ColumnType;
};

export type ColumnMeta = ColumnType & { name: string };

export const ColumnTypeSchema: z.ZodType<ColumnType> = z.lazy(() =>
  z.object({
    type: z.enum(SQLPP_TYPES),
    hint: z.enum(SQLPP_TYPE_HINTS).optional(),
    items: ColumnTypeSchema.optional(),
  }),
);

export const ColumnMetaSchema: z.ZodType<ColumnMeta> = z.lazy(() =>
  z.object({
    name: z.string(),
    type: z.enum(SQLPP_TYPES),
    hint: z.enum(SQLPP_TYPE_HINTS).optional(),
    items: ColumnTypeSchema.optional(),
  }),
);

type Typed = Pick<ColumnType, 'type' | 'hint'>;

export const STRING_TYPE: ColumnType = { type: 'string' };
export const CATEGORY_TYPE: ColumnType = { type: 'string', hint: 'category' };
export const DATETIME_TYPE: ColumnType = { type: 'string', hint: 'datetime' };
export const INTEGER_TYPE: ColumnType = { type: 'number', hint: 'integer' };
export const UNSIGNED_TYPE: ColumnType = { type: 'number', hint: 'unsigned' };
export const FLOAT_TYPE: ColumnType = { type: 'number', hint: 'float' };
export const BOOLEAN_TYPE: ColumnType = { type: 'boolean' };
export const MAP_TYPE: ColumnType = { type: 'object', hint: 'map' };
export const OBJECT_TYPE: ColumnType = { type: 'object' };

export const arrayOf = (items?: ColumnType): ColumnType =>
  items ? { type: 'array', items } : { type: 'array' };

/** A hint can outlive a NULL-only result, so it counts as much as the type. */
export function isNumericColumn(c: Typed): boolean {
  return (
    c.type === 'number' ||
    c.hint === 'integer' ||
    c.hint === 'unsigned' ||
    c.hint === 'float'
  );
}

/** 64-bit integers travel as decimal strings; see `encodeValue`. */
export function isIntegerColumn(c: Typed): boolean {
  return c.hint === 'integer' || c.hint === 'unsigned';
}

/** An ISO-8601 timestamp in a string. */
export function isDateColumn(c: Typed): boolean {
  return c.type === 'string' && c.hint === 'datetime';
}

export function isMapColumn(c: Typed): boolean {
  return c.type === 'object' && c.hint === 'map';
}

export function isCategoryColumn(c: Typed): boolean {
  return c.type === 'string' && c.hint === 'category';
}

export function isStringColumn(c: Typed): boolean {
  return c.type === 'string' && c.hint !== 'datetime';
}

/** Drops the name, keeping what describes the values. */
export function columnTypeOf(c: ColumnMeta): ColumnType {
  const { name: _name, ...rest } = c;
  return rest;
}
