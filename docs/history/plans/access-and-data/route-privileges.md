# Route & MCP tool privilege catalog

Status: approved Phase A0 privilege specification for Phase A2 route-registry enforcement (`packages/api/src/rbac/routeRegistry.ts`).

In Phase A2, a unit test walks the live Express router stack (`packages/api/src/api-app.ts`), External API v2 router (`packages/api/src/routers/external-api/v2/`), and MCP tool registrations (`packages/api/src/mcp/tools/`) and fails the build if **any** endpoint or MCP tool is missing an explicit declaration in the privilege registry.

---

## 1. Legend

- **`public`** — Unauthenticated endpoint (health checks, login/register/invite, SSO initiation/callbacks, collector ingestion authenticated by `team.apiKey`).
- **`authenticated`** — Requires valid user session, personal access key, or org API key (`isUserAuthenticated`), regardless of feature grants (e.g. `GET /me`, `POST /logout`, team switching).
- **`feature(<key>, <level>)`** — Requires `effectivePrivileges.features[key]` at `'read'` (`'read' | 'all'`) or `'all'`.
- **`subFeature(<name>)`** — Requires `effectivePrivileges.subFeatures[name] === true`.
- **`manageTeam`** — Requires `effectivePrivileges.teamAdmin.manageTeam === true` in the active team.
- **`manageSecurity`** — Requires `effectivePrivileges.teamAdmin.manageSecurity === true` (global `superuser`).
- **`data(<priv>, source)`** — Enforced against the target `Source`(s) in the active team (`read`, `createDoc`, `write`, `delete`, `manage`), plus RLS/FLS in Phases A3–A5.

---

## 2. Existing HTTP routes (`packages/api`)

### 2.1 Public, health, auth & collector ingestion (`root.ts`, `opamp`)

| Method | Path | Auth today | Required privilege (A2+) | Notes |
|---|---|---|---|---|
| `GET` | `/health` | Public | `public` | Liveness/readiness probe |
| `GET` | `/api/installation` | Public | `public` | Returns `isTeamExisting` + enabled SSO provider list (A9) |
| `POST` | `/api/login/password` | Passport local | `public` | Checks `user.isDisabled === false`; respects team `allowedAuthMethods` except `superuser` (`D7`) |
| `GET` | `/api/logout` | Session | `public` | Destroys session (+ optional IdP SLO redirect in A9/A10) |
| `POST` | `/api/register/password` | Public | `public` | First user creates `Admin` team (`superuser`); subsequent users require invite token |
| `POST` | `/opamp/v1/opamp` | Collector `team.apiKey` | `public` (collector `apiKey` auth) | Scoped strictly to team owning `team.apiKey` |

### 2.2 User profile, active team & personal access keys (`me.ts` + A1)

| Method | Path | Required privilege (A2+) | Notes |
|---|---|---|---|
| `GET` | `/api/me` | `authenticated` | Returns user, active team, memberships, and `effectivePrivileges` |
| `POST` | `/api/me/active-team` *(A1)* | `authenticated` | Requires membership in target team or `isSuperuser` |
| `PATCH` | `/api/me/default-team` *(A1)* | `authenticated` | Requires membership in target team |
| `DELETE` | `/api/me/access-key` | `feature('apiKeys', 'read')` | Rotates caller's own personal access key (`viewer`+ all have `apiKeys: read`) |
| `PATCH` | `/api/me/password` *(A2)* | `authenticated` | Local password update (verifies current password) |

### 2.3 Team management, org API keys, webhooks & invites (`team.ts` + A1/A2)

