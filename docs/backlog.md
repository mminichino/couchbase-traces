# Couchbase Traces backlog

The open work after 1.3.0. Released and fixed items stay in
[`history/v1-release-plan.md`](./history/v1-release-plan.md) (section 2.2 for
the original post-1.0 list, section 9.1 for defects) and
[`history/port-notes.md`](./history/port-notes.md). An item moves out of this
file when its PR merges; record the outcome in the changelog for the release
that ships it.

1.3.0 shipped H1 to H10 (internal identity cleanup, the naming guard, and the
telemetry rewrite on the OpenTelemetry JS SDK). Couchbase is the only
supported data store, with no compatibility shims for other stores.

## Summary

| ID  | Title                                                    | Proposed target    | Size | Blocked on        |
| --- | -------------------------------------------------------- | ------------------ | ---- | ----------------- |
| P12 | Remaining upstream AI controller TODOs                   | later              | S    | —                 |
| P16 | Browser telemetry on experimental OTel packages          | watch              | S    | upstream releases |
| P8  | Rollup collections for value lists                       | only on regression | L    | latency evidence  |
| W1  | Q61 watch: E2E waits under CI load                       | watch              | —    | —                 |
| W2  | Flaky-test watch list                                    | watch              | —    | —                 |
| W3  | Integration shard 2 balance                              | watch              | —    | a shard timeout   |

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
