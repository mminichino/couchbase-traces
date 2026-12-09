# AGENTS.md

Project context for coding assistants working on Couchbase Traces. Read this file in full before any task. The port phases are complete; their specs are archived in `docs/history/` (`COUCHBASE_PORT_PLAN.md` was never committed, a Phase 0 waiver). Release plans are archived in `docs/history/plans/`; follow the rules here throughout.

## Goal

Couchbase Traces is an observability product (search, charts, dashboards, traces, metrics, session replay, alerts) that runs on Couchbase Server Enterprise 8.x / Capella with SQL++. Couchbase is the only supported data store. Every shipped feature is preserved.

## Constants

Change these here and nowhere else. Plans refer to them by name.

| Name | Value |
|---|---|
| `ORIGIN_URL` | `https://github.com/mminichino/couchbase-traces.git` |
| `PRODUCT_NAME` | `Couchbase Traces` |
| `PRODUCT_SLUG` | `couchbase-traces` |
| `NPM_SCOPE` | `@couchbase-traces` |
| `ENV_PREFIX` | `CBT_` |
| `BRAND_ASSETS` | `branding/` in this project (logo SVGs, favicon, color tokens) |
| `SHORT_SLUG` | `cbt` |
| `DOCS_URL` | `https://www.couchbase-traces.com/docs/` |
| `IMAGE_REGISTRY` | `ghcr.io` |
| `IMAGE_NAMESPACE` | `mminichino` |
| `COUCHBASE_VERSION` | Couchbase Server Enterprise 8.x; minimum 8.0 |
| `COUCHBASE_DOCS` | `https://docs.couchbase.com/server/8.0/` |

## Target platform

- Couchbase Server Enterprise Edition 8.x, self-managed, and Capella clusters running 8.x. No support for 7.x or Community Edition, so Enterprise-only features such as window functions and anything introduced in 8.0 are allowed.
- Services required: Data, Query, Index, Search.
- Buckets use Magma storage, the 8.0 default.
- Check every SQL++ function, system keyspace, RBAC role, and REST endpoint against `COUCHBASE_DOCS`, not against older documentation or memory.
- Use the current Couchbase Node SDK 4.x release that lists Server 8.0 as supported.
- Dev and CI pin one Enterprise 8.0.x image tag, the latest maintenance release available on Docker Hub. Record the tag in `.env.example` (`COUCHBASE_IMAGE`).

## Scope

The product covers:

- Search: Lucene and SQL filters, histogram, results table, row detail, field sidebar, live tail, saved searches, event patterns, event deltas.
- Chart explorer and dashboards, including every aggregation and chart type.
- Traces: span search, waterfall, service map, log and trace correlation.
- Metrics: gauge, sum, histogram, exponential histogram, summary.
- Session replay.
- Alerts and every scheduled task that queries the data store.
- Kubernetes and any other preset views.
- Ingestion through the OpenTelemetry collector.
- Sources and connections, teams, users, auth, API keys, and the external API.

A feature is removed only with written sign-off recorded in `CHANGELOG.md`. Earlier sign-offs are in `docs/history/parity.md`.

## Rules

1. Work one phase at a time. Each phase ends with lint, type check, and unit tests green, then one commit. Do not start the next phase with a red build.
2. Verify every path and symbol named in a plan against the current source before editing. Names in a plan come from a point-in-time reading. Record corrections in the plan or the pull request.
3. Never import the `couchbase` npm package from `packages/app` or from any module the browser bundle reaches. It is a native addon and runs server-side only.
4. Every SQL++ statement uses named parameters for values. Identifiers are backtick-quoted through one helper that rejects any identifier containing a backtick.
5. Couchbase is the only data store. Do not add a second backend, a SQL dialect branch, or a compatibility shim for another store.
6. The unit and integration tests are the specification. Keep each test with its feature and change expected output only when the behavior change is intended.
7. Never push to `origin` without an explicit instruction from the user. Do not commit credentials, `.env` files with secrets, or Capella connection strings.
8. Keep `LICENSE` and the DeploySentinel copyright line intact in every phase.
   - The root `LICENSE` is the project's only attribution: it carries the DeploySentinel line and the `Copyright (c) 2026 Michael Minichino` line. There is no `NOTICE` and no `licenses/` directory, and no file may carry a "Ported from" header. The self-telemetry code in `packages/otel-node/src` and `packages/app/src/telemetry` is first-party, written from `docs/telemetry.md`. The naming guard (`scripts/ci/check-reference-product-text.mjs`) keeps legacy and reference-product names out of tracked file contents, file names and `yarn.lock` package names, except under `docs/history/` and the entries in `scripts/ci/reference-product-allowlist.json` (each needs a reason, and an entry that stops matching fails the check).
