# Spike S2: SQL++ `EXPLAIN` keyspace extraction on Couchbase Server 8.0

## Question

For hand-written SQL++ submitted by `rawQuery` holders (via `POST /api/datasources/:id/query`, SQL filter expressions, `cbt sql`, or MCP `couchbase_traces_run_sql`), can `EXPLAIN <stmt>` reliably identify every bucket, scope, collection, and `system:*` catalog referenced by the query across joins, subqueries, CTEs (`WITH`), `UNNEST`, `UNION ALL`, `USE KEYS`, and `INFER`, and what is the latency cost?

## Reproducible method

```bash
./port/couchbase-test/up.sh
node port/spikes/s2-explain-keyspaces.mjs
```

Tested live against `couchbase:enterprise-8.0.3` on Docker (`cbt_test.otel.{logs,traces,metrics}`).

## Empirical findings

### 1. Plan JSON shape across all 11 query patterns

Couchbase 8.0 `EXPLAIN <stmt>` returns a single row `{ "plan": { "#operator": "Authorize", "~child": { ... } } }` without executing any data scan or mutation. Walking every object and array in `row.plan` extracts keyspace nodes deterministically:

| Query shape | Operators observed in `plan` | Extracted keyspaces | Latency (`EXPLAIN`) |
|---|---|---|---|
| Simple `SELECT` (index scan) | `IndexScan3`, `Fetch` | `default:cbt_test.otel.logs` | 4.8 ms (warm: 1.7 ms) |
| `JOIN` across collections | `IndexScan3`, `Fetch`, `NestedLoopJoin` / `HashJoin` | `default:cbt_test.otel.logs`, `default:cbt_test.otel.traces` | 2.9 ms |
| Correlated subquery in `WHERE` | `IndexScan3`, `Fetch` + `~subqueries` array | `default:cbt_test.otel.logs`, `default:cbt_test.otel.traces` | 2.8 ms |
| CTE (`WITH recent AS (...)`) | `With` (`bindings[].expr`), `ExpressionScan` | `default:cbt_test.otel.logs`, `default:cbt_test.otel.metrics` | 2.6 ms |
| `UNNEST` over attribute array | `IndexScan3`, `Fetch`, `Unnest` | `default:cbt_test.otel.logs` | 1.9 ms |
| `UNION ALL` across collections | `UnionAll` (`~children[]`) | `default:cbt_test.otel.logs`, `default:cbt_test.otel.traces` | 2.4 ms |
| `SELECT ... USE KEYS [...]` | `KeyScan`, `Fetch` | `default:cbt_test.otel.logs` | 1.6 ms |
| `FROM system:keyspaces` | `PrimaryScan3` (`namespace: "#system"`, `keyspace: "keyspaces"`) | `#system:keyspaces` | 1.8 ms |
| `FROM system:active_requests` | `PrimaryScan3` (`namespace: "#system"`, `keyspace: "active_requests"`) | `#system:active_requests` | 1.5 ms |
| Bucket-level (`_default._default`) | `PrimaryScan3` (`keyspace: "cbt_meta"`, no `scope`) | `default:cbt_meta._default._default` | 1.7 ms |
| `EXPLAIN INFER \`b\`.\`s\`.\`c\`` | `InferKeyspace` (`bucket`, `scope`, `keyspace`) | `default:cbt_test.otel.logs` | 1.4 ms |

### 2. Benchmark (50 sequential `JOIN` `EXPLAIN` calls)

- **p50:** `1.86 ms`
- **p95:** `2.47 ms`
- **mean:** `1.94 ms`

Sub-3ms p95 overhead is negligible for interactive `rawQuery` execution.

### 3. Critical nuances discovered

1. **Correlated subqueries live in `~subqueries`**, not only `~child` / `~children`, and CTE expressions live in `bindings[].expr`. Therefore the walker **must recursively visit all object keys and array elements** of `plan` (ignoring string literals), rather than hardcoding only `~child` and `~children`.
2. **System catalogs** report `namespace: "#system"` (or `keyspace` prefixed with `system:`) with no `bucket`/`scope`. Any `#system:*` node requires `role.systemKeyspaces === true` (granted to `superuser`, and to `admin` only via the typed cluster monitor endpoints).
3. **Bucket-level default collection** (`SELECT * FROM \`cbt_meta\``) omits `scope` on the scan operator (`namespace: "default"`, `keyspace: "cbt_meta"`, `bucket: undefined`, `scope: undefined`), which normalizes to `<keyspace>._default._default`.
4. **DML/DDL statements and `CURL()`:**
   - Before calling `EXPLAIN`, a fast lexical/statement pre-gate rejects:
     - Any statement whose first non-comment token is not `SELECT`, `WITH`, `EXPLAIN`, or `INFER` (blocks `INSERT`, `UPSERT`, `UPDATE`, `DELETE`, `MERGE`, `CREATE`, `DROP`, `ALTER`, `BUILD`, `GRANT`, `REVOKE`, `EXECUTE`, `ADVISE`).
     - Multi-statement semicolons (`;` outside string/backtick literals).
     - Any invocation of `CURL(...)` (case-insensitive identifier token `CURL` followed by `(`) to prevent SSRF from SQL++.
   - Even if `EXPLAIN` is run, we also verify the root plan operator under `Authorize` is `Sequence` / `Stream` / `InferKeyspace` / `UnionAll` and contains **zero** mutating operators (`Insert`, `Upsert`, `Update`, `Delete`, `Merge`, `CreateIndex`, `DropIndex`, `AlterIndex`, `BuildIndexes`, `ExecuteFunction`).

## Chosen design (for Phase A3)

Implement `authorizeRawSqlpp({ query, params, connection, teamSources, effectivePrivileges })` in `packages/api/src/rbac/authorizeQuery.ts`:
1. Strip comments/literals to verify single-statement read-only prefix (`SELECT` | `WITH` | `EXPLAIN` | `INFER`) and reject `CURL(`.
2. Run `EXPLAIN <stmt>` with the user's `params` (and `readonly: true` on the Couchbase SDK `QueryOptions`!).
3. Recursively extract all keyspaces from `row.plan`:
   - `#system:*` -> require `effectivePrivileges.systemKeyspaces === true`.
   - `<bucket>.<scope>.<collection>` -> match against `teamSources` on `(connection, bucket, scope, collection)`; if unmatched -> `403 Forbidden` (prevents reading `cbt_meta` or another team's collection on a shared cluster!).
   - Require `data.read` on every matched source, and require **unrestricted** access on that source (no RLS row filter and no FLS field restriction), because raw SQL++ arbitrary expressions/aggregations could otherwise infer restricted fields/rows via timing or `WHERE` side channels.
4. Execute `<stmt>` with `QueryOptions { parameters, readonly: true }`.

## Rejected alternatives

- **Regex extraction of `FROM` / `JOIN` identifiers without `EXPLAIN`:** Easily bypassed via CTEs, subqueries, aliases, or `USE KEYS` / `INFER` syntax variations.
- **Full client-side SQL++ grammar parser in TypeScript:** Maintaining 100% grammar parity with Couchbase 8.0 SQL++ is error-prone when Couchbase's own query planner returns the authoritative resolved keyspaces in `< 2.5 ms` via `EXPLAIN`.
