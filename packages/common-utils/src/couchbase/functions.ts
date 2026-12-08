import { timeBucketExpr } from '@/couchbase/time';

export { timeBucketExpr };
export * from './fn/quantile';
export * from './fn/scalar';

export type Mapping = {
  source: string;
  sqlpp: string;
  builder: string;
  notes: string;
};

/** Documented SQL++ for each non-SQL++ construct the renderer accepts. */
export const MAPPINGS: readonly Mapping[] = [
  { source: 'count()', sqlpp: 'COUNT(*)', builder: 'count', notes: '' },
  { source: 'count(x)', sqlpp: 'COUNT(x)', builder: 'countOf', notes: '' },
  {
    source: 'countIf',
    sqlpp: 'COUNT(CASE WHEN c THEN 1 END)',
    builder: 'countIf',
    notes: '',
  },
  {
    source: 'sumIf',
    sqlpp: 'IFNULL(SUM(CASE WHEN c THEN x END), 0)',
    builder: 'sumIf',
    notes: '',
  },
  {
    source: 'avgIf',
    sqlpp: 'AVG(CASE WHEN c THEN x END)',
    builder: 'aggIf',
    notes: 'AVG',
  },
  {
    source: 'minIf',
    sqlpp: 'MIN(CASE WHEN c THEN x END)',
    builder: 'aggIf',
    notes: 'MIN',
  },
  {
    source: 'maxIf',
    sqlpp: 'MAX(CASE WHEN c THEN x END)',
    builder: 'aggIf',
    notes: 'MAX',
  },
  {
    source: 'uniq',
    sqlpp: 'COUNT(DISTINCT x)',
    builder: 'uniq',
    notes: '',
  },
  {
    source: 'uniqExact',
    sqlpp: 'COUNT(DISTINCT x)',
    builder: 'uniq',
    notes: 'exact',
  },
  {
    source: 'quantile',
    sqlpp: 'linear interpolation over ARRAY_SORT(ARRAY_AGG(...))',
    builder: 'quantile',
    notes: 'exact; 1% tolerance vs approximate quantile',
  },
  {
    source: 'quantileIf',
    sqlpp: 'quantile with a CASE condition',
    builder: 'quantile',
    notes: '',
  },
  {
    source: 'quantiles',
    sqlpp: 'one quantile expression per level',
    builder: 'quantile',
    notes: '',
  },
  {
    source: 'quantileTDigestWeighted',
    sqlpp: 'exact linear interpolation',
    builder: 'quantile',
    notes: 't-digest is approximate',
  },
  {
    source: 'quantileTDigestWeightedIf',
    sqlpp: 'exact linear interpolation',
    builder: 'quantile',
    notes: '',
  },
  {
    source: 'argMax',
    sqlpp: 'MAX([t, x])[1]',
    builder: 'argMax',
    notes: '',
  },
  {
    source: 'argMin',
    sqlpp: 'MIN([t, x])[1]',
    builder: 'argMin',
    notes: '',
  },
  {
    source: 'any',
    sqlpp: 'MIN(x)',
    builder: 'anyValue',
    notes: 'deterministic stand-in for an arbitrary value',
  },
  {
    source: 'toStartOfInterval',
    sqlpp: 'MILLIS_TO_UTC(FLOOR(millis / bucket) * bucket, format)',
    builder: 'timeBucketExpr',
    notes: 'week and month use DATE_TRUNC_MILLIS',
  },
  {
    source: 'toStartOfFifteenMinutes',
    sqlpp: 'MILLIS_TO_UTC(FLOOR(millis / bucket) * bucket, format)',
    builder: 'timeBucketExpr',
    notes: '15 minute bucket',
  },
  {
    source: 'toUnixTimestamp',
    sqlpp: 'FLOOR(millis / 1000)',
    builder: 'toUnixSeconds',
    notes: '',
  },
  {
    source: 'toUnixTimestamp64Milli',
    sqlpp: 'millis',
    builder: 'toUnixMillis',
    notes: '',
  },
  {
    source: 'fromUnixTimestamp64Milli',
    sqlpp: 'MILLIS_TO_UTC(millis, format)',
    builder: 'timeBucketExpr',
    notes: 'format a millisecond instant',
  },
  {
    source: 'now',
    sqlpp: `NOW_UTC("${'1111-11-11T11:11:11.111Z'}")`,
    builder: 'nowIso',
    notes: '',
  },
  {
    source: 'arrayJoin',
    sqlpp: 'UNNEST arr AS alias',
    builder: 'unnest',
    notes: 'FROM clause',
  },
  {
    source: 'ARRAY JOIN',
    sqlpp: 'UNNEST arr AS alias',
    builder: 'unnest',
    notes: 'FROM clause',
  },
  {
    source: 'has',
    sqlpp: 'ARRAY_CONTAINS(arr, v)',
    builder: 'has',
    notes: '',
  },
  {
    source: 'hasAny',
    sqlpp: 'ANY x IN a SATISFIES x IN b END',
    builder: 'hasAny',
    notes: '',
  },
  {
    source: 'hasAll',
    sqlpp: 'EVERY x IN b SATISFIES x IN a END',
    builder: 'hasAll',
    notes: '',
  },
  {
    source: 'length',
    sqlpp: 'ARRAY_LENGTH(arr)',
    builder: 'arrayLength',
    notes: 'strings use LENGTH',
  },
  {
    source: 'empty',
    sqlpp: 'IFNULL(ARRAY_LENGTH(arr), 0) = 0',
    builder: 'isEmpty',
    notes: '',
  },
  {
    source: 'notEmpty',
    sqlpp: 'IFNULL(ARRAY_LENGTH(arr), 0) > 0',
    builder: 'isNotEmpty',
    notes: '',
  },
  {
    source: 'mapContains',
    sqlpp: 'ANY k IN OBJECT_NAMES(m) SATISFIES k = $p0 END',
    builder: 'mapContains',
    notes: '',
  },
  {
    source: 'mapKeys',
    sqlpp: 'OBJECT_NAMES(m)',
    builder: 'mapKeys',
    notes: '',
  },
  {
    source: 'JSONExtract',
    sqlpp: 'quoted path, TONUMBER when numeric',
    builder: 'jsonPath',
    notes: '',
  },
  {
    source: 'JSONExtractString',
    sqlpp: 'quoted path',
    builder: 'jsonPath',
    notes: '',
  },
  {
    source: 'hasToken',
    sqlpp: 'SEARCH(...) or REGEXP_CONTAINS',
    builder: 'hasToken',
    notes: 'Search index when the field is covered',
  },
  {
    source: 'positionCaseInsensitive',
    sqlpp: 'CONTAINS(LOWER(x), LOWER($p0))',
    builder: 'containsCI',
    notes: '',
  },
  {
    source: 'match',
    sqlpp: 'REGEXP_CONTAINS(x, $p0)',
    builder: 'regexMatch',
    notes: '',
  },
  { source: 'lower', sqlpp: 'LOWER(x)', builder: 'lower', notes: '' },
  { source: 'upper', sqlpp: 'UPPER(x)', builder: 'upper', notes: '' },
  { source: 'concat', sqlpp: 'CONCAT(a, b)', builder: 'concat', notes: '' },
  { source: 'round', sqlpp: 'ROUND(x)', builder: 'round', notes: '' },
  { source: 'floor', sqlpp: 'FLOOR(x)', builder: 'floor', notes: '' },
  { source: 'abs', sqlpp: 'ABS(x)', builder: 'abs', notes: '' },
  {
    source: 'toString',
    sqlpp: 'TOSTRING(x)',
    builder: 'toString',
    notes: '',
  },
  {
    source: 'toFloat64',
    sqlpp: 'TONUMBER(x)',
    builder: 'toNumber',
    notes: '',
  },
  {
    source: 'toInt64',
    sqlpp: 'TRUNC(TONUMBER(x))',
    builder: 'toInt',
    notes: '',
  },
  {
    source: 'if',
    sqlpp: 'CASE WHEN c THEN a ELSE b END',
    builder: 'ifThen',
    notes: '',
  },
  {
    source: 'IF',
    sqlpp: 'CASE WHEN c THEN a ELSE b END',
    builder: 'ifThen',
    notes: '',
  },
  {
    source: 'If',
    sqlpp: 'CASE WHEN c THEN a ELSE b END',
    builder: 'ifThen',
    notes: 'conditional suffix',
  },
  {
    source: 'multiIf',
    sqlpp: 'CASE WHEN c1 THEN a1 ELSE b END',
    builder: 'multiIf',
    notes: '',
  },
  { source: 'intDiv', sqlpp: 'IDIV(a, b)', builder: 'intDiv', notes: '' },
  {
    source: 'CAST',
    sqlpp: 'TONUMBER, TOSTRING, or TOBOOLEAN',
    builder: 'cast',
    notes: 'other targets are unsupported',
  },
  {
    source: '::',
    sqlpp: 'TONUMBER, TOSTRING, or TOBOOLEAN',
    builder: 'cast',
    notes: 'cast operator',
  },
  {
    source: 'groupArray',
    sqlpp: 'ARRAY_AGG(x)',
    builder: 'groupArray',
    notes: '',
  },
  {
    source: 'groupUniqArray',
    sqlpp: 'ARRAY_AGG(DISTINCT x)',
    builder: 'groupUniqArray',
    notes: '',
  },
  {
    source: 'topk',
    sqlpp:
      'SELECT x AS `val`, COUNT(*) AS `c` GROUP BY x ORDER BY `c` DESC LIMIT $p0',
    builder: 'topK',
    notes: 'caller correlates the subquery',
  },
  {
    source: 'lagInFrame',
    sqlpp: 'LAG(x) OVER (PARTITION BY p ORDER BY o)',
    builder: 'lag',
    notes: '',
  },
  {
    source: 'histogram_quantile',
    sqlpp: 'cumulative bucket interpolation',
    builder: 'histogramQuantile',
    notes: 'same arithmetic as core/histogram.ts',
  },
  {
    source: 'PREWHERE',
    sqlpp: '(dropped)',
    builder: 'none',
    notes: 'Dropped by the renderer',
  },
  {
    source: 'FINAL',
    sqlpp: '(dropped)',
    builder: 'none',
    notes: 'Dropped by the renderer',
  },
  {
    source: 'SAMPLE',
    sqlpp: '(dropped)',
    builder: 'none',
    notes: 'Dropped by the renderer',
  },
  {
    source: 'SETTINGS',
    sqlpp: '(dropped)',
    builder: 'none',
    notes: 'Dropped by the renderer',
  },
  {
    source: 'FORMAT',
    sqlpp: '(dropped)',
    builder: 'none',
    notes: 'Dropped by the renderer',
  },
  {
    source: '{name:Type}',
    sqlpp: '$name',
    builder: 'sqlpp',
    notes: 'named parameter',
  },
];