| Method | Path | Required privilege (A2+) | Notes |
|---|---|---|---|
| `GET` | `/api/team` | `authenticated` | Returns active team summary (`apiKey` masked unless `manageTeam`) |
| `GET` | `/api/teams` *(A1)* | `authenticated` | Member teams for regular user; all teams for `manageSecurity` |
| `POST` | `/api/teams` *(A1)* | `manageSecurity` | Create new team (`superuser`) |
| `PATCH` | `/api/teams/:id` *(A1/A2)* | `manageSecurity` (or `manageTeam` for own team name/settings) | Role assignment on team requires `manageSecurity`; protects `Admin` team |
| `DELETE` | `/api/teams/:id` *(A1)* | `manageSecurity` | Rejects deleting `Admin` team (`409`) |
| `PATCH` | `/api/team/name` | `manageTeam` | Updates active team's name |
| `PATCH` | `/api/team/api-key` | `manageTeam` | Rotates active team's ingestion `apiKey` |
| `PATCH` | `/api/team/query-settings` | `feature('sources', 'all')` | Query timeout / metadata settings |
| `GET` | `/api/team/members` | `manageTeam` or `manageSecurity` | Lists members + roles in active team |
| `DELETE` | `/api/team/member/:userId` | `manageSecurity` | Removes membership (`D6`); enforces last-superuser guard |
| `POST` | `/api/team/invitation` | `manageSecurity` | Creates invite for team with initial `roleIds` |
| `GET` | `/api/team/invitations` | `manageTeam` or `manageSecurity` | Lists pending invitations in active team |
| `DELETE` | `/api/team/invitation/:id` | `manageSecurity` | Revokes pending invitation |
| `GET` | `/api/team/org-keys` | `feature('apiKeys', 'all')` | Lists virtual org API keys in active team |
| `POST` | `/api/team/org-keys` | `feature('apiKeys', 'all')` | Caps key `roleIds` by creator's effective privileges |
| `DELETE` | `/api/team/org-keys/:keyId` | `feature('apiKeys', 'all')` | Deletes org API key in active team |
| `GET` | `/api/team/tags` | `authenticated` | Lists tags used across dashboards/saved searches in active team |
| `GET` | `/api/webhooks` | `feature('webhooks', 'read')` | Lists webhooks in active team |
| `POST` | `/api/webhooks` | `feature('webhooks', 'all')` | Creates webhook |
| `PUT` | `/api/webhooks/:id` | `feature('webhooks', 'all')` | Updates webhook |
| `DELETE` | `/api/webhooks/:id` | `feature('webhooks', 'all')` | Deletes webhook |
| `POST` | `/api/webhooks/:id/test` | `feature('webhooks', 'all')` | Sends test webhook |

### 2.4 Connections, sources & telemetry queries (`connections.ts`, `sources.ts`, `datasources.ts` + A3)

| Method | Path | Required privilege (A2/A3+) | Notes |
|---|---|---|---|
| `GET` | `/api/connections` | `feature('sources', 'read')` | Strips credentials completely |
| `POST` | `/api/connections/test` | `feature('sources', 'all')` | Tests Couchbase cluster connectivity |
| `POST` | `/api/connections` | `feature('sources', 'all')` | Creates connection in active team |
| `PUT` | `/api/connections/:id` | `feature('sources', 'all')` | Updates connection in active team |
| `DELETE` | `/api/connections/:id` | `feature('sources', 'all')` | Deletes connection in active team |
| `GET` | `/api/connections/:id/keyspaces` *(A3)* | `feature('sources', 'all')` | Lists buckets/scopes/collections for source setup |
| `GET` | `/api/connections/:id/cluster/:section` *(A3)* | `feature('clusterMonitor', 'read')` | Fixed server-side `system:*` cluster monitor queries |
| `GET` | `/api/sources` | `feature('sources', 'read')` | Filtered to sources where caller has any `data` grant (or `sources: all`) |
| `POST` | `/api/sources` | `feature('sources', 'all')` + `data('manage', alias)` | Creates source + optional `alias` |
| `PUT` | `/api/sources/:id` | `feature('sources', 'all')` + `data('manage', source)` | Updates source |
| `DELETE` | `/api/sources/:id` | `feature('sources', 'all')` + `data('manage', source)` | Deletes source |
| `GET` | `/api/sources/:id/fields` *(A3/A4)* | `data('read', source)` | `INFER` + `OBJECT_NAMES` filtered by caller's FLS policy |
| `GET` | `/api/sources/:id/field-values` *(A3/A4)* | `data('read', source)` | Value autocomplete filtered by caller's RLS & FLS policy |
| `GET` | `/api/datasources` | `feature('sources', 'read')` | Lists connection metadata |
| `POST` | `/api/datasources/:id/query-config` *(A3/A4)* | Feature (`search`/`charts`/`dashboards`/`traces`/`sessions`/`presetViews` `read`) + `data('read', sources)` | Server-rendered SQL++ with RLS `WHERE` and FLS `SELECT` enforced |
| `POST` | `/api/datasources/:id/query` *(gated A3)* | `feature('rawQuery', 'read')` + `EXPLAIN` `data('read', sources)` (unrestricted RLS/FLS) | Read-only SQL++ (`SELECT`/`WITH`/`INFER`), no `CURL()`, `system:*` gated by `systemKeyspaces` |

