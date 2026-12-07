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

| ID  | Title                                                    | Proposed target    | Size | Blocked on                   |
| --- | -------------------------------------------------------- | ------------------ | ---- | ---------------------------- |
| H1  | Privilege cache lag across replicas                      | 1.3                | M    | —                            |
| H2  | Page audit log and role cleanup                          | 1.3                | S    | —                            |
| H3  | Shared storage for chunked uploads                       | 1.3                | M    | —                            |
| H4  | `_update_by_query` consistency                           | 1.3                | S    | —                            |
| H5  | Reporter sandbox test                                    | 1.3                | S    | —                            |
| H6  | Tracked `.env` with fixed dev tokens                     | 1.3                | S    | —                            |
| H7  | SQL++ type names in query responses                      | 1.3                | S    | —                            |
| H8  | Internal identity cleanup                                | 1.3                | L    | —                            |
| H9  | Extend the naming guard                                  | 1.3                | S    | H8                           |
| H10 | Rewrite telemetry on the OpenTelemetry JS SDK (optional) | 1.3                | M    | —                            |
| P12 | Remaining upstream AI controller TODOs                   | later              | S    | —                            |
| P16 | Browser telemetry on experimental OTel packages          | watch              | S    | upstream releases            |
| F1  | Couchbase Node SDK 4.8                                   | when listed        | S    | Couchbase compatibility list |
| P8  | Rollup collections for value lists                       | only on regression | L    | latency evidence             |
| W1  | Q61 watch: E2E waits under CI load                       | watch              | —    | —                            |
| W2  | Flaky-test watch list                                    | watch              | —    | —                            |
| W3  | Integration shard 2 balance                              | watch              | —    | a shard timeout              |

## Items

### H1: Privilege cache lag across replicas

- **Description:** RBAC privilege caches (`CBT_RBAC_CACHE_TTL_MS`) are per
  replica, so a role change can take up to the TTL to apply on other replicas.
- **Rationale:** Revoked access should take effect within a bounded, documented
  time.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** The lag is bounded and documented, or invalidation messages
  reach every replica; a two-replica test shows a revoked privilege applies
  within the stated bound.

### H2: Page audit log and role cleanup

- **Description:** Audit log and role cleanup read at most 1,000 rows and filter
  in memory.
- **Rationale:** Large installs silently skip rows past the cap.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** Cleanup and audit queries page through all rows with a keyset
  cursor; a test with more than 1,000 rows passes.

### H3: Shared storage for chunked uploads

- **Description:** Chunked uploads are staged on local disk, so multi-replica
  deployments need shared storage or sticky routing.
- **Rationale:** Uploads fail when chunks land on different replicas.
- **Target:** 1.3.
- **Dependencies:** item 20 documents the 1.2.1 limitation.
- **Acceptance:** Chunks are staged in shared or Couchbase-backed storage; a
  two-replica test uploads a file whose chunks hit both replicas.

### H4: `_update_by_query` consistency

- **Description:** After the first page, `_update_by_query` reads use
  `NotBounded` consistency and can miss recent writes.
- **Rationale:** Updates can skip documents written just before the call.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** Every page uses `RequestPlus` or an equivalent bound; a test
  writes during paging and sees all documents updated.

### H5: Reporter sandbox test

- **Description:** Test the reporter against `/ready` under restricted seccomp
  and AppArmor profiles.
- **Rationale:** The reporter should run in hardened container runtimes.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** A CI or documented manual test starts the reporter with
  restricted profiles and `/ready` returns 200.

### H6: Tracked `.env` with fixed dev tokens

- **Description:** The repository tracks a `.env` with fixed dev tokens, and
  `DEPLOY.md` tells operators to copy it.
- **Rationale:** Copying fixed tokens into production is unsafe.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** `.env` is untracked, `.env.example` holds placeholders,
  `DEPLOY.md` says to generate secrets, and `make dev` still works from a clean
  clone.

### H7: SQL++ type names in query responses

- **Description:** Query responses carry ClickHouse column type names such as
  `UInt64`.
- **Rationale:** Users should see SQL++ type names.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** Responses use SQL++ type names; UI and API tests are updated.

### H8: Internal identity cleanup

- **Description:** Remove the `@hyperdx/lucene` fork, dead ClickHouse dialect
  code, ClickHouse error and setting names, about 200 comments and test files,
  and clean `cbt-eval`, `port/` and docs.
- **Rationale:** Internal names still mention HyperDX and ClickHouse.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** A search finds no HyperDX or ClickHouse text outside `NOTICE`
  and `licenses/`.

### H9: Extend the naming guard

- **Description:** Extend the naming guard to HyperDX and ClickHouse, with
  `NOTICE` and `licenses/` allowlisted.
- **Rationale:** Keeps the cleanup from regressing.
- **Target:** 1.3.
- **Dependencies:** H8.
- **Acceptance:** The guard fails on any new HyperDX or ClickHouse text outside
  the allowlist.

### H10: Rewrite telemetry on the OpenTelemetry JS SDK (optional)

- **Description:** Rewrite the self-telemetry code on the OpenTelemetry JS SDK
  so the ported Apache code can go.
- **Rationale:** Lets `NOTICE` and `licenses/Apache-2.0-ClickHouse.txt` be
  removed.
- **Target:** 1.3.
- **Dependencies:** none.
- **Acceptance:** No ported code remains, `NOTICE` and the Apache license file
  are removed, and telemetry tests pass.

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
