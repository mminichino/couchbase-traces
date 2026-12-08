# Access and data plan: teams, RBAC, data API, upload, export, SSO

Status: approved (`v1.2.0` release track).

Branch convention: one `mm--a<N>-<slug>` branch and one PR per phase, cut from `main` after the previous phase merges. AGENTS.md rules apply throughout (one phase at a time, green build before the next, no push without explicit instruction; autonomous execution and PR merge after green checks are permitted when explicitly requested by the user).

## 1. Goals

1. **Multiple teams.** A team is an isolated workspace that owns its connections, sources, dashboards, saved searches, alerts, webhooks and API keys. A user can belong to several teams and switches between them. The first self-registered user creates the `Admin` team.
2. **RBAC.** Feature privileges (what a user can do in Couchbase Traces) plus data privileges (what a user can read or write in Couchbase, per source), custom roles, row-level and field-level security. Built-in roles: `viewer`, `editor`, `admin`, `superuser`. Users and teams both carry roles.
3. **Add and change data.** A wire-compatible document and bulk API (index, create, update, delete, get, multi-get, bulk, delete-by-query, update-by-query) and file upload for CSV, NDJSON and log files, both governed by data privileges.
4. **Export.** CSV and NDJSON export of dashboard and search data; PDF (and PNG) export of a dashboard, rendered server-side.
5. **SSO.** OIDC and SAML 2.0 alongside local accounts. IdP users map to users, IdP groups map to teams.

## 2. Decisions (recorded 2026-12-04)

| # | Decision | Source |
|---|---|---|
| D1 | Teams are isolated workspaces; users can be members of several teams and switch between them. | User |
| D2 | RBAC covers custom roles, per-feature and per-source privileges, and row-level and field-level security. | User |
| D3 | The data API is wire-compatible with the common document/bulk API shapes so existing shippers and clients work unchanged. | User |
| D4 | PDF export is rendered server-side by a headless-browser reporting worker. | User |
| D5 | Built-in roles are `viewer`, `editor`, `admin`, `superuser`. The `Admin` team holds `superuser`. | User |
| D6 | `superuser` = `admin` + administration of users, teams, memberships, roles, role mappings and SSO, across all teams. `admin` manages everything else inside a team. | User, refined by plan |
| D7 | Local accounts and local teams stay the default. SSO users coexist with local users. Local password login is always available to superusers, so SSO misconfiguration cannot lock the deployment out. | User, refined by plan |
| D8 | No reference product is named anywhere in the repository. A CI guard enforces it (A0). Capability parity is the initial target; features are Couchbase Traces features. | User |
| D9 | Data privileges are enforced by Couchbase Traces on every query and write. The browser stops sending raw SQL++ for governed queries; the API renders SQL++ from the query config (A3). | Plan |
| D10 | Existing deployments migrate their single team to the `Admin` team, so every existing member becomes a superuser. This preserves today's behavior (every member can do everything); a superuser then reorganizes. | Plan |
| D11 | Gate protocol defaults to pausing for user review before merging each phase PR, while allowing autonomous end-to-end execution and merge after all phase gates and CI checks pass when explicitly requested by the user. | User |
| D12 | All phases A0–A11 ship together as Couchbase Traces `v1.2.0`. | User |

## 3. Privilege model

Defined once in `packages/common-utils/src/rbac/` and shared by the API (enforcement) and the app (UI gating).

### 3.1 Feature privileges (per team)

Each feature has the level `none`, `read` or `all`; some have sub-feature grants.

| Feature | `read` | `all` | Sub-features |
|---|---|---|---|
| `search` | Search, live tail, row detail, patterns | + save, edit, delete saved searches and pinned filters | `exportData` |
| `charts` | Chart explorer | + save to dashboard | |
| `dashboards` | View | + create, edit, delete, import | `exportData`, `exportPdf` |
| `traces` | Span search, waterfall, service map | (same) | |
| `sessions` | Session replay | (same) | |
| `presetViews` | Kubernetes and services views | (same) | |
| `alerts` | View alerts and history | + create, edit, delete, silence | |
| `webhooks` | View | + manage | |
| `sources` | View sources and connections (no secrets) | + manage sources, connections, query settings | |
| `apiKeys` | Own personal access key | + manage team org API keys | |
| `ai` | Use AI assistant | (same) | |
| `mcp` | Use MCP server | (same) | |
| `clusterMonitor` | Couchbase cluster page | (same) | |
| `iac` | Export | + import | |
| `fileUpload` | — | Upload files (also needs a data write privilege) | |
| `rawQuery` | Submit hand-written SQL++ raw statements, and SQL fragments that fail the structural check (see A3.4). Fragments that pass the check need no `rawQuery` | (same) | |

### 3.2 Team administration and security privileges

| Privilege | Scope | Grants |
|---|---|---|
| `manageTeam` | Team | Team name, ingestion API key, collector auth, team settings |
| `manageSecurity` | Global | Users, teams, memberships, roles, role mappings, SSO providers, audit log |

### 3.3 Data privileges (per source pattern, per team)

A data grant names source aliases or alias patterns (`logs-*`, `*`) and a set of privileges:

