# Couchbase Traces Changelog

Release-level highlights. Upstream history is in docs/upstream/CHANGELOG.md.

## v1.2.0 — 2026-12-06

<!-- cbt-release-notes version=1.2.0 inputs=v120-release -->

**Couchbase Traces 1.2.0**

Enterprise access control, data ingestion, reporting, and single sign-on:
multi-team workspaces, role-based access control (RBAC) with row-level and
field-level security, wire-compatible Document & Bulk Data API, browser file
upload, CSV/NDJSON/ZIP/PDF/PNG reporting, and OpenID Connect (OIDC) + SAML 2.0
SSO.

### ✨ Features

- **Multi-team workspaces & RBAC (`A0`–`A2`)**: users can belong to multiple
  teams with instant team switching (`x-cbt-team`), built-in roles (`admin`,
  `editor`, `viewer`, `ingest_only`) plus custom roles across 14 feature areas,
  sub-features, source wildcard grants, org-scoped API keys, alert `runAs`
  execution principals, AES-256-GCM envelope encryption (`CBT_MASTER_KEY`) for
  sensitive secrets at rest, and structured audit logging across `cbt_meta` and
  stdout.
- **Governed query authorization, RLS & FLS (`A3`–`A4`)**: server-rendered
  `/couchbase/query-config`, `EXPLAIN` keyspace gating on raw SQL++
  (`/couchbase/query`), parameterized row-level security predicates (`lucene` or
  AST-restricted SQL++ with `$user.*` / `$team.*` variables), and field-level
  projection/masking (`allow`, `deny`, `sha256`, `redact`) with live role
  preview.
- **Document & Bulk Data API (`A5`)**: wire-compatible
  single-document CRUD, optimistic concurrency (`if_seq_no` / `if_primary_term`
  mapped to Couchbase CAS), streaming `_bulk` NDJSON ingestion (plain + gzip),
  Query DSL `_count`, `_delete_by_query`, `_update_by_query` with restricted
  field scripts, async `_tasks`, and standalone shipper listener (`9220`).
- **Browser file upload (`A6`)**: streaming chunked CSV, NDJSON, and structured
  log upload wizard (up to 500 MB) with automatic schema/timestamp inference,
  field type overrides, new or existing source targeting, and background KV
  batch import jobs.
- **Data & visual reporting (`A7`–`A8`)**: streaming and background CSV, NDJSON,
  and multi-tile ZIP exports with CSV formula-injection mitigation, plus
  headless Playwright Chromium dashboard PDF & PNG rendering via the isolated
  `@couchbase-traces/reporter` worker (`Print` and `Preserve` layouts) with
  one-time render tokens.
- **Enterprise SSO — OIDC & SAML 2.0 (`A9`–`A10`)**: multi-provider OIDC
  (Authorization Code + S256 PKCE, discovery, encrypted client secrets) and SAML
  2.0 (SP metadata, XML signature verification, encrypted assertions, Replay
  cache, SP- and IdP-initiated Single Logout), JIT user provisioning, group-to-team
  and group-to-role claim mapping, and emergency local-admin recovery.
- **Security hardening (`A11`)**: global CSRF session guard on state-changing
  cookie routes, session rotation on password/OIDC/SAML login, strict SSRF
  validation on IdP discovery and webhooks, store-scoped privilege caching with
  mutation invalidation, and OpenAPI 3.0 spec coverage for Data API endpoints.

### ⚠️ Upgrade notes

- **Automatic `cbt_meta` forward migration (`v1` → `v6`)**: existing `v1.1.x`
  deployments migrate automatically on startup, backfilling memberships,
  built-in roles, source aliases, envelope-encrypted credentials, and new
  security/data/reporting collections (`roles`, `memberships`, `audit_logs`,
  `org_api_keys`, `sso_providers`, `user_identities`, `auth_transactions`,
  `data_tasks`, `upload_jobs`, `report_jobs`, `report_chunks`, `render_tokens`).
- **Secrets encryption (`CBT_MASTER_KEY`)**: set `CBT_MASTER_KEY` (32-byte
  base64/hex key) in production to envelope-encrypt connection passwords,
  webhook secrets, and SSO provider keys at rest; development setups derive a
  deterministic key from `SESSION_SECRET` with a startup warning.

### 📋 Supported versions and images

- Couchbase Server Enterprise 8.0 or later (tested on 8.0.3), or Capella on 8.x,
  with the Data, Query, Index, and Search services. Community Edition and 7.x
  are not supported.
- Images: `ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`,
  `ghcr.io/mminichino/couchbase-traces-reporter`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, tagged `1.2.0`, `1.2`,
  `1`, and `latest`.
- The `cbt` CLI is attached to the GitHub release for Linux x64 and macOS.

