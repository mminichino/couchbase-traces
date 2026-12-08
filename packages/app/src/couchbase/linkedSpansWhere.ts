import SqlString from 'sqlstring';

import type { SqlDialect } from './dialectExpr';

/** Spans whose Links (an array of objects) reference (traceId, spanId). */
export function reverseSpanLinksWhere(
  linksExpr: string,
  traceId: string,
  spanId: string,
  _dialect: SqlDialect = 'couchbase',
): string {
  return SqlString.format(
    `ANY l IN ${linksExpr} SATISFIES l.\`TraceId\` = ? AND l.\`SpanId\` = ? END`,
    [traceId, spanId],
  );
}

/** Spans matching any of the exact (traceId, spanId) pairs. */
export function linkedSpanPairsWhere(
  traceIdExpression: string,
  spanIdExpression: string,
  pairs: [string, string][],
  _dialect: SqlDialect = 'couchbase',
): string {
  const traceIdExpr = SqlString.raw(traceIdExpression);
  const spanIdExpr = SqlString.raw(spanIdExpression);
  const traceIds = pairs.map(([linkTraceId]) => linkTraceId);
  // SQL++ has no row-value IN; the trace-id IN still lets the TraceId
  // index narrow the scan before the exact pairs are checked.
  const exact = pairs
    .map(pair =>
      SqlString.format('(? = ? AND ? = ?)', [
        traceIdExpr,
        pair[0],
        spanIdExpr,
        pair[1],
      ]),
    )
    .join(' OR ');
  return SqlString.format(`? IN [?] AND (${exact})`, [traceIdExpr, traceIds]);
}
