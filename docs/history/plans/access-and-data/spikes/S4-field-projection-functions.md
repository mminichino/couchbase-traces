# Spike S4: Field projection functions in Couchbase Server 8.0 SQL++

## Question

Against Couchbase Server Enterprise 8.0 SQL++, which built-in object functions and comprehensions cleanly project allowed fields from both fixed top-level OTel columns (`Timestamp`, `Body`, `SeverityText`, `ServiceName`, `Duration`, ...) and dynamic nested maps (`LogAttributes`, `ResourceAttributes`, `SpanAttributes`, `ScopeAttributes`) with prefix wildcards (`http.*`) and `except` denylists (`user.email`, `auth.*`)?

## Reproducible method

```bash
./port/couchbase-test/up.sh
node port/spikes/s3-fls-projection.mjs
```

Tested live against `couchbase:enterprise-8.0.3` over 500 OTel log documents with nested `LogAttributes` and `ResourceAttributes` maps.

## Empirical findings

### 1. Verified Couchbase 8.0 SQL++ object comprehension

Couchbase 8.0 SQL++ supports `OBJECT <name_expr>: <val_expr> FOR <var> IN OBJECT_PAIRS(<obj_expr>) WHEN <cond> END` natively:

```sql
SELECT
  META(d).id AS __id,
  d.`Timestamp`,
  d.`Body`,
  d.`ServiceName`,
  OBJECT p.name: p.val
    FOR p IN OBJECT_PAIRS(IFMISSINGORNULL(d.`LogAttributes`, {}))
    WHEN (p.name LIKE $fls_allow_0)
      AND NOT (p.name = $fls_deny_0 OR p.name LIKE $fls_deny_1)
  END AS `LogAttributes`
FROM `cbt_test`.`otel`.`logs` AS d
WHERE d.`Timestamp` >= $startMs
LIMIT 500
```

- **Named parameters everywhere:** Prefix wildcards (`LogAttributes.http.*`) compile to `p.name LIKE $fls_allow_0` with `$fls_allow_0 = "http.%"` (escaping literal `%` and `_` in field prefixes via `REPLACE` or `SUBSTR(p.name, 0, $len) = $prefix` so literal underscores in OTel attribute names like `http.status_code` are never treated as single-char SQL `LIKE` wildcards!).
  - **Important SQL++ detail:** In SQL `LIKE`, `_` matches any single character! Therefore prefix matching `http.*` is even cleaner and 100% exact using `(p.name = $prefixBase OR SUBSTR(p.name, 0, $prefixDotLen) = $prefixDot)` (e.g. `SUBSTR(p.name, 0, 5) = "http."`), avoiding `LIKE` metacharacter escaping altogether!
- **Null/missing safety:** `IFMISSINGORNULL(d.\`LogAttributes\`, {})` handles documents without that map cleanly, returning `{}`.
- **Measured overhead (500-row scan, 20 warm iterations):**
  - Baseline without FLS: `4.19 ms`
  - With SQL++ `OBJECT ... FOR p IN OBJECT_PAIRS(...)`: `5.22 ms` (**`+1.03 ms`**, or `+2.1 µs/row`), while stripping restricted attributes **before** bytes leave the Couchbase Query node.

### 2. Multi-role union compilation

Given effective source grants $G_1, \dots, G_k$ granting `read` on source $S$:
- If $\exists i$ with `fieldGrant == null` (or `allow: ['*']` and empty `except`), the effective field policy on $S$ is **unrestricted** (zero rewrite).
- Otherwise, a field path $f$ is permitted iff:
  $$\bigvee_{i=1}^{k} \Big( \text{matchesAllow}(f, G_i.\text{allow}) \land \neg\text{matchesDeny}(f, G_i.\text{except}) \Big)$$
- Core structural identity fields (`Timestamp`, `TraceId`, `SpanId`, `ParentSpanId`, and `META(d).id`) remain readable whenever `data.read` holds so timelines, row selection, and trace trees remain structurally valid.

### 3. Preventing boolean-oracle inference via `WHERE` / `GROUP BY` / `ORDER BY`

Projecting `SELECT` alone is insufficient if a user can filter `WHERE LogAttributes.salary > 200000` and observe `COUNT(*)`. Therefore FLS is enforced at **two** stages in `sqlRenderer.ts`:
1. **Clause reference gate:** Before SQL++ generation, every column/attribute path referenced in `select`, `where` (both SQL filter AST and Lucene AST), `filters`, `groupBy`, `orderBy`, and `having` is validated against the compiled union `FieldPolicy`. Referencing a disallowed field throws `ForbiddenFieldError` (`403`).
2. **Projection rewrite:** `SELECT *` / whole-document fetches and map fetches (`LogAttributes`, `ResourceAttributes`, `SpanAttributes`, `ScopeAttributes`) are rewritten to project only permitted top-level fields and `OBJECT p.name: p.val FOR p IN OBJECT_PAIRS(...) WHEN <union_predicate> END` for partially-granted maps.
3. **KV document post-filter (for Phase A5 `_doc` / `_mget`):** Single-doc KV reads apply the identical TypeScript `applyFieldPolicyToDocument(doc, policy)` function in Node before returning `_source`.

## Chosen design (for Phase A4 & A5)

Use exact `SUBSTR(p.name, 0, $len) = $prefix` + `p.name = $exact` predicates inside `OBJECT p.name: p.val FOR p IN OBJECT_PAIRS(IFMISSINGORNULL(d.\`<Map>\`, {})) WHEN ... END` in `sqlRenderer.ts`, paired with pre-render AST field validation across all clauses and `applyFieldPolicyToDocument()` on KV reads.
