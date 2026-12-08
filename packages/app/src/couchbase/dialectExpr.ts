import { quoteIdent } from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';

// Couchbase is the only backend; the parameter stays so callers keep passing
// the connection kind through.
export type SqlDialect = 'couchbase';

/**
 * Map-key JSON extraction: `TOSTRING(DECODE_JSON(col.`object`).a.b)` when the
 * map value is a JSON string.
 */
export function jsonExtractString(
  mapAccess: string,
  path: string[],
  _dialect: SqlDialect = 'couchbase',
): string {
  const decoded = `DECODE_JSON(${mapAccess})`;
  const access = path.reduce(
    (expr, key) => `${expr}.${quoteIdent(key)}`,
    decoded,
  );
  return `TOSTRING(${access})`;
}

/** Map key access, SQL++ `` col.`key` ``. */
export function mapKeyAccess(
  column: string,
  key: string,
  _dialect: SqlDialect = 'couchbase',
): string {
  return `${quoteIdent(column)}.${quoteIdent(key)}`;
}

export function groupArrayExpr(
  x: string,
  _dialect: SqlDialect = 'couchbase',
): string {
  return `ARRAY_AGG(${x})`;
}

export function uuidExpr(_dialect: SqlDialect = 'couchbase'): string {
  return 'UUID()';
}

export function tupleElementExpr(
  tupleExpr: string,
  oneBasedIndex: number,
  _dialect: SqlDialect = 'couchbase',
): string {
  // SQL++ arrays are 0-based; callers number tuple elements from 1.
  return `${tupleExpr}[${oneBasedIndex - 1}]`;
}

/** SQL++ CTE that zips two arrays via UNNEST of indices (0-based). */
export function zipSeriesSqlpp({
  fromTable,
  groupColumn,
  valuesAlias,
  bucketsAlias = '__cbt_time_buckets',
}: {
  fromTable: string;
  groupColumn: string;
  valuesAlias: string;
  bucketsAlias?: string;
}): string {
  const g = quoteIdent(groupColumn);
  const v = quoteIdent(valuesAlias);
  const b = quoteIdent(bucketsAlias);
  const t = quoteIdent(fromTable);
  return `SELECT s.${g} AS ${g}, [s.${v}[i], s.${b}[i]] AS zipped FROM ${t} AS s UNNEST ARRAY_RANGE(0, ARRAY_LENGTH(s.${v}) - 1) AS i`;
}

/**
 * Whole minutes between two fixed instants. The bounds are literals, so
 * SQL++ gets the number itself.
 */
export function elapsedMinutesExpr(
  start: Date,
  end: Date,
  _dialect: SqlDialect = 'couchbase',
): string {
  return String(Math.trunc((end.getTime() - start.getTime()) / 60_000));
}

/**
 * A row's value for a Map group-by key built as `col['key']`. The result
 * column is named `arrayElement(col, 'key')` by older saved queries; the
 * SQL++ renderer keeps the expression text as its alias.
 */
export function groupByCell(
  row: Record<string, unknown>,
  column: string,
  key: string,
): string {
  const value =
    row[`arrayElement(${column}, '${key}')`] ?? row[`${column}['${key}']`];
  return value == null ? '' : String(value);
}

/**
 * Attributes of the first `exception` span event. Couchbase stores events as
 * an array of objects, so the miss case defaults to `{}`.
 */
export function spanExceptionAttributesExpr(
  events: string,
  _dialect: SqlDialect = 'couchbase',
): string {
  return `IFMISSINGORNULL(FIRST e.\`Attributes\` FOR e IN ${events} WHEN e.\`Name\` = 'exception' END, {})`;
}

/** A span's duration in milliseconds from its raw duration and precision. */
export function durationMsExpr(
  duration: string,
  precision: number | undefined,
  _dialect: SqlDialect = 'couchbase',
): string {
  return `IFMISSINGORNULL(TONUMBER(${duration}), 0) * 1000 / POWER(10, ${Number(precision ?? 9)})`;
}

/**
 * A stable string id per span. SQL++ has no hash of several values, and
 * joining the ids is as unique as hashing them.
 */
export function spanRowIdExpr(
  ids: [traceId: string, parentSpanId: string, spanId: string],
  _dialect: SqlDialect = 'couchbase',
): string {
  const parts = ids.map(id => `IFMISSINGORNULL(TOSTRING(${id}), '')`);
  return `CONCAT2(':', ${parts.join(', ')})`;
}

/** A constant string column. */
export function stringLiteralExpr(
  value: string,
  _dialect: SqlDialect = 'couchbase',
): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** `then` when `cond` is a non-empty string, else `otherwise`. */
export function ifNonEmptyThenExpr(
  cond: string,
  then: string,
  otherwise: string,
  _dialect: SqlDialect = 'couchbase',
): string {
  return `CASE WHEN ${cond} != '' THEN ${then} ELSE ${otherwise} END`;
}