### 2.5 Dashboards, saved searches, pinned filters, alerts, AI & IaC

| Method | Path | Required privilege (A2+) | Notes |
|---|---|---|---|
| `GET` | `/api/dashboards` | `feature('dashboards', 'read')` | Lists dashboards in active team |
| `POST` | `/api/dashboards` | `feature('dashboards', 'all')` | Creates dashboard |
| `PUT` | `/api/dashboards/:id` | `feature('dashboards', 'all')` | Updates dashboard |
| `DELETE` | `/api/dashboards/:id` | `feature('dashboards', 'all')` | Deletes dashboard |
| `GET` | `/api/saved-search` | `feature('search', 'read')` | Lists saved searches in active team |
| `POST` | `/api/saved-search` | `feature('search', 'all')` | Creates saved search |
| `PATCH` | `/api/saved-search/:id` | `feature('search', 'all')` | Updates saved search |
| `DELETE` | `/api/saved-search/:id` | `feature('search', 'all')` | Deletes saved search |
| `GET` | `/api/pinned-filters` | `feature('search', 'read')` | Lists pinned filters in active team |
| `PUT` | `/api/pinned-filters` | `feature('search', 'all')` | Updates pinned filters |
| `GET` | `/api/alerts` | `feature('alerts', 'read')` | Lists alerts in active team |
| `GET` | `/api/alerts/:id` | `feature('alerts', 'read')` | Gets single alert |
| `POST` | `/api/alerts` | `feature('alerts', 'all')` + `data('read', targetSource)` | Verifies creator can read underlying source |
| `PUT` | `/api/alerts/:id` | `feature('alerts', 'all')` + `data('read', targetSource)` | Updates alert |
| `DELETE` | `/api/alerts/:id` | `feature('alerts', 'all')` | Deletes alert |
| `POST` | `/api/alerts/:id/silence` | `feature('alerts', 'all')` | Silences/unsilences alert |
| `POST` | `/api/ai/assistant` | `feature('ai', 'read')` + `data('read', source)` | Field context filtered by caller FLS |
| `GET` | `/api/iac/export` | `feature('iac', 'read')` | Exports team config (redacts connection/webhook secrets unless `sources: all` & `webhooks: all`) |
| `POST` | `/api/iac/import` | `feature('iac', 'all')` + `feature('dashboards', 'all')` + `feature('alerts', 'all')` | Dry-run or apply IaC bundle in active team |

### 2.6 External API v2 (`/api/v2/*`)

Authenticated via Bearer personal access key or org API key (`validateAPIKey`); enforces the **exact same** feature and data privileges as `/api/*`:

| Method | Path | Required privilege (A2+) |
|---|---|---|
| `GET` | `/api/v2/sources` | `feature('sources', 'read')` |
| `GET` | `/api/v2/dashboards`, `/api/v2/dashboards/:id` | `feature('dashboards', 'read')` |
| `POST`, `PUT`, `DELETE` | `/api/v2/dashboards`, `/api/v2/dashboards/:id` | `feature('dashboards', 'all')` |
| `GET` | `/api/v2/charts/series` *(query endpoint)* | `feature('charts', 'read')` + `data('read', sources)` (RLS/FLS enforced) |
| `GET` | `/api/v2/alerts`, `/api/v2/alerts/:id` | `feature('alerts', 'read')` |
| `POST`, `PUT`, `DELETE` | `/api/v2/alerts`, `/api/v2/alerts/:id` | `feature('alerts', 'all')` + `data('read', source)` |
| `GET` | `/api/v2/saved-searches`, `/api/v2/saved-searches/:id` | `feature('search', 'read')` |
| `POST`, `PUT`, `DELETE` | `/api/v2/saved-searches`, `/api/v2/saved-searches/:id` | `feature('search', 'all')` |
| `GET` | `/api/v2/webhooks`, `/api/v2/webhooks/:id` | `feature('webhooks', 'read')` |
| `POST`, `PUT`, `DELETE` | `/api/v2/webhooks`, `/api/v2/webhooks/:id` | `feature('webhooks', 'all')` |