const DROPPED = new Set([
  'PREWHERE',
  'FINAL',
  'SAMPLE',
  'SETTINGS',
  'FORMAT',
  '->',
]);

/** Reason a catalog construct is not given its own builder. */
export function unsupportedReason(name: string, category: string): string {
  if (MAPPINGS.some(row => row.source === name)) return '';
  if (category === 'setting')
    return 'Query setting; the renderer drops SETTINGS';
  if (category === 'type')
    return 'Source type name; column types come from INFER';
  if (category === 'parameter_type')
    return 'Parameter type; SQL++ uses named parameters';
  if (category === 'clause' && DROPPED.has(name))
    return 'Dropped by the renderer';
  if (category === 'clause')
    return 'No SQL++ clause with the same shape in this phase';
  if (category === 'dynamic_suffix')
    return 'Combinator is expressed as CASE WHEN or ARRAY_CONTAINS';
  return 'No SQL++ equivalent in this phase; catalog token or non-SQL++ function';
}

export function renderMappingsMarkdown(
  extra: { source: string; reason: string }[],
): string {
  const header = [
    '# SQL++ mapping',
    '',
    'Generated from `MAPPINGS` in `packages/common-utils/src/couchbase/functions.ts`.',
    '',
    '| Source | SQL++ | Builder | Notes |',
    '|---|---|---|---|',
  ];
  const rows = MAPPINGS.map(
    row =>
      `| \`${row.source.replace(/\|/g, '\\|')}\` | ${row.sqlpp.replace(/\|/g, '\\|')} | \`${row.builder}\` | ${row.notes} |`,
  );
  const unsupported = [
    '',
    '## Not supported',
    '',
    '| Construct | Reason |',
    '|---|---|',
    ...extra.map(
      row => `| \`${row.source.replace(/\|/g, '\\|')}\` | ${row.reason} |`,
    ),
    '',
  ];
  return [...header, ...rows, ...unsupported].join('\n');
}
