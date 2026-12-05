import type { SqlFrag } from '@/query';
import { sqlExpr } from '@/query';

export function unionSessionIdsCouchbase(
  rumIds: SqlFrag,
  otelIds: SqlFrag | undefined,
): SqlFrag {
  return otelIds == null
    ? rumIds
    : sqlExpr`SELECT sessionId FROM (${rumIds}) AS rum_ids UNION SELECT sessionId FROM (${otelIds}) AS otel_ids`;
}

export function buildSessionsCtesCouchbase({
  name,
  spans,
  recordings,
  withActivityFilter,
}: {
  name: string;
  spans: SqlFrag;
  recordings: SqlFrag | undefined;
  withActivityFilter: boolean;
}): SqlFrag {
  const recordingsUnion =
    recordings != null
      ? `UNION ALL
      SELECT serviceName AS svc, sessionId AS sid, maxTimestamp AS maxTs,
        minTimestamp AS minTs, 0 AS spans, 0 AS errors, 0 AS interactions,
        0 AS recordInits, rumRows, '' AS email, '' AS name, '' AS tid,
        '' AS tname, 1 AS fromReplay
      FROM _recordings`
      : '';
  const having = withActivityFilter
    ? `HAVING ${recordings != null ? 'MAX(fromReplay) = 1 OR ' : ''}SUM(interactions) > 0 OR SUM(recordInits) > 0`
    : '';
  return sqlExpr`
    WITH _spans AS (${spans}),
    ${recordings != null ? sqlExpr`_recordings AS (${recordings}),` : ''}
    ${name} AS (
      SELECT svc AS serviceName, sid AS sessionId,
        CASE WHEN SUM(rumRows) > 0 THEN 'rum.sessionId' ELSE 'session.id' END AS sessionIdKey,
        CASE
          WHEN SUM(rumRows) > 0 AND SUM(spans) > 0
          THEN MAX(CASE WHEN fromReplay = 0 THEN maxTs END)
          ELSE MAX(maxTs)
        END AS maxTimestamp,
        CASE
          WHEN SUM(rumRows) > 0 AND SUM(spans) > 0
          THEN MIN(CASE WHEN fromReplay = 0 THEN minTs END)
          ELSE MIN(minTs)
        END AS minTimestamp,
        SUM(spans) AS sessionCount, SUM(errors) AS errorCount,
        SUM(interactions) AS interactionCount, SUM(recordInits) AS recordingCount,
        IFNULL(MAX(email), '') AS userEmail, IFNULL(MAX(name), '') AS userName,
        MAX(tid) AS teamId, MAX(tname) AS teamName
      FROM (
        SELECT serviceName AS svc, sessionId AS sid, maxTimestamp AS maxTs,
          minTimestamp AS minTs, sessionCount AS spans, errorCount AS errors,
          interactionCount AS interactions, recordingCount AS recordInits,
          rumRows, userEmail AS email, userName AS name, teamId AS tid,
          teamName AS tname, 0 AS fromReplay
        FROM _spans
        ${recordingsUnion}
      ) AS merged
      GROUP BY svc, sid
      ${having}
      ORDER BY maxTimestamp DESC
      LIMIT 500
    )
  `;
}

export function assembleSessionsListQueryCouchbase(args: {
  spans: SqlFrag;
  recordings?: SqlFrag;
  sessionIdsWithRecordings?: SqlFrag;
  otelSessionIdsWithRecordings?: SqlFrag;
  sessionIdsWithUserActivity?: SqlFrag;
  hasWhere: boolean;
}): SqlFrag {
  const cteName = 'sessions';
  const sessionsCTE = buildSessionsCtesCouchbase({
    name: cteName,
    spans: args.spans,
    recordings: args.recordings,
    withActivityFilter: !args.hasWhere,
  });
  const rowColumns = `${cteName}.*`;
  const idsOf = (cte: string) => `SELECT RAW ${cte}.sessionId FROM ${cte}`;
  if (
    args.hasWhere &&
    args.sessionIdsWithRecordings &&
    args.sessionIdsWithUserActivity
  ) {
    return sqlExpr`
      ${sessionsCTE},
      sessionIdsWithRecordings AS (${unionSessionIdsCouchbase(
        args.sessionIdsWithRecordings,
        args.otelSessionIdsWithRecordings,
      )}),
      sessionIdsWithUserActivity AS (${args.sessionIdsWithUserActivity})
      SELECT ${rowColumns}
      FROM ${cteName}
      WHERE ${cteName}.sessionId IN (
        ${idsOf('sessionIdsWithRecordings')}
      ) OR ${cteName}.sessionId IN (
        ${idsOf('sessionIdsWithUserActivity')}
      )
      ORDER BY maxTimestamp DESC
    `;
  }
  return sqlExpr`
    ${sessionsCTE}
    SELECT ${rowColumns}
    FROM ${cteName}
    ORDER BY maxTimestamp DESC
  `;
}

export function rrwebBodyTypeExpr(bodyExpression: string): string {
  return `IFNULL(TONUMBER(DECODE_JSON(${bodyExpression}).\`type\`), 0)`;
}

export function toUInt64OrZeroCouchbase(expr: string): string {
  return `IFNULL(TONUMBER(${expr}), 0)`;
}

export function ifNonEmptyCouchbase(a: string, b: string): string {
  return `CASE WHEN ${a} != '' THEN ${a} ELSE ${b} END`;
}