| Privilege | Allows |
|---|---|
| `read` | Query, field lists, value lists, export |
| `createDoc` | Create new documents only (append-only shippers) |
| `write` | `createDoc` + index (overwrite) and update |
| `delete` | Delete by id, delete-by-query |
| `manage` | Create a source (and its collection) on first write, change source settings |

A grant may add a **row filter** (a predicate, written in Lucene or SQL++, optionally templated with `{{user.email}}`, `{{user.name}}`, `{{user.teams}}`, `{{user.attributes.*}}`) and a **field grant** (allowed field paths with wildcards, optional except-list). Across roles, rows visible are the union of each grant's filter and fields visible are the union of each grant's fields.

### 3.4 Built-in roles

| Role | Features | Team admin | Data |
|---|---|---|---|
| `viewer` | All at `read`; no `fileUpload`, no `rawQuery` (a viewer can still use SQL filter mode with a validated fragment) | — | `read` on `*` |
| `editor` | All at `all` except `sources`, `apiKeys`, `iac` at `read`; `rawQuery`; no `fileUpload` | — | `read` on `*` |
| `admin` | All at `all` | `manageTeam` | `read`, `write`, `delete`, `manage` on `*` |
| `superuser` | All at `all`, in every team, without membership | `manageTeam` everywhere | All on `*` in every team |
| | | `manageSecurity` | |

Built-in roles are immutable. Custom roles are created by superusers and are global definitions applied per team.

### 3.5 Role assignment and resolution

- A **team** carries roles that apply to all its members in that team.
- A **membership** (user in team) carries roles for that user in that team.
- Effective privileges of user U in team T = union of T's roles and U's roles in T. Holding `superuser` anywhere makes U a superuser everywhere.
- Org API keys carry a role subset chosen at creation, capped by the creator's privileges, and are re-intersected with the creator's current privileges at use.
- Guards: the `Admin` team cannot be deleted or lose `superuser`; the last superuser cannot be removed or demoted.

## 4. Phases

| Phase | File | Delivers | Depends on |
|---|---|---|---|
| A0 | [A0-foundations.md](A0-foundations.md) | Naming guard, spikes, schema designs, approved privilege catalog | — |
| A1 | [A1-multi-team.md](A1-multi-team.md) | Teams, memberships, team switcher, Add team, migration | A0 |
| A2 | [A2-rbac-core.md](A2-rbac-core.md) | Privilege engine, built-in and custom roles, route enforcement, security UI, audit | A1 |
| A3 | [A3-query-authorization.md](A3-query-authorization.md) | Server-rendered queries, source-level read enforcement on every path | A2 |
| A4 | [A4-row-field-security.md](A4-row-field-security.md) | Row filters and field grants | A3 |
| A5 | [A5-data-api.md](A5-data-api.md) | Wire-compatible document and bulk API | A2 (A4 for restricted-user rules) |
| A6 | [A6-file-upload.md](A6-file-upload.md) | CSV, NDJSON and log file upload | A5 |
| A7 | [A7-data-export.md](A7-data-export.md) | Report job framework; CSV and NDJSON export | A4 |
| A8 | [A8-pdf-export.md](A8-pdf-export.md) | Reporting worker; PDF and PNG dashboard export | A7 |
| A9 | [A9-sso-oidc.md](A9-sso-oidc.md) | SSO framework, identity linking, group-to-team sync, OIDC | A2 |
| A10 | [A10-sso-saml.md](A10-sso-saml.md) | SAML 2.0 | A9 |
| A11 | [A11-hardening-release.md](A11-hardening-release.md) | Role-matrix E2E, security review, docs, upgrade test, release | All |

A5–A6, A7–A8 and A9–A10 are independent tracks once their dependencies are met and can run in any order; one phase is in flight at a time.

## 5. Gate protocol (every phase)

A phase is done when all of the following hold:

1. `make ci-lint`, `make ci-unit`, `yarn ci:int` (Couchbase 8.0.x pinned image) green.
2. Playwright E2E green for any phase that changes `packages/app`.
3. `scripts/ci/check-reference-product-text.mjs` (A0) green.
4. `scripts/ci/check-openapi-sync.sh` green for any API change; ratchet and lint caps not regressed.
5. Upgrade test green from phase A1 onward: a v1.1.x `cbt_meta` snapshot migrates and the app works.
6. The phase's own acceptance tests and gate checklist pass, with evidence (test names, logs, screenshots) in the PR description.
7. Docs for the phase's user-visible surface are written in `docs/`.
8. One PR from the phase branch. By default, pause for user review before merging; when autonomous mode is explicitly requested by the user, merge once all phase gates and required CI checks pass and proceed to the next phase.

## 6. Resolved open items

| # | Item | Resolution |
|---|---|---|
| O1 | Product-identification response header on the wire-compatible Data API. | Resolved (A0): Do not emit any third-party product-identification header (`D8`). Support standard HTTP/NDJSON shippers and clients (Vector `http` sink, Fluent Bit `http` output, Logstash `http` output, `curl`, `fetch`, Python `requests`/`httpx`, Go `net/http`, `cbt` CLI) that do not perform vendor-lock product header checks. Documented in [S5-bulk-kv-upsert.md](spikes/S5-bulk-kv-upsert.md). |
| O2 | Release version for this work. | Resolved (User): Release all phases A0–A11 as `v1.2.0`. |