## v1.1.4 — 2026-12-03

<!-- cbt-release-notes version=1.1.4 inputs=v114-release -->

**Couchbase Traces 1.1.4**

Webhook HMAC-SHA256 request signing with zero-downtime secret rotation, complete
removal of legacy ClickHouse connection identifiers and internal `hdx` naming,
and zero duplicate-code clones enforced by a blocking `jscpd` CI gate.

### ✨ Features

- **Webhook HMAC-SHA256 signing (P12)**: generic and incident.io alert webhooks
  now accept optional `secret` and `previousSecret` fields across the UI,
  internal `/webhooks` routes (masked on read), External API v2
  (`/api/v2/webhooks`, write-only), and MCP (`cbt_save_webhook`). Outbound
  deliveries include `X-CBT-Signature: t=<unix_sec>,v1=<hex>[,v1=<prevHex>]`
  computed over `<t>.<rawBody>` and strip spoofed custom `X-CBT-Signature`
  headers. See `docs/alert-webhook-template-variables.md` for receiver
  verification examples.

### ⚠️ Upgrade notes

- **Renamed headers and local config paths (P4)**: the team-scoping request
  header is now `x-cbt-team` (replacing `x-hdx-team`), `docker/hyperdx/` is now
  `docker/cbt/`, and local CLI/dev-slot state now lives under
  `~/.config/couchbase-traces` instead of `~/.config/hyperdx`.
- **Legacy ClickHouse connection fields removed (P1)**: legacy ClickHouse
  connection schema fields (`hasClickHouse`, `clickhouseSetting`, `host`,
  `username`) and the read-only legacy ClickHouse connection UI branch have been
  removed.

### 🧹 Maintenance

- **Zero duplicate-code clones & blocking `jscpd` gate (P6a, P6)**: folded all
  100 pre-existing duplicate-code clones across workspace packages into shared
  helpers, required documented reasons in `scripts/ci/dupes.mjs` for every
  `.jscpd.json` ignore pattern, and made `yarn dupes:all` blocking in
  `make ci-lint` and CI workflows.
- **Internal identifier cleanup & ratchets (P1, P4)**: renamed internal
  ClickHouse- and `hdx`-prefixed helpers, sentinel prefixes (`__cbt_*`), and the
  benchmark package (`@couchbase-traces/cbt-eval`), and ratcheted ESLint
  `--max-warnings` caps down (`api`: `307`, `app`: `492`, `common-utils`: `79`;
  `api/as-any`: `71`).

### 📋 Supported versions and images

- Couchbase Server Enterprise 8.0 or later (tested on 8.0.3), or Capella on 8.x,
  with the Data, Query, Index, and Search services. Community Edition and 7.x
  are not supported.
- Images: `ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, tagged `1.1.4`, `1.1`,
  `1`, and `latest`.
- The `cbt` CLI is attached to the GitHub release for Linux x64 and macOS.

## v1.1.3 — 2026-12-03

<!-- cbt-release-notes version=1.1.3 inputs=v113-release -->

**Couchbase Traces 1.1.3**

A maintenance release: Couchbase init scripts wait for active cluster rebalances
to finish before provisioning metadata, and CI enforces tight ESLint warning
caps and raised `@couchbase-traces/common-utils` test coverage floors.

### 🐛 Bug Fixes

- **Couchbase init rebalance gate (P9)**: `docker/couchbase/init.sh` and
  `port/couchbase-test/init.sh` now poll `GET /pools/default/rebalanceProgress`
  until `.status === "none"` with a bounded timeout before creating indexes or
  provisioning metadata, exiting `1` with a clear message on timeout instead of
  treating empty `curl` output as `"none"`.

### 🧹 Maintenance

- **Tight ESLint `--max-warnings` caps (P5, P17)**: lowered package warning caps
  to exact measured counts (`api`: `310`, `app`: `495`, `common-utils`: `80`)
  and enforced exact full-package cap matching via `scripts/ci/lint-cap.mjs` and
  `scripts/ci/ratchet.mjs`.
- **Shared utilities coverage floors (P7)**: raised
  `@couchbase-traces/common-utils` Jest coverage thresholds to measured integer
  floors (`statements: 82`, `branches: 73`, `functions: 78`, `lines: 83`).

### 📋 Supported versions and images

- Couchbase Server Enterprise 8.0 or later (tested on 8.0.3), or Capella on 8.x,
  with the Data, Query, Index, and Search services. Community Edition and 7.x
  are not supported.
- Images: `ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, tagged `1.1.3`, `1.1`,
  `1`, and `latest`.
- The `cbt` CLI is attached to the GitHub release for Linux x64 and macOS.

## v1.1.2 — 2026-12-02

<!-- cbt-release-notes version=1.1.2 inputs=v112-release -->

