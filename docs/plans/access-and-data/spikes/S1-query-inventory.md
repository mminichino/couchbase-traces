# Spike S1: SQL++ query inventory (`packages/app`, `packages/api`, `packages/cli`)

## Question

Which code paths in `packages/app`, `packages/api`, and `packages/cli` execute SQL++ queries against user telemetry connections, and which still construct raw SQL++ strings on the client rather than rendering from a structured `ChartConfigWithOptDateRange` on the server?

## Reproducible method

```bash
node port/spikes/s1-query-inventory.mjs
```

Every `couchbaseClient.query(...)`, `couchbaseClient.queryChartConfig(...)`, `renderChartConfig(...)`, and `POST /datasources/:id/query` call site across `packages/app/src`, `packages/api/src`, and `packages/cli/src` was inspected and classified into four buckets:

- **`renderable`** — already represented as a `ChartConfig` / `ChartConfigWithOptDateRange` and rendered via `renderChartConfig()` (in `packages/common-utils/src/couchbase/sqlRenderer.ts`).
- **`metadata`** — schema discovery (`INFER`), keyspace enumeration (`system:buckets`, `system:scopes`, `system:keyspaces`, `system:all_indexes`), or attribute key sampling (`OBJECT_NAMES`).
- **`cluster`** — Couchbase cluster monitor diagnostics (`system:nodes`, `system:vitals`, `system:active_requests`, `system:completed_requests`, `system:indexes`).
- **`raw`** — arbitrary SQL++ statements (user SQL filter expressions, raw SQL chart mode, `cbt sql` CLI command, and MCP `couchbase_traces_run_sql`).

## Empirical findings

### 1. Client-to-API SQL++ transport (`packages/app` and `packages/cli`)

Today, **all** browser telemetry reads funnel through `ProxyCouchbaseClient` (`packages/app/src/couchbaseTelemetry.ts:103`), which calls `renderChartConfig(config, metadata)` in the browser and posts `{ query, params }` to `POST /api/datasources/:id/query` (`packages/api/src/routers/api/datasources.ts:39`).

| File & line | Symbol | Bucket | Notes |
|---|---|---|---|
| `packages/app/src/couchbaseTelemetry.ts:103` | `ProxyCouchbaseClient.BaseQuery` | Transport | Single HTTP sink (`POST /datasources/:id/query`) for every browser query |
| `packages/app/src/couchbaseTelemetry.ts:190` | `ProxyCouchbaseClient.queryChartConfig` | `renderable` | Renders `ChartConfigWithOptDateRange` client-side today; switches to `POST /datasources/:id/query-config` in A3 |
| `packages/app/src/hooks/useChartConfig.tsx:66,184` | `useQueriedChartConfig`, `useAliasMapFromChartConfig` | `renderable` | Powers search results, histograms, chart explorer, dashboards, traces, sessions, Kubernetes, services |
| `packages/app/src/hooks/useFetchMetricMetadata.tsx:86` | `useFetchMetricResourceAttrs` | `renderable` | Metric attribute lookup via `ChartConfig` |
| `packages/app/src/hooks/useMetadata.tsx:16,120,165` | `useMetadata` (`Metadata` methods) | `metadata` | Calls `common-utils` `Metadata`: `getBuckets`, `getScopes`, `getCollections`, `getColumns` (`INFER`), `getMapKeys`, `getKeyValues`, `getSkipIndices` |
| `packages/app/src/hooks/useCsvExport.ts:54` | `fetchAllCsvRows` | `renderable` | Paginated client CSV export via `queryChartConfig`; replaced by server-side report jobs in A7 |
| `packages/app/src/hooks/useRowWhere.tsx:68` | `useRowWhere` | `renderable` | Builds deterministic document key / attribute `WHERE` clause for row detail |
| `packages/app/src/components/DBRowSidePanel.tsx:222` | `DBRowSidePanel` | `renderable` | Single-row detail lookup via `useQueriedChartConfig` |
| `packages/app/src/components/LogSidePanelKbdShortcuts.tsx:21` | `LogSidePanelKbdShortcuts` | `renderable` | Prev/next row navigation |
| `packages/app/src/components/CouchbasePage.tsx:31–95` | `CLUSTER_QUERIES` (`system:*` views) | `cluster` | 6 fixed `system:*` queries (`nodes`, `vitals`, `buckets`, `indexes`, `active_requests`, `completed_requests`) |
| `packages/cli/src/commands/sql.ts:43` | `runSql` (`cbt sql`) | `raw` | Explicit raw SQL++ CLI command (`POST /datasources/:id/query`) |
| `packages/cli/src/commands/logs.ts`, `traces.ts`, `search.ts`, `metrics.ts`, `tail.ts` | `cbt logs/traces/search/metrics/tail` | `renderable` | Build `ChartConfig` and call `renderChartConfig`; switch to `POST /datasources/:id/query-config` in A3 |