---

## 3. MCP server tools & prompts (`/mcp`)

Every request to `/mcp` first requires **`feature('mcp', 'read')`**, and each tool enforces the underlying feature and data privilege of the resources it touches:

| Tool / Prompt group | Registered names | Additional privilege required |
|---|---|---|
| Discovery tools | `couchbase_traces_list_sources`, `couchbase_traces_describe_source_fields` | `feature('sources', 'read')` + `data('read', source)` (FLS applied) |
| Structured query tools | `couchbase_traces_query_logs`, `couchbase_traces_query_traces`, `couchbase_traces_get_trace`, `couchbase_traces_query_metrics`, `couchbase_traces_search_events` | `feature('search' \| 'traces' \| 'charts', 'read')` + `data('read', source)` (RLS & FLS applied) |
| Service health tools | `couchbase_traces_service_health`, `couchbase_traces_service_map`, `couchbase_traces_error_groups` | `feature('traces', 'read')` + `data('read', source)` (RLS & FLS applied) |
| Raw SQL++ tool | `couchbase_traces_run_sql` | `feature('rawQuery', 'read')` + `EXPLAIN` `data('read', sources)` (unrestricted RLS/FLS) |
| Dashboard read tools | `list_dashboards`, `get_dashboard` | `feature('dashboards', 'read')` |
| Dashboard write tools | `save_dashboard`, `delete_dashboard` | `feature('dashboards', 'all')` + `data('read', tileSources)` |
| Alert read tools | `list_alerts`, `get_alert` | `feature('alerts', 'read')` |
| Alert write tools | `create_alert`, `update_alert`, `delete_alert`, `silence_alert` | `feature('alerts', 'all')` + `data('read', source)` |
| Saved search tools | `list_saved_searches`, `get_saved_search` / `save_saved_search`, `delete_saved_search` | `feature('search', 'read')` / `feature('search', 'all')` |
| Prompts | `investigate_service`, `root_cause_analysis`, `build_dashboard` | `feature('mcp', 'read')` |

---

## 4. New HTTP routes added across Phases A2–A10

### 4.1 Security administration (`packages/api/src/routers/api/security.ts` — Phase A2 & A4)

| Method | Path | Required privilege |
|---|---|---|
| `GET`, `POST` | `/api/security/users` | `manageSecurity` |
| `PATCH`, `DELETE` | `/api/security/users/:id` | `manageSecurity` (last-superuser guard) |
| `GET`, `PUT`, `DELETE` | `/api/security/memberships` | `manageSecurity` (last-superuser guard) |
| `GET` | `/api/security/roles` | `manageSecurity` (or `manageTeam` read-only for org-key role picker) |
| `POST`, `PUT`, `DELETE` | `/api/security/roles`, `/api/security/roles/:id` | `manageSecurity` (built-in roles immutable) |
| `POST` | `/api/security/roles/preview-access` *(A4)* | `manageSecurity` (previews RLS/FLS sample output on a source) |
| `GET` | `/api/security/audit-logs` | `manageSecurity` |

### 4.2 Wire-compatible Document & Bulk Data API (`/api/data/*` — Phase A5)

