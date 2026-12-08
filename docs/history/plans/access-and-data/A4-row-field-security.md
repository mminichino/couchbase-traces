# A4: Row-level and field-level security

Goal: data grants can restrict which documents (row filter) and which fields (field grant) a user sees in a source, on every read path.

Depends on: A3, spikes S3 and S4. Branch: `mm--a4-row-field-security`.

## Semantics

- **Row filter:** predicate in Lucene (translated by the existing Lucene-to-SQL++ code in common-utils) or SQL++, with templates `{{user.email}}`, `{{user.name}}`, `{{user.teams}}`, `{{user.attributes.*}}` (attributes come from SSO in A9; local users have none). Template values are bound as named parameters, never interpolated.
- **Field grant:** allowed field paths with `*` wildcards, including keys inside dynamic maps (`LogAttributes.http.*`), plus an except-list. Fields required by the source definition (timestamp, and the source's implicit trace and span id columns where configured) are always visible so the UI stays functional; this exception is listed in the role editor.
- **Multiple grants:** a document is visible if any grant's filter matches; visible fields are the union. Grants without a filter or field grant are unrestricted and win.
- A user restricted on a source cannot use `rawQuery` against it, cannot use SQL filter mode on it, and can only `createDoc` on it (A5).

## Design

1. **Injection in the renderer** (S3 option (a)): the authorized executor passes a `SecurityContext` to the renderer, which ANDs the combined filter into the `WHERE` of every keyspace reference it emits (main query, histogram, value lists, trace lookups, row detail, CTEs).
2. **Field enforcement at render time:** select lists, filters, group-bys, order-bys and aggregations that reference a denied field are rejected with a clear error; `SELECT *` style projections (row detail, search table) are replaced with an explicit projection built from the grant using S4's functions, including map key filtering.
3. **Lucene filters** are parsed already; referencing a denied field is rejected before rendering. Free-text search across all fields searches only visible fields.
4. **Field and value lists** omit denied fields and are computed under the row filter.
5. **Caches:** any server-side result or field-list cache is keyed by the effective security context hash.
6. **Role editor:** row filter editor with validation (dry-run `EXPLAIN` against the source), field grant editor with a field picker from the source schema, and a "preview as role" that runs a sample search under the role.

## Work items

1. `SecurityContext` type and combination logic in `common-utils/src/rbac/`.
2. Renderer injection for all statement builders; projection builder per S4.
3. Lucene and config validation against field grants.
4. Field and value list filtering; cache keying.
5. Role editor UI and preview.
6. Apply to external API v2, MCP, alerts and (later) exports through the executor.

## Tests

- Unit: renderer golden tests (`port/golden` style) for every statement builder with filter only, fields only, both, multiple grants, templated filter.
- Integration, leak suite against seeded data with known hidden rows and fields: search, histogram, charts of every aggregation, group-by on a hidden field, sort on a hidden field, value list, row detail, trace waterfall, session replay, service map, field sidebar, alerts, external API v2, MCP. Assert zero hidden rows or values returned and inference attempts (filter or group-by on hidden fields) rejected.
- Integration: template injection attempts (quotes, backticks, SQL++ in attributes) are inert.
- Performance: p95 on the S3 benchmark with a row filter within the budget S3 recorded.

## Gate

- [ ] Leak suite green across every read surface.
- [ ] Golden tests reviewed.
- [ ] Performance budget met.
- [ ] README section 5 gate protocol satisfied.