**Couchbase Traces 1.1.2**

A bug-fix release for deployments that store telemetry in a non-default
Couchbase scope (for example `logs.app.events`).

### 🐛 Bug Fixes

- **Non-default Couchbase scopes**: metadata inspection, search filters and
  facet value lists, search-bar autocomplete, source configuration forms,
  dashboards, alert preview charts, Kubernetes and Services views, External API
  v2 chart queries, the AI assistant, MCP source and query tools, and the `cbt`
  CLI now forward `source.from.scopeName` instead of falling back to `default`
  and failing with `Scope not found in CB datastore default:<bucket>.default`.

## v1.1.1 — 2026-11-27

<!-- cbt-release-notes version=1.1.1 inputs=v111-release -->

**Couchbase Traces 1.1.1**

A maintenance release: the last `@clickhouse/*` packages are gone, replaced
by Couchbase Traces' own UI components and self-telemetry. The browser bundle
is about 300 KB (gzip) smaller on first load.

### ⚠️ Upgrade notes

- **Renamed setting:** `CLICKSTACK_CAPTURE_HTTP_BODY` is now
  `CBT_CAPTURE_HTTP_BODY`. The old name is no longer read: if you set it,
  rename it, or the API and Next.js server stop recording HTTP bodies on their
  self-telemetry spans. Nothing else changes; see DEPLOY.md.

### 🧹 Maintenance

- **UI**: badges and separators are local components with the same look; the
  ClickHouse UI kit is no longer installed.
- **Self-telemetry**: the API, task runner and Next.js server use the new
  `@couchbase-traces/otel-node` package, and the browser RUM and session
  replay code lives in the app. Session replay records keep the same format,
  so existing recordings still play.
- **Licenses**: the ported Apache-2.0 code is credited in `NOTICE`; the
  dependency license report is regenerated.
- **CI**: a new check fails on any `@clickhouse/*` dependency or import.
- **Docs**: open and proposed work is tracked in `docs/backlog.md`.

## v1.1.0 — 2026-11-27

<!-- cbt-release-notes version=1.1.0 inputs=v110-release -->

**Couchbase Traces 1.1.0**

Opt-in completed-requests logging in setup, release-image checks that finish in
minutes instead of an hour and a half, and repository cleanups.

### ✨ Features

- **Setup**: `ingest setup` can set the cluster-wide completed-requests log
  settings, so the product's tagged (`hdx-…`) queries show up in
  `system:completed_requests`. Set `CBT_COUCHBASE_COMPLETED_THRESHOLD_MS`
  (`0` logs every request) and optionally `CBT_COUCHBASE_COMPLETED_LIMIT`.
  Unset leaves the cluster as it is. Setup writes only values that differ,
  `--dry-run` shows what it would change, and it needs Full Admin or Cluster
  Admin (without it, setup warns and continues). Capella clusters are skipped
  with a notice. See DEPLOY.md for the Query memory cost of logging every
  request.

### 🐛 Bug Fixes

- **Team settings tests**: "cancel team name editing" no longer reads the
  "My team" placeholder shown while the team loads; it was the most frequently
  retried end-to-end test.

### 🧹 Maintenance

- CI builds the release images for `linux/amd64` and `linux/arm64` on native
  runners (about 12 minutes each, down from about 95 under emulation). Pull
  requests run them only when Dockerfiles, release scripts, manifests or the
  lockfile change. A new check fails on the shared-cache pattern that broke
  the 1.0.0 image build.
- The phase specs moved from the repository root to `docs/history/`.
- The Main workflow no longer triggers on an unused `v1` branch.

## v1.0.2 — 2026-11-27

<!-- cbt-release-notes version=1.0.2 inputs=v102-release -->

**Couchbase Traces 1.0.2**

A maintenance release: cleanup, two end-to-end test fixes, and a CI check
that catches the multi-platform image build failure that stopped 1.0.0.

### 🐛 Bug Fixes

- **Dashboards**: the Add menu stays disabled until the dashboard has loaded.
  A group added right after opening a dashboard could be silently dropped.
- **Dashboard tests**: two occasionally retried end-to-end tests now wait for
  the right state instead of racing it: adding a group waits for the save, and
  table cell actions use the hovered cell's own popover rather than one still
  closing from the previous cell.

### 🧹 Maintenance

- Removed the unused no-authentication all-in-one image stage, its build script
  and entry scripts. The published all-in-one image is unchanged.
- CI builds every release image for `linux/amd64` and `linux/arm64` together
  (nothing pushed), so the D33 class of failure shows up before a release.
- The development API and UI Dockerfiles lock their shared Yarn cache too.

### 📋 Supported versions and images

