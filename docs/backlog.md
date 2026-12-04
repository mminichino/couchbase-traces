# Couchbase Traces backlog

The open work after P3 (`@clickhouse/*` packages removed). Released and fixed
items stay in [`v1-release-plan.md`](./v1-release-plan.md) (section 2.2 for the
original post-1.0 list, section 9.1 for defects) and
[`port-notes.md`](./port-notes.md). An item moves out of this file when its PR
merges; record the outcome in `port-notes.md` under the release that ships it.

Targets were accepted by the user on 2026-11-27; 1.1.1 shipped P3 only, 1.1.2
shipped the non-default `scopeName` fix (#62), 1.1.3 shipped P9, P5, P7, and P17
(#64), and 1.1.4 shipped P6a, P6, P12 (webhook signing), P1, and P4 (#66, with
no backwards-compatibility shims for legacy ClickHouse connections or `hdx`
identifiers/headers, as decided on 2026-12-03).

## Summary

| ID  | Title                                           | Proposed target          | Size | Blocked on                   |
| --- | ----------------------------------------------- | ------------------------ | ---- | ---------------------------- |
| P18 | Helm chart (`charts/`) and GitHub Pages repo    | latest (no version bump) | M    | —                            |
| P12 | Remaining upstream AI controller TODOs          | later                    | S    | —                            |
| P16 | Browser telemetry on experimental OTel packages | watch                    | S    | upstream releases            |
| F1  | Couchbase Node SDK 4.8                          | when listed              | S    | Couchbase compatibility list |
| P8  | Rollup collections for value lists              | only on regression       | L    | latency evidence             |
| W1  | Q61 watch: E2E waits under CI load              | watch                    | —    | —                            |
| W2  | Flaky-test watch list                           | watch                    | —    | —                            |
| W3  | Integration shard 2 balance                     | watch                    | —    | a shard timeout              |

## Items

### P18: Helm chart under `charts/` published via GitHub Pages

- **Description:** add a Helm chart under `charts/` (for example
  `charts/couchbase-traces/`) that deploys the Couchbase Traces stack
  (`ghcr.io/mminichino/couchbase-traces`,
  `ghcr.io/mminichino/couchbase-traces-ingest`, and
  `ghcr.io/mminichino/couchbase-traces-otel-collector`, plus optional setup job)
  against Couchbase Server Enterprise 8.x or Capella. Create the `gh-pages`
  branch and enable GitHub Pages on the repository to host and serve the Helm
  chart repository (`index.yaml` and packaged `.tgz` chart archives). Keep the
  Helm chart `version` and `appVersion` in sync with the project version it
  deploys (registered in `scripts/release/version-locations.mjs` so
  `make version` and `make version-check` enforce lock-step versioning), with
  each chart version `X.Y.Z` deploying the `X.Y.Z` project container images.
  Update the release process (`docs/release.md` and release scripts/Makefile
  targets) so shipping any new version `X.Y.Z` packages and publishes a matching
  `X.Y.Z` chart version to `gh-pages`. When implemented, seed the chart
  repository with a chart for whatever the latest project version is at that
  time; this enhancement alone must not bump the project version.
- **Rationale:** gives Kubernetes operators a version-locked `helm install` /
  `helm upgrade` path served directly from GitHub Pages whose chart version
  always matches the container image version it deploys.
- **Target:** standalone enhancement; does not bump the project version on its
  own (initial chart is created for the latest shipped version at implementation
  time, and each subsequent release publishes a matching chart version).
- **Dependencies:** none (enabling GitHub Pages and pushing `gh-pages` runs on
  explicit maintainer instruction, matching `AGENTS.md` rule 7 and
  `docs/release.md`).
- **Acceptance:** chart lives under `charts/` and passes `helm lint` and
  `helm template` checks in CI; `Chart.yaml` `version` and `appVersion` equal
  the root project version and are checked by `make version-check`; rendered
  manifests default all three product images to tag `X.Y.Z` matching the chart
  version; `gh-pages` branch is created and GitHub Pages serves a valid Helm
  repo index (`helm repo add` and `helm pull` succeed for the current latest
  project version without bumping the project version); `docs/release.md`,
  `DEPLOY.md`, and release tooling create and publish a new chart version (while
  preserving prior versions in `index.yaml`) on every release.

### P12: Remaining upstream AI controller TODOs

- **Description:** webhook signing (`X-CBT-Signature` HMAC-SHA256 with key
  rotation) shipped in 1.1.4. Six upstream code-quality `TODO`s remain in
  `packages/api/src/controllers/ai.ts` (dedup with `DBSearchPageFilters`, JSON
  support, sort order, recovery logic).
- **Rationale:** code-quality cleanup in the AI assistant controller.
- **Target:** normal backlog.
- **Dependencies:** none.
- **Acceptance:** `ai.ts` `TODO`s resolved or explicitly closed with rationale;
  unit tests green.

### P16: Browser telemetry on experimental OTel packages (new in P3)

- **Description:** the browser telemetry ported in P3 depends on
  `@opentelemetry/browser-sdk` 0.6 and `@opentelemetry/browser-instrumentation`
  0.9 (pre-1.0, ESM only) and `@rrweb/record` ~2.2. Minor releases of pre-1.0
  packages may break the API; `@opentelemetry/browser-sdk/session` cannot be
  loaded by the app's Jest setup, so tests use a local `SessionSource` stand-in.
- **Rationale:** an upstream break would silently stop browser telemetry or
  session replay.
- **Target:** watch; review on every Renovate/Dependabot bump of these packages.
- **Dependencies:** upstream releases.
- **Acceptance (per bump):** `src/telemetry` tests pass, and a manual or E2E
  check shows a session with a replay in the Sessions page.

### F1: Couchbase Node SDK 4.8

- **Description:** move `couchbase` from 4.7.2 (api, common-utils, ingest) to
  4.8.x, which fixes a teardown hang (JSCBC-1520/1522) suspected in the PR #27
  CI stall.
- **Rationale:** the int-test watchdog (Q38) only fails fast; 4.8 removes the
  cause.
- **Target:** the first release after Couchbase lists 4.8 for Server 8.0.
- **Dependencies:** blocked on the Couchbase SDK compatibility list; on
  2026-11-27 it showed Node SDK 4.7 for Server 8.0, not 4.8 (AGENTS.md: use the
  release that lists Server 8.0).
- **Acceptance:** all three packages on the same 4.8.x; `make ci-int`,
  `bash port/couchbase-test/run.sh` and `make e2e` green; the watchdog stays.

### P8: Rollup collections for value lists

- **Description:** Phase 5 did not build `otel_*_kv_rollup_15m`; field-value
  lists sample instead.
- **Rationale:** only needed if field-value latency regresses on large data.
- **Target:** only on measured regression.
- **Dependencies:** latency evidence (field-value p95 against a stated budget).
- **Acceptance:** defined when evidence opens it; it would include rollup writes
  in ingest, index definitions, and parity tests for value lists.

### W1: Q61 watch, E2E waits under CI load

- **Description:** accepted (user, 2026-11-25): no timeout increases. When a
  spec misses a wait under CI load, open a D-numbered fix that makes the query
  cheaper or the wait correct. D32 (Kubernetes charts) and the v1.0.2
  `dashboard-container` and raw-SQL table-cell fixes came from this watch.
- **Target:** ongoing.
- **Acceptance:** each recurrence gets a D-numbered entry with root cause; no
  Playwright timeout changes.

### W2: Flaky-test watch list

- **Description:** tests that failed intermittently and were fixed, kept on
  watch: D8 (MCP reads of freshly written rows), D12 (grouped alert history
  order), D18 (common-utils live tests), D19 (`make ci-int` exit 1 after a green
  run), team "should cancel team name editing" (fixed in v1.1.0), and the P9
  harness timeout (fixed in v1.1.3).
- **Target:** ongoing.
- **Acceptance:** a recurrence reopens the item as a new D-number with the run
  link; three clean CI runs after a fix close it.

### W3: Integration shard 2 balance

- **Description:** shard 2 runs about 30 of its 55 minutes in tests (PR #42
  timings); shard policy (user, 2026-11-24): no shard changes unless a shard
  actually times out, then report before changing anything.
- **Target:** watch.
- **Dependencies:** a shard timeout.
- **Acceptance:** on a timeout, a report with per-shard timings precedes any
  change.
