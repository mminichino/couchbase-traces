# A3: Query authorization

Goal: data `read` privileges are enforced on every query path, so a user can only reach the sources their roles allow.

Depends on: A2, spikes S1 and S2. Branch: `mm--a3-query-authorization`.

## Problem

The browser renders SQL++ with `packages/common-utils` and posts the statement and a `connectionId` to `POST /couchbase` (`packages/api/src/routers/api/couchbase.ts`). The API only checks the leading keyword (`assertAllowedStatement` in `common-utils/src/couchbase/statement.ts`) and runs it with the connection's credentials. Any authenticated team member can therefore query anything those credentials reach.

## Design

1. **Server-rendered queries (primary path).** New endpoint `POST /couchbase/query-config` accepting `{ sourceId, config }` where `config` is the chart, search, histogram, value-list or metadata config the app renders today. The API loads the source, checks `read` on its alias, renders with the same common-utils renderer, executes and streams frames in the existing format. Migrate every call site in S1's "renderable" class. The renderer is the single place A4 injects row filters and field grants.
2. **Metadata queries** (field discovery, `INFER`, value lists, key discovery) move to typed endpoints keyed by `sourceId`.
3. **Raw path.** `POST /couchbase` remains for S1's "raw" class and requires `rawQuery`. Before execution, the API runs `EXPLAIN` (S2) and checks every keyspace against sources the user can `read` in the active team; unmapped keyspaces are refused. Plan keyspaces are cached by statement hash. `system:` keyspaces are refused except the allowlist used by the cluster page, which requires `clusterMonitor`. Users with a row filter or field grant on a source cannot use the raw path against it (A4 enforces).
4. **SQL filter mode in search** sends SQL++ fragments inside the config (`where`, `filters[].sql`, `sql_ast` left and right, `aggCondition`, `having`, and the SQL in `select`, `groupBy` and `orderBy`). Every fragment goes through one structural check (`checkSqlFragment` in `common-utils`) on every path:
   - It parses with the restricted SQL++ parser into exactly one boolean expression (an expression or list for `select`, `groupBy` and `orderBy`).
   - Its parentheses balance.
   - It has no statement keywords, subqueries, set operations, comments, keyspace references or `system:`.
   - Every field it references passes the field grant.

   An unrestricted user whose fragments all pass needs no `rawQuery`. A fragment that fails is refused with 403 and an audit entry unless the user holds `rawQuery`; for that user the rendered statement still goes through the `EXPLAIN` keyspace check. A user with a row filter or field grant on the source may not use SQL fragments at all (A4 is unchanged). The renderer emits the row predicate as its own group, `WHERE (rowPredicate) AND (rest)`, so a user fragment cannot widen it.

   Timestamp expressions are not client input. `timestampValueExpression` and `bucketTimestampValueExpression` in a config are replaced by the stored source's values on every path, and a source's own values are validated when it is saved.
5. **Every server-side caller uses the authorized executor:** external API v2 (`charts.ts`, `search.ts`), MCP tools, AI controllers, alerts (as `runAs`), dashboard provisioning, cluster page.
6. **Connection credentials.** Document least-privilege Couchbase users per connection (`query_select` and `data_reader` on the source collections); add a non-blocking warning in the connection form when the credentials are broader than the team's sources.

## Work items

1. Authorized executor module in `packages/api` (resolve source → check → render → `EXPLAIN` check when needed → execute → audit on refusal).
2. `query-config` and metadata endpoints; app `dataClient` migration per S1 table.
3. Raw path `EXPLAIN` gate and plan cache.
4. External API v2, MCP, AI, alerts, provisioning, cluster page moved onto the executor.
5. Connection credential warning.

## Tests

- Unit: keyspace extraction from recorded `EXPLAIN` plans (subquery, CTE, `UNION`, `JOIN`, `NEST`, `UNNEST`, `INFER`, `ADVISE`, `system:`).
- Integration, bypass suite: a user with `read` on source A only tries to reach source B through each path: config endpoint with B's id, raw statement, subquery in SQL filter, `UNION`, `JOIN`, CTE, `INFER`, `ADVISE`, `EXPLAIN`, `system:` keyspaces, external API v2, MCP tools, alert creation on B. All refused and audited.
- Integration: no regressions in the existing upstream-derived query suites.
- E2E: full search, chart, dashboard, trace and session flows pass for `viewer` with `read` on `*`.
- Performance: p95 latency on the search and dashboard benchmarks within 5% of `main` (plan cache warm).

## Gate

- [ ] S1 inventory fully migrated; no browser call site posts raw SQL++ outside the `rawQuery` features.
- [ ] Bypass suite green.
- [ ] Performance budget met.
- [ ] README section 5 gate protocol satisfied.
