import { keyspace, quoteIdent, type SqlPP, sqlpp } from '@/couchbase/sqlpp';
import { type TimeFormat, timeRangePredicate } from '@/couchbase/time';

import type { Keyspace } from './types';

export function inferStatement(ks: Keyspace, sampleSize: number): SqlPP {
  // Couchbase requires INFER's WITH options to be a static object literal;
  // a named parameter ($pN) fails with "WITH value must be static".
  const n = Number.isFinite(sampleSize)
    ? Math.max(1, Math.min(Math.trunc(sampleSize), 10000))
    : 1000;
  const opts = JSON.stringify({ sample_size: n, num_sample_values: 5 });
  return sqlpp`INFER ${{ Keyspace: ks }} WITH ${{ Raw: opts }}`;
}

export function keyspaceList(): SqlPP {
  return sqlpp`SELECT RAW [k.\`bucket\`, k.\`scope\`, k.\`name\`] FROM system:all_keyspaces AS k WHERE k.\`namespace\` = ${{ Param: 'default' }} AND k.\`scope\` IS VALUED AND k.\`scope\` != ${{ Param: '_system' }}`;
}

export function metricNames(
  ks: Keyspace,
  tsExpr: string,
  format: TimeFormat,
  from: Date,
  to: Date,
  limit: number,
  namePattern?: string,
  extraWhere?: SqlPP,
): SqlPP {
  const range = timeRangePredicate(tsExpr, format, from, to);
  const hasExtra = extraWhere != null && extraWhere.statement.trim() !== '';
  const letClause = hasExtra ? sqlpp` LET d = m` : sqlpp``;
  const extra = hasExtra ? sqlpp` AND (${extraWhere})` : sqlpp``;
  const pattern = namePattern
    ? sqlpp` AND LOWER(m.\`MetricName\`) LIKE ${{ Param: `%${namePattern.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%` }} ESCAPE "\\\\"`
    : sqlpp``;
  return sqlpp`SELECT DISTINCT RAW m.\`MetricName\` FROM ${{ Keyspace: ks }} AS m${letClause} WHERE ${range}${extra} AND m.\`MetricName\` IS NOT MISSING${pattern} LIMIT ${{ Param: limit }}`;
}

function sampledDocWhere(args: {
  tsExpr: string;
  format: TimeFormat;
  from: Date;
  to: Date;
  extraWhere?: SqlPP;
}): SqlPP {
  const range = timeRangePredicate(
    `d.${quoteIdent(args.tsExpr)}`,
    args.format,
    args.from,
    args.to,
  );
  return args.extraWhere != null && args.extraWhere.statement.trim() !== ''
    ? sqlpp`${range} AND (${args.extraWhere})`
    : range;
}

export function mapKeys(
  ks: Keyspace,
  mapName: string,
  tsExpr: string,
  format: TimeFormat,
  from: Date,
  to: Date,
  sample: number,
  max: number,
  extraWhere?: SqlPP,
): SqlPP {
  const where = sampledDocWhere({ tsExpr, format, from, to, extraWhere });
  const map = `d.${quoteIdent(mapName)}`;
  return sqlpp`SELECT DISTINCT RAW k FROM (SELECT ${{ Raw: map }} AS m FROM ${{ Keyspace: ks }} AS d WHERE ${where} ORDER BY d.${{ Identifier: tsExpr }} DESC LIMIT ${{ Param: sample }}) AS s UNNEST OBJECT_NAMES(s.m) AS k LIMIT ${{ Param: max }}`;
}

export function sampledValues(
  ks: Keyspace,
  valueExpr: string,
  tsExpr: string,
  format: TimeFormat,
  from: Date,
  to: Date,
  sample: number,
  max: number,
  extraWhere?: SqlPP,
): SqlPP {
  const where = sampledDocWhere({ tsExpr, format, from, to, extraWhere });
  const sampleLimit =
    sample > 0
      ? sqlpp` ORDER BY d.${{ Identifier: tsExpr }} DESC LIMIT ${{ Param: sample }}`
      : sqlpp``;
  return sqlpp`SELECT v AS \`value\`, COUNT(*) AS \`count\` FROM (SELECT ${{ Raw: valueExpr }} AS v FROM ${{ Keyspace: ks }} AS d WHERE ${where} AND ${{ Raw: valueExpr }} IS VALUED${sampleLimit}) AS s GROUP BY v ORDER BY \`count\` DESC LIMIT ${{ Param: max }}`;
}

export function validateStatement(ks: Keyspace, expression: string): SqlPP {
  return sqlpp`EXPLAIN SELECT ${{ Raw: expression }} AS v FROM ${{ Keyspace: ks }} AS d LIMIT 0`;
}

export function versionStatement(): SqlPP {
  return sqlpp`SELECT RAW ds_version()`;
}

export function qualified(ks: Keyspace): string {
  return keyspace(ks);
}
