# Couchbase Traces backlog

The open work after P3 (`@clickhouse/*` packages removed). Released and fixed
items stay in [`v1-release-plan.md`](./v1-release-plan.md) (section 2.2 for the
original post-1.0 list, section 9.1 for defects) and
[`port-notes.md`](./port-notes.md). An item moves out of this file when its PR
merges; record the outcome in `port-notes.md` under the release that ships it.

Targets were accepted by the user on 2026-11-27; 1.1.1 shipped P3 only, 1.1.2
shipped the non-default `scopeName` fix (#62), and 1.1.3 shipped P9, P5, P7, and
P17 (#64). Patch releases (`1.1.x`) take fixes and CI or tooling work with no
user-visible change; minor releases (`1.x.0`) take anything users or API clients
can see.

## Summary

| ID  | Title                                                 | Proposed target                  | Size | Blocked on                       |
| --- | ----------------------------------------------------- | -------------------------------- | ---- | -------------------------------- |
| P6  | Make the jscpd clone check blocking                   | 1.2.0                            | M    | P6a                              |
| P6a | Fold the existing duplicate-code clones               | 1.2.0                            | M    | —                                |
| P12 | Upstream TODOs (webhook signing first)                | 1.2.0 (signing), later (rest)    | M    | design decision for signing      |
| P1  | ClickHouse-named identifiers and legacy connection UI | 1.2.0                            | M    | —                                |
| P4  | Internal `hdx` / `HyperDX` naming                     | 1.2.0 (internal), 2.0.0 (header) | L    | `x-hdx-team` transition decision |
| P16 | Browser telemetry on experimental OTel packages       | watch                            | S    | upstream releases                |
| F1  | Couchbase Node SDK 4.8                                | when listed                      | S    | Couchbase compatibility list     |
| P8  | Rollup collections for value lists                    | only on regression               | L    | latency evidence                 |
| W1  | Q61 watch: E2E waits under CI load                    | watch                            | —    | —                                |
| W2  | Flaky-test watch list                                 | watch                            | —    | —                                |
| W3  | Integration shard 2 balance                           | watch                            | —    | a shard timeout                  |

## Items

### P6a: Fold the existing duplicate-code clones

- **Description:** `yarn dupes:all` reports 100 clones (1.07%). The only clone
  not on `main` that P3 leaves is the 27-line import header shared by
  `NamespaceDetailsSidePanel.tsx` and `NodeDetailsSidePanel.tsx` (pre-existing;
  P3 changed one import line in each). Review each clone; fold the real
  duplicates into shared helpers and add the intentional ones to `.jscpd.json`
  ignores with a reason.
- **Rationale:** P6 cannot become blocking while the baseline has real
  duplicates.
- **Target:** 1.2.0.
- **Dependencies:** none.
- **Acceptance:** `yarn dupes:all` lists only clones that are ignored with a
  reason; tests green.

### P6: Make the jscpd clone check blocking

- **Description:** `.github/workflows/jscpd.yml` runs with `continue-on-error`,
  and the Makefile runs `-yarn dupes`, so new clones never fail a build.
- **Rationale:** duplication grows unnoticed.
- **Target:** 1.2.0.
- **Dependencies:** P6a.
- **Acceptance:** a PR that adds a clone over the configured size fails `jscpd`
  and `make ci-lint`; `main` is green.

### P12: Upstream TODOs

- **Description:** upstream `TODO`s that the port did not touch, for example
  `packages/api/src/tasks/checkAlerts/transports/generic.ts:203` ("handle real
  webhook security and signage") and six in `packages/api/src/controllers/ai.ts`
  (dedup with `DBSearchPageFilters`, JSON support, sort order, recovery logic).
- **Rationale:** webhook signing has security value: receivers cannot verify
  that an alert came from this server. The others are code-quality items.
- **Target:** webhook signing in 1.2.0 (user-visible: new webhook setting and
  header); the rest as normal backlog.
- **Dependencies:** a decision on the signing scheme (HMAC-SHA256 over the body
  with a per-webhook secret, header name, rotation).
- **Acceptance (signing):** each webhook can have a secret; deliveries carry a
  timestamped HMAC header; docs show verification; unit tests cover signing,
  missing secret (no header), and rotation; existing webhooks keep working.

### P1: ClickHouse-named identifiers and legacy connection UI

- **Description:** `toQuotedClickHouseKeyExpression` (31 refs),
  `toClickHouseKeyExpression`, `cleanClickHouseExpression`,
  `ClickhouseSettingForm` / `useUpdateClickhouseSettings`
  (`TeamQueryConfigSection.tsx`), `hasClickHouse` in `connection.ts`,
  `ConnectionForm.tsx` "ClickHouse (no longer supported)". The two "ClickHouse
  Terraform provider" strings stay: that provider is ClickHouse's (D2b).
- **Rationale:** the names describe a data store this product does not use and
  slow down anyone reading the code.
- **Target:** 1.2.0.
- **Dependencies:** none; stored `kind` values and IaC names that clients send
  keep their wire names.
- **Acceptance:** no `ClickHouse`/`Clickhouse` identifiers in `packages/*/src`
  outside the allowlisted wire names; remove-ch verify and the rebrand verify
  pass; tests green.

### P4: Internal `hdx` / `HyperDX` naming

- **Description:** 28 `hdx`/`HDX_` references in `packages` (`HDX_*` constants
  in `packages/app/src/config.ts`, `hdxMTViews.ts`, `hdxDebug.ts`), the
  `x-hdx-team` header the CLI sends, the `packages/hdx-eval` package name, and
  dev tooling paths `~/.config/hyperdx/{dev-slots,nx-cache}`.
- **Rationale:** consistency with the product name.
- **Target:** internal names in 1.2.0. The `x-hdx-team` header is part of the
  API contract: accept both `x-hdx-team` and `x-cbt-team` from 1.2.0, and drop
  the old name no earlier than 2.0.0.
- **Dependencies:** a decision on the header transition period.
- **Acceptance:** no `hdx` identifiers outside the header compatibility shim and
  `docs/upstream/`; the API accepts both headers with a test for each; the CLI
  sends the new one.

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