### 2. Server-side SQL++ execution (`packages/api`)

| File & line | Symbol | Bucket | Notes |
|---|---|---|---|
| `packages/api/src/routers/api/datasources.ts:39` | `POST /datasources/:id/query` | `raw` (gated in A3) | Accepts `{ query, params }` directly from client today |
| `packages/api/src/tasks/checkAlerts.ts:555` | `checkAlert` | `renderable` | Server-side `queryChartConfig` using alert creator / team privileges |
| `packages/api/src/controllers/ai.ts:264` | `generateSearchConfig` | `metadata` | Samples column names via `Metadata` (`INFER` / `getAllFields`) |
| `packages/api/src/mcp/tools/queryTools.ts:255` | `couchbase_traces_run_sql` | `raw` | MCP raw SQL++ tool (`SELECT`/`WITH` only) |
| `packages/api/src/mcp/tools/queryTools.ts:95,172` | `query_logs`, `query_traces`, `query_metrics` | `renderable` | Server-side `queryChartConfig` |
| `packages/api/src/mcp/tools/discoveryTools.ts` | `list_sources`, `describe_source_fields` | `metadata` | Server-side `Metadata` calls |
| `packages/api/src/mcp/tools/serviceHealthTools.ts` | `service_health`, `service_map`, `error_groups` | `renderable` | Server-side `queryChartConfig` |

*(Note: `queryMeta(...)` in `packages/api/src/metadata/` targets the internal `cbt_meta` bucket exclusively and never touches user telemetry connections.)*

## Chosen design (for Phase A3 & A4)

1. **Primary governed endpoint (`POST /api/datasources/:id/query-config`):**
   - Accepts `{ config: ChartConfigWithOptDateRange }` (validated via Zod).
   - Resolves referenced `Source` record(s) in the active team, verifies `data.read` on every referenced source, injects RLS predicates (`WHERE`) and FLS projections (`SELECT`) in `renderChartConfig()`, and executes the rendered SQL++ server-side.
   - `ProxyCouchbaseClient.queryChartConfig` in `packages/app` and all structured commands in `packages/cli` switch to `POST /api/datasources/:id/query-config` — **zero chart/search/trace/dashboard hooks in `packages/app` need call-site signature changes**.
2. **Typed metadata endpoints (`GET /api/sources/:id/fields`, `GET /api/sources/:id/field-values`, `GET /api/connections/:id/keyspaces`):**
   - Replace client-constructed `INFER` and `system:*` discovery queries in `useMetadata.tsx`.
   - Field lists and value samples automatically apply the caller's FLS field filter and RLS row filter (A4).
   - Keyspace discovery (`system:buckets`, `system:scopes`, `system:keyspaces`) requires `sources: all` (source creation/editing).
3. **Typed cluster monitor endpoint (`GET /api/connections/:id/cluster/:section`):**
   - Replaces the 6 raw `system:*` queries in `CouchbasePage.tsx` with fixed server-owned SQL++ templates gated by `features.clusterMonitor >= 'read'`.
4. **Guarded raw SQL++ (`POST /api/datasources/:id/query` and MCP `couchbase_traces_run_sql`):**
   - Retained exclusively for callers holding `features.rawQuery`, plus statement-shape allowlist (`SELECT` / `WITH` / `INFER` only; DML/DDL rejected), `EXPLAIN` keyspace extraction (Spike S2), source-grant verification, and rejection when any referenced source has a restricted RLS filter or FLS mask on the caller.

## Rejected alternatives

- **Parsing arbitrary client-sent SQL++ on every normal UI query to inject RLS/FLS:** Fragile, high parser attack surface, and unnecessary because 100% of governed UI queries already originate from `ChartConfigWithOptDateRange` in `ProxyCouchbaseClient.queryChartConfig`.
