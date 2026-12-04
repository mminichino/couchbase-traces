# Couchbase Traces backlog

The open work after P3 (`@clickhouse/*` packages removed). Released and fixed
items stay in [`v1-release-plan.md`](./v1-release-plan.md) (section 2.2 for the
original post-1.0 list, section 9.1 for defects) and
[`port-notes.md`](./port-notes.md). An item moves out of this file when its PR
merges; record the outcome in `port-notes.md` under the release that ships it.

Targets were accepted by the user on 2026-11-27; 1.1.1 shipped P3 only, 1.1.2
shipped the non-default `scopeName` fix (#62), 1.1.3 shipped P9, P5, P7, and P17
(#64), 1.1.4 shipped P6a, P6, P12 (webhook signing), P1, and P4 (#66, with no
backwards-compatibility shims for legacy ClickHouse connections or `hdx`
identifiers/headers, as decided on 2026-12-03), and P18 added the GitHub
Pages-hosted Helm chart under `charts/couchbase-traces/` seeded at `1.1.4`
without bumping the project version.

## Summary

| ID  | Title                                           | Proposed target    | Size | Blocked on                   |
| --- | ----------------------------------------------- | ------------------ | ---- | ---------------------------- |
| P12 | Remaining upstream AI controller TODOs          | later              | S    | —                            |
| P16 | Browser telemetry on experimental OTel packages | watch              | S    | upstream releases            |
| F1  | Couchbase Node SDK 4.8                          | when listed        | S    | Couchbase compatibility list |
| P8  | Rollup collections for value lists              | only on regression | L    | latency evidence             |
| W1  | Q61 watch: E2E waits under CI load              | watch              | —    | —                            |
| W2  | Flaky-test watch list                           | watch              | —    | —                            |
| W3  | Integration shard 2 balance                     | watch              | —    | a shard timeout              |

## Items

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
