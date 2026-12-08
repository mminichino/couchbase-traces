# Spike S3: Row-filter performance & index pushdown (`WHERE` injection vs derived table)

## Question

When enforcing Row-Level Security (RLS) on telemetry queries (search, histogram, and `GROUP BY` aggregations), should `renderChartConfig()` inject `AND (<rls_union>)` directly into the query's `WHERE` clause (`Approach A`), or wrap the collection in a secured derived table `FROM (SELECT META(d).id AS __id, d.* FROM \`b\`.\`s\`.\`c\` d WHERE <rls_union>) AS t` (`Approach B`)?

## Reproducible method

```bash
./port/couchbase-test/up.sh
node port/spikes/s4-rls-index-plans.mjs
```

Tested live against `couchbase:enterprise-8.0.3` with:
- `ix_logs_ts_svc` on `(Timestamp DESC, ServiceName)`
- `ix_logs_attr_pairs` array index on `(DISTINCT ARRAY (p.name || "=" || TOSTRING(p.val)) FOR p IN OBJECT_PAIRS(LogAttributes) END, Timestamp DESC)`

## Empirical findings

### 1. `Approach A` (`WHERE` predicate injection) vs `Approach B` (derived table `FROM (SELECT ...) AS t`)

| Workload | `Approach A` (`WHERE (<time_and_user>) AND (<rls>)`) | `Approach B` (`FROM (SELECT ... WHERE <rls>) AS t WHERE <time_and_user>`) |
|---|---|---|
| **Search (`ORDER BY Timestamp DESC LIMIT 200`)** | `IndexScan3` on `ix_logs_ts_svc` with **index-order pushdown** (no `Order` sort operator needed) and pushed `ServiceName` span (`1.8 ms`) | Subquery boundary prevents index-order pushdown on outer `t.Timestamp DESC`, forcing full range scan + in-memory `Order` sort |
| **Histogram (`GROUP BY FLOOR(Timestamp / bucketMs), SeverityText`)** | Covering `IndexScan3` + `index_group_aggs` pushdown when indexed fields cover the query (`2.0 ms`) | Derived table `SELECT d.*` forces **full document `Fetch`** for every row in the time range, defeating covering index aggregation |
| **Attribute RLS (`LogAttributes.tenant = $t`)** | `IntersectScan` combining `ix_logs_attr_pairs` + `ix_logs_ts_svc` (`2.4 ms`) | Inner subquery without outer `Timestamp` predicate cannot bound `ix_logs_ts_svc` unless outer predicates are manually duplicated inside the subquery |
| **`META(d).id` access** | Native `META(d).id` works everywhere | `META(t).id` evaluates to `MISSING` in SQL++ 8.0 because `t` is a subquery alias, breaking document-key identity unless every `META()` reference is rewritten |

### 2. Measured `Approach A` optimizer plans & latency on Couchbase 8.0.3

| RLS predicate shape | Optimizer plan (`EXPLAIN`) | Latency |
|---|---|---|
| Top-level indexed field (`ServiceName = $rls_svc`) | `IndexScan3` (`ix_logs_ts_svc`), **2 pushed spans** (`Timestamp` + `ServiceName`) | `1.8 ms` |
| Multi-role `OR` union (`ServiceName = $rls_0 OR ServiceName = $rls_1`) | `IndexScan3` (`ix_logs_ts_svc`), **2 index spans** | `2.1 ms` |
| Dynamic attribute equality (`ANY p IN OBJECT_PAIRS(d.LogAttributes) SATISFIES (p.name || "=" || TOSTRING(p.val)) = $rls_pair END`) | `IntersectScan` (`ix_logs_attr_pairs` + `ix_logs_ts_svc`) | `2.4 ms` |
| Unindexed dotted path (`d.LogAttributes.tenant = $rls_val`) | `IndexScan3` bounded by `Timestamp` range + `Fetch` + `Filter` (zero `#primary` scan) | `3.1 ms` |

### 3. Multi-role union & template interpolation rules

- **Algebraic short-circuit:** If any grant granting `read` on source $S$ has `rowFilter == null` (unrestricted rows), the union `(unrestricted OR filter_B)` simplifies to **unrestricted** (no extra `WHERE` clause emitted).
- **Parenthesized isolation:** Otherwise, each grant's filter is compiled via a restricted boolean predicate AST (Lucene or safe SQL++ boolean expression — no subqueries, no `CURL()`) with isolated parameter names (`$rls_0_*`, `$rls_1_*`) and joined as `AND ((<grant_0>) OR (<grant_1>))` on every `FROM <keyspace>` scan in `sqlRenderer.ts`.
- **Fail-closed template binding:** Placeholders `{{user.email}}`, `{{user.name}}`, `{{user.teams}}`, and `{{user.attributes.<key>}}` bind to named SQL++ parameters. If a referenced `user.attributes.<key>` is missing on the principal, that grant compiles to constant `1 = 0` (`false`), never `NULL` or wildcard.

## Chosen design (for Phase A4)

Adopt **`Approach A` (`WHERE` predicate injection)** across all `sqlRenderer.ts` query shapes (search, histogram, time-series, table group-by, trace waterfall, metric queries, value autocomplete, CSV/NDJSON exports, and `_delete_by_query` / `_update_by_query`). Reject `Approach B` (derived table).
