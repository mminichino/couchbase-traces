# @couchbase-traces/api

## 1.2.2

### Patch Changes

- Accept reserved-word field names (`level`, `user`, `order`) as facet keys in
  metadata `keyValues` and `valuesDistribution` calls. Anything that is not a
  plain field path still has to pass the structural fragment check.

## 1.2.1

### Patch Changes

- Harden SQL++ fragment validation, source-pinned timestamp expressions, secret
  encryption at rest, SSRF-safe OIDC fetches, Data API Basic-auth rate limiting,
  and metadata migrations (v7).

## 1.2.0

### Minor Changes

- Add multi-team workspaces, RBAC route enforcement, custom roles, org API keys,
  envelope encryption (`CBT_MASTER_KEY`), structured audit logs, and metadata
  forward migrations (`v1` → `v6`).
- Add governed `/couchbase/query-config`, `EXPLAIN` keyspace gating, row-level
  security (RLS), and field-level security (FLS) with role preview.
- Add wire-compatible Document & Bulk Data API (`/api/v2/data` and standalone
  data server), chunked file upload analyzer and background importer
  (`/uploads`), CSV/NDJSON/ZIP/PDF/PNG reporting (`/reports` and
  `/api/v2/reports`), OIDC + SAML 2.0 SSO (`/auth` and `/security/sso`), CSRF
  session guard, session rotation, SSRF defenses, and privilege caching.

## 1.1.4

### Patch Changes

- Add HMAC-SHA256 webhook request signing (`X-CBT-Signature`) with optional
  `previousSecret` key rotation across `/webhooks`, `/api/v2/webhooks`, MCP
  `cbt_save_webhook`, and alert webhook delivery.
- Rename `x-hdx-team` to `x-cbt-team` and internal `HDX_*` / ClickHouse
  identifiers to `CBT_*` / neutral names; fold duplicate-code clones and lower
  ESLint `--max-warnings` cap to `307`.

## 1.1.3

### Patch Changes

- Lower ESLint `--max-warnings` cap to the measured warning count (`310`) and
  enforce tight cap matching via `scripts/ci/lint-cap.mjs`.

## 1.1.2

### Patch Changes

- Propagate non-default `source.from.scopeName` across External API v2 chart
  queries, the AI assistant controller, and MCP source and query tools
  (`save_source`, `list_sources`, `describe_source`, event patterns, event
  deltas, and service health).

## 1.1.1

### Patch Changes

- Self-telemetry uses `@couchbase-traces/otel-node` instead of
  `@clickhouse/clickstack-node`. `CLICKSTACK_CAPTURE_HTTP_BODY` is renamed
  `CBT_CAPTURE_HTTP_BODY` (the old name is not read).

## 1.1.0

### Minor Changes

- Lock-stepped with the product at 1.1.0; no changes in this package.

## 1.0.2

### Patch Changes

- Lock-stepped with the product at 1.0.2. The development image locks its shared
  Yarn cache mount; the unused `IS_LOCAL_IMAGE` flag is removed.

## 1.0.1

### Patch Changes

- The UI and API image builds for amd64 and arm64 in one run again (locked Yarn
  cache mount).

## 1.0.0

### Major Changes

- First Couchbase Traces release, lock-stepped with the product at 1.0.0. See
  the root `CHANGELOG.md` for release notes.