9. Stop and ask when: brand assets are missing from `BRAND_ASSETS`, or a feature cannot be expressed in SQL++ with the same result shape.

## Conventions

Merged from the earlier conventions docs and the Cursor rules for Playwright and UI sentence case. The sections above take precedence over anything here.

### Commands
- Use `yarn install` to install dependencies; it also installs the git hooks (husky, via the root `postinstall`; skipped when `HUSKY=0` or there is no `.git`). There is no `yarn setup`: Yarn 4 cannot run a workspace script before the first install.
- Use `yarn dev` to start the full stack with worktree-isolated ports.
- Use `yarn lint:fix` after finishing code edits to auto-fix formatting and lint across all packages.
- Use `make ci-lint` for lint and TypeScript check across all packages.
- Use `make ci-unit` for unit tests across all packages.
- In `packages/app`, use `yarn ci:unit` for unit tests and `yarn dev:unit` for watch mode.
- In `packages/api`, use `yarn ci:unit` for unit tests; use `make dev-int-build` once, then `make dev-int FILE=<TEST_FILE_NAME>` for integration tests.
- In `packages/common-utils`, use `yarn ci:unit`, `yarn dev:unit`, `yarn ci:int`, and `yarn dev:int`.
- Run a specific unit test with `yarn ci:unit <path/to/test.ts>` or `yarn ci:unit --testNamePattern="pattern"`.
- In `packages/cli`, type-check with `npx tsc --noEmit`.
- For E2E: install Chromium with `cd packages/app && yarn playwright install chromium`, then `make e2e`, or `make dev-e2e FILE=<name>` / `make dev-e2e GREP="<pattern>"`.
- For Playwright E2E helpers, follow `.claude/skills/playwright/SKILL.md` and run via `./scripts/test-e2e.sh --quiet <file>`.

### Code style
- Use TypeScript strictly; validate with Zod schemas.
- Before defining a type, Zod schema, helper, or component, search for an existing one (`packages/common-utils/src/` first, then the current package) and reuse it.
- Keep files under 300 lines; break down large components.
- Use custom Button/ActionIcon variants (`primary`, `secondary`, `danger`), `useConfirm` for confirmation dialogs, and sentence case for all user-facing UI text.
- Prefer Mantine components as the UI standard.
- Client state uses Jotai; server state uses TanStack Query; filters often live in URL params.
- Comments explain why, not what; omit self-evident restatements.
- Read `agent_docs/code_style.md` before writing or planning `packages/app` UI changes and before adding shared types, schemas, helpers, or components.
- Read `agent_docs/naming_objects.md` before adding or changing any name field (`InlineNameInput`).

### Testing
- Put tests in `__tests__/` directories; use Jest for unit and integration tests.
- Write or update tests alongside the implementation.
- When writing or fixing Playwright E2E tests, follow `.claude/skills/playwright/SKILL.md`.

### Repository layout
- Monorepo with Yarn 4.13.0 workspaces.
- `packages/app` — Next.js frontend (TypeScript, Mantine UI, TanStack Query).
- `packages/api` — Express backend (Node.js 22+, app metadata in the Couchbase `cbt_meta` bucket); also hosts MCP, External API v2, and OpAMP as sub-applications.
- `packages/common-utils` — shared TypeScript utilities for query parsing and validation.
- `packages/cli` — terminal CLI and interactive TUI (`cbt`) with its own `packages/cli/AGENTS.md`.
- `packages/otel-collector` — custom OpenTelemetry Collector (Go, OCB).
- `packages/cbt-eval` — AI eval framework for MCP server benchmarking.
- `docs/` — Docusaurus documentation site (`DOCS_URL`), a standalone Yarn project with its own lockfile. Published pages live in `docs/content/`; `docs/versioned_docs/` holds release snapshots cut by `make docs-version`. Release steps are in `docs/release.md`.
- Package-specific guides live under each package; cross-cutting agent docs live in `agent_docs/`.