| Method | Path | Required privilege |
|---|---|---|
| `POST` | `/api/data/:target/_doc` | `data('createDoc' \| 'write', target)` (+ `data('manage', target)` if auto-creating source; blocked if caller has FLS mask or non-matching RLS) |
| `PUT`, `POST` | `/api/data/:target/_doc/:id` | `data('write', target)` (or `createDoc` when `op_type=create`) |
| `PUT`, `POST` | `/api/data/:target/_create/:id` | `data('createDoc' \| 'write', target)` |
| `GET`, `HEAD` | `/api/data/:target/_doc/:id`, `/api/data/:target/_source/:id` | `data('read', target)` (RLS & FLS enforced) |
| `POST` | `/api/data/:target/_update/:id` | `data('write', target)` (blocked if caller has FLS mask; existing + updated doc must satisfy RLS) |
| `DELETE` | `/api/data/:target/_doc/:id` | `data('delete', target)` (existing doc must satisfy RLS; blocked if FLS mask) |
| `POST` | `/api/data/_mget`, `/api/data/:target/_mget` | `data('read', eachItemTarget)` (per-item RLS & FLS enforced) |
| `POST` | `/api/data/_bulk`, `/api/data/:target/_bulk` | Per-item `data('createDoc' \| 'write' \| 'delete', itemTarget)` |
| `POST` | `/api/data/:target/_search`, `/api/data/:target/_count` | `data('read', target)` (RLS & FLS enforced) |
| `POST` | `/api/data/:target/_delete_by_query` | `data('delete', target)` (scoped by caller RLS; blocked if FLS mask) |
| `POST` | `/api/data/:target/_update_by_query` | `data('write', target)` (scoped by caller RLS; blocked if FLS mask) |
| `GET` | `/api/data/_tasks/:taskId` | `authenticated` (creator or `manageTeam` in task's team) |
| `POST` | `/api/data/_tasks/:taskId/_cancel` | `authenticated` (creator or `manageTeam` in task's team) |

### 4.3 File upload (`/api/uploads/*` — Phase A6)

| Method | Path | Required privilege |
|---|---|---|
| `POST` | `/api/uploads/analyze` | `feature('fileUpload', 'all')` |
| `POST` | `/api/uploads/import` | `feature('fileUpload', 'all')` + `data('createDoc' \| 'write', targetSource)` |
| `GET` | `/api/uploads/jobs`, `/api/uploads/jobs/:id` | `feature('fileUpload', 'all')` (scoped to active team) |

### 4.4 Data & PDF/PNG export (`/api/reports/*` — Phase A7 & A8)

| Method | Path | Required privilege |
|---|---|---|
| `POST` | `/api/reports` (`search_csv`, `search_ndjson`) | `feature('search', 'read')` + `subFeature('searchExportData')` + `data('read', source)` |
| `POST` | `/api/reports` (`dashboard_csv_zip`) | `feature('dashboards', 'read')` + `subFeature('dashboardsExportData')` + `data('read', tileSources)` |
| `POST` | `/api/reports` (`dashboard_pdf`, `dashboard_png`) *(A8)* | `feature('dashboards', 'read')` + `subFeature('dashboardsExportPdf')` + `data('read', tileSources)` |
| `GET` | `/api/reports`, `/api/reports/:id` | `authenticated` (own jobs in active team, or `manageTeam` for all team jobs) |
| `GET` | `/api/reports/:id/download` | `authenticated` (job creator in active team, or `manageSecurity`) |
| `DELETE` | `/api/reports/:id` | `authenticated` (job creator or `manageTeam`) |

### 4.5 SSO — OIDC & SAML 2.0 (`/api/sso/*` & `/api/security/sso/*` — Phase A9 & A10)

| Method | Path | Required privilege |
|---|---|---|
| `GET` | `/api/sso/providers` | `public` (returns only `{ id, slug, name, kind, emailDomains }` — zero secrets) |
| `GET` | `/api/sso/oidc/:slug/login` | `public` |
| `GET` | `/api/sso/oidc/:slug/callback` | `public` (validates `state`, PKCE `code_verifier`, `nonce`, `id_token`) |
| `GET` | `/api/sso/saml/:slug/metadata` | `public` (SP XML metadata) |
| `GET` | `/api/sso/saml/:slug/login` | `public` |
| `POST` | `/api/sso/saml/:slug/acs` | `public` (validates XML signature, `Audience`, `Recipient`, `NotOnOrAfter`, `InResponseTo`, replay cache) |
| `GET`, `POST` | `/api/sso/saml/:slug/slo` | `public` |
| `GET`, `POST`, `PUT`, `DELETE` | `/api/security/sso/providers`, `/api/security/sso/providers/:id` | `manageSecurity` |
| `POST` | `/api/security/sso/providers/:id/test` | `manageSecurity` |