- Couchbase Server Enterprise 8.0 or later (tested on 8.0.3), or Capella on 8.x,
  with the Data, Query, Index, and Search services. Community Edition and 7.x
  are not supported.
- Images: `ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, tagged `1.0.2`, `1.0`,
  `1`, and `latest`.
- The `cbt` CLI is attached to the GitHub release for Linux x64 and macOS.

## v1.0.1 — 2026-11-26

<!-- cbt-release-notes version=1.0.1 inputs=v101-release -->

**Couchbase Traces 1.0.1**

The first published release. It contains everything in 1.0.0 (below), which was
tagged but never published: two release-blocking defects, D33 and D34, stopped
its images and CLI binaries. v1.0.1 fixes both.

### 🐛 Bug Fixes

- **Multi-platform image builds (D33)**: the UI and API image's `yarn install`
  shared one BuildKit cache between the amd64 and arm64 builds and cleaned it
  mid-build, which broke the 1.0.0 publish. The cache is now locked per build
  and no longer cleaned.
- **CLI binaries (D34)**: the compiled `cbt` binaries read `package.json` at
  startup, which a compiled binary does not contain, so every command failed.
  The version is now inlined at build time (it would have shown `0.0.0`), and CI
  now runs each binary's `--version` and `--help`.

### 📋 Supported versions and images

- Couchbase Server Enterprise 8.0 or later (tested on 8.0.3), or Capella on 8.x,
  with the Data, Query, Index, and Search services. Community Edition and 7.x
  are not supported.
- Images: `ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, tagged `1.0.1`, `1.0`,
  `1`, and `latest`. No `1.0.0` images were published.
- The `cbt` CLI is attached to the GitHub release for Linux x64 and macOS.

## v1.0.0 — 2026-11-26

<!-- cbt-release-notes version=1.0.0 inputs=r8-release -->

**Couchbase Traces 1.0.0**

> Tagged (`v1.0.0`) but never published: no images, CLI binaries, or GitHub
> release exist for it because of D33 and D34. Install 1.0.1 or later.

The first release of Couchbase Traces: the full HyperDX observability product,
rebranded, running on Couchbase Server Enterprise 8.x and Capella with SQL++ in
place of ClickHouse. This release includes the 0.1.0 acceptance baseline, which
was never tagged.

### 💥 Breaking Changes

- **Couchbase replaces ClickHouse**: telemetry is stored in Magma collections
  and queried with SQL++. ClickHouse connections and data cannot be migrated.
- **App metadata is stored in Couchbase**: teams, users, sources, dashboards,
  saved searches, and alerts live in the `cbt_meta` bucket. MongoDB is no longer
  used or supported.
- **New environment prefix**: settings use the `CBT_` prefix (for example
  `CBT_COUCHBASE_CONNSTR`, `CBT_METADATA_*`, and `CBT_INGEST_*`). Upstream
  variable names are not read.
- **PromQL is not available**: Prometheus remote-write and PromQL tiles and
  filters were dropped with sign-off. Use SQL++ charts and filters instead.

### ✨ New Features

- **SQL++ data layer**: search (Lucene and SQL filters), the histogram, live
  tail, event patterns and deltas, charts and dashboards, traces and the service
  map, all five metric types, session replay, alerts, and Kubernetes views query
  Couchbase with named parameters.
- **Feature parity**: every upstream feature is ported or replaced. Two are
  dropped with sign-off (PromQL and the careers page); see
  [docs/parity.md](https://github.com/mminichino/couchbase-traces/blob/main/docs/parity.md).
- **Ingest setup**: the `ingest` service creates collections, indexes, and
  Search indexes, and on self-managed clusters optionally the buckets and users.
- **Capella support**: an override file points the stack at a Capella 8.x
  cluster; see
  [docs/capella.md](https://github.com/mminichino/couchbase-traces/blob/main/docs/capella.md).
- **Query attribution**: each query carries a client context id and a trailing
  comment naming its source, both visible in `system:completed_requests`.

### 🔀 Known differences from upstream

- An outer `HAVING` runs as a `WHERE` on a wrapper query. Results are the same,
  and some shapes that fail upstream now run.
- Unknown field names are rejected before MCP queries run, matching upstream's
  error.
- Table descriptions report indexes and document counts instead of ClickHouse
  table settings.
- Documents have no stored key order, so the JSON viewer's "original" order is
  alphabetical.

### 📋 Supported versions and images

- Couchbase Server Enterprise 8.0 or later (tested on 8.0.3), or Capella on 8.x,
  with the Data, Query, Index, and Search services. Community Edition and 7.x
  are not supported.
- Images: `ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, tagged `1.0.0`, `1.0`,
  `1`, and `latest`. The all-in-one image is built locally only.
- The `cbt` CLI is attached to the GitHub release for Linux x64 and macOS.
