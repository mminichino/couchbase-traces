---
title: 'Role-based access control'
description:
  'Built-in and custom roles, the role-privilege matrix, row-level and
  field-level security, and the audit log.'
sidebar_position: 3
---

# Role-based access control

Couchbase Traces enforces role-based access control (RBAC) across every API
surface (web API, External API v2, MCP server, and OpAMP) and reflects effective
privileges in the web UI.

To add people to teams and assign roles, see
[Teams and users](./teams-and-users.md). For keys, see
[API keys](./api-keys.md).

## Built-in roles

Four immutable built-in roles are available in every installation:

| Role        | Summary                                                                                                                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `superuser` | Global administrator across all teams, users, memberships, roles, SSO providers, and audit logs. Full access to all features, data sources, and system keyspaces, plus the **Security** administration area (`manageSecurity`). Assigned to the `Admin` team. |
| `admin`     | Team administrator (`manageTeam`): full access within a team, including sources, connections, organization API keys, and team settings.                                                                                                                       |
| `editor`    | Create and edit saved searches, dashboards, alerts, and webhooks; read sources and run queries. Export sub-features are enabled.                                                                                                                              |
| `viewer`    | Read-only access to search, charts, dashboards, traces, sessions, alerts, and sources. Export sub-features are disabled.                                                                                                                                      |

### Role-privilege matrix

Each feature privilege has one of three levels: `none`, `read`, or `all`.
Roughly, `read` lets a user view and use the feature and `all` adds creating,
changing, and deleting.

| Feature          | `viewer` | `editor` | `admin` | `superuser` |
| ---------------- | -------- | -------- | ------- | ----------- |
| `search`         | read     | all      | all     | all         |
| `charts`         | read     | all      | all     | all         |
| `dashboards`     | read     | all      | all     | all         |
| `traces`         | read     | all      | all     | all         |
| `sessions`       | read     | all      | all     | all         |
| `presetViews`    | read     | all      | all     | all         |
| `alerts`         | read     | all      | all     | all         |
| `webhooks`       | read     | all      | all     | all         |
| `sources`        | read     | read     | all     | all         |
| `apiKeys`        | read     | read     | all     | all         |
| `ai`             | read     | all      | all     | all         |
| `mcp`            | read     | all      | all     | all         |
| `clusterMonitor` | read     | all      | all     | all         |
| `iac`            | none     | read     | all     | all         |
| `fileUpload`     | none     | none     | all     | all         |
| `rawQuery`       | none     | read     | all     | all         |

| Sub-feature, flag, or grant          | `viewer` | `editor` | `admin`  | `superuser` |
| ------------------------------------ | -------- | -------- | -------- | ----------- |
| `searchExportData`                   | no       | yes      | yes      | yes         |
| `dashboardsExportData`               | no       | yes      | yes      | yes         |
| `dashboardsExportPdf`                | no       | yes      | yes      | yes         |
| `manageTeam`                         | no       | no       | yes      | yes         |
| `manageSecurity`                     | no       | no       | no       | yes         |
| Data privileges on all sources (`*`) | `read`   | `read`   | all five | all five    |
| `systemKeyspaces`                    | no       | no       | yes      | yes         |
| Bypasses team privilege checks       | no       | no       | no       | yes         |

The five data privileges are `read`, `createDoc`, `write`, `delete`, and
`manage`.

## Custom roles

Superusers can create, clone, edit, and delete custom roles in **Team
settings**, then **Security**, then **Roles** (or via `/api/security/roles`).
Each custom role defines:

- **Feature privileges**: `none`, `read`, or `all` for `search`, `charts`,
  `dashboards`, `traces`, `sessions`, `presetViews`, `alerts`, `webhooks`,
  `sources`, `apiKeys`, `ai`, `mcp`, `clusterMonitor`, `iac`, `fileUpload`, and
  `rawQuery`.
- **Sub-features**: granular export toggles (`searchExportData`,
  `dashboardsExportData`, `dashboardsExportPdf`).
- **Team and security flags**: `manageTeam` (team name, ingestion API key,
  collector auth, query settings) and `manageSecurity` (users, teams, roles,
  memberships).
- **Data grants**: source name/glob patterns mapped to data privileges (`read`,
  `createDoc`, `write`, `delete`, `manage`), optional row-level filters,
  optional field-level grants, and optional `systemKeyspaces` access.

## Effective privilege resolution

Within an active team, a user's effective privileges are computed as the union
of:

1. The active team's default `roleIds`.
2. The user's membership `roleIds` in that team.
3. If the user holds `superuser` in **any** team (for example, membership in the
   `Admin` team), `superuser` applies across all teams.

In local mode (`IS_LOCAL_MODE`), requests resolve to `superuser`.

### Admin-team members are superusers

The `Admin` team (created by the first registration, flagged `isAdminTeam`)
carries the `superuser` role, and the resolver treats any user as a superuser
when they belong to an active team that is flagged `isAdminTeam` or carries
`superuser`, hold `superuser` on a membership, or have the account-level
`isSuperuser` flag. A superuser gets the full privilege set on **every** team
and source: team privilege checks (feature privileges, data grants, row and
field policies) do not apply, and they can see and administer all teams, users
and roles. Inviting someone to the `Admin` team therefore grants them superuser;
the invite forms and the **Users** tab under **Security** say so. Grant
team-level access through a regular team and role instead whenever possible.

## Privilege escalation guards

- Built-in roles (`superuser`, `admin`, `editor`, `viewer`) cannot be modified
  or deleted.
- The `Admin` team cannot be deleted and always retains `superuser`.
- The last active superuser cannot be disabled, deleted, or removed from the
  `Admin` team (`409 Conflict`), and users cannot disable or delete their own
  account (`400 Bad Request`).
- Delegated administrators can only assign or create roles whose privileges are
  a subset of their own effective privileges.

## Privilege cache and multiple replicas

Resolved privileges are cached per replica for 5 seconds by default
(`CBT_RBAC_CACHE_TTL_MS`). Any write to roles, memberships, users, or teams
bumps the shared `rbac_epoch` counter in the `system` collection; each replica
compares it every `CBT_RBAC_EPOCH_POLL_MS` (default 1 s) and drops its cache
when it changed. So a revoked privilege applies on every replica within the poll
interval plus one read. When the counter is unreachable, the cache TTL is the
upper bound.

## Organization API keys

Organization API keys (created with `POST /api/team/api-keys`) carry explicit
`roleIds` constrained to a subset of the creator's privileges at creation time.
At request time, an organization API key's effective privileges are the
**intersection** of its assigned roles and the creator's current effective
privileges in that team, preventing stale privilege retention if the creator's
access is later reduced or revoked. See [API keys](./api-keys.md).

## Alerts run-as

Each alert records `runAsUserId` when created or edited. Background alert checks
(`checkAlerts`) resolve that user's current effective privileges in the alert's
team before executing queries. If the `runAs` user is disabled, removed from the
team, or loses `alerts:read` / `search:read`, the alert transitions to an error
state (`INVALID_ALERT`) rather than silently running with elevated privileges.

## Security administration and audit log

Users with `manageSecurity` see the **Security** tab in **Team settings**:

- **Users**: list users, create local users with initial team and role
  assignments, reset passwords, disable or re-enable accounts, and delete users.
- **Teams**: create, rename, and delete teams; configure team-level default
  roles; manage team members, invitations, and per-member roles.
- **Roles**: inspect built-in roles and create, clone, edit, or delete custom
  roles.
- **Single sign-on** (`manageSecurity`): configure OIDC and SAML providers. See
  [Single sign-on](./sso/overview.md).
- **Audit log** (superusers): filterable trail of authentication events, user
  lifecycle changes, team and membership updates, role changes, and API key
  operations.

Audit events are emitted both as structured application logs
(`"cbt.audit": true`) and as documents in the `audit_logs` collection of the
metadata bucket with automatic TTL expiration controlled by
`CBT_AUDIT_RETENTION_DAYS` (default `90`). Sensitive fields (passwords, tokens,
API keys, secrets, hashes) are automatically redacted before persistence.

## Query authorization

Data `read` privileges are enforced on every query path across the web API, CLI,
External API v2, MCP tools, AI assistant, and background alerts:

- **Server-rendered queries (`POST /api/couchbase/query-config`)**: Charts,
  searches, histograms, trace waterfalls, and metric queries send structured
  `ChartConfigWithOptDateRange` payloads instead of raw SQL++. The server
  resolves every referenced source (`from`, `join`, `with`), verifies `read`
  access on each source alias in the active team, renders SQL++ server-side, and
  streams the response.
- **Typed metadata and multi-source endpoints**: Field discovery (`INFER`), map
  key enumeration, value lists (`POST /api/couchbase/metadata`), service maps
  (`POST /api/couchbase/service-map`), and session lists
  (`POST /api/couchbase/sessions-list`) authorize every target `sourceId` before
  rendering and executing server-side SQL++.
- **Raw SQL++ and SQL filter fragments (`POST /api/couchbase`)**: Raw SQL++
  execution requires the `rawQuery` feature privilege. SQL `WHERE`/`SELECT`/
  `GROUP BY`/`HAVING`/`ORDER BY` fragments that pass the structural check (one
  expression, balanced parentheses, no statement keywords, subqueries, set
  operations, comments, keyspaces or `system:`) need no `rawQuery`; a fragment
  that fails the check is refused and audited unless the caller holds
  `rawQuery`. Before executing, the server runs `EXPLAIN` (with an LRU plan
  cache keyed by statement hash) to extract every referenced keyspace—including
  subqueries, CTEs, `JOIN`, `NEST`, `UNION`, `INFER`, and `ADVISE`—and verifies
  that each keyspace maps to a team source the caller may `read`. Unmapped
  keyspaces are refused and recorded in the audit log (`authz.denied`).
  `system:` keyspaces require either `systemKeyspaces: true` or `clusterMonitor`
  for the allowlisted cluster-monitoring catalog views.

## Row-level and field-level security

Each source grant in a custom role can optionally restrict visible rows and
fields on matching sources:

- **Row filters (`rowFilter`)**: Predicates authored in either **Lucene** or
  **SQL++** and injected into every `WHERE` clause rendered against the source
  (search, histograms, charts, row detail, trace waterfalls, session lists,
  service maps, field/value discovery, External API v2, MCP tools, and alerts).
  - Supported identity templates: `{{user.email}}`, `{{user.name}}`,
    `{{user.teams}}`, `{{team.id}}`, and `{{user.attributes.<key>}}`.
  - `{{user.teams}}` expands to the immutable ids of the teams the user belongs
    to, never team names, so renaming a team cannot change what a row filter
    matches. `{{team.id}}` expands to the id of the active team.
  - Row filters saved before v1.2.1 that compared a team field (`team`,
    `teamName`, ``ResourceAttributes.`team` ``) with a team name literal are
    rewritten to team ids by the v7 migration. Literals compared with other
    fields are never touched. Filters that cannot be rewritten unambiguously (a
    name shared by several teams, or any use of `{{user.teams}}`, which also
    used to match names) are left unchanged and recorded in the audit log
    (`rbac.role.row_filter.needs_review`); the role editor warns on every
    `{{user.teams}}` filter. An administrator must confirm those fields hold
    team ids.
  - Template values are always bound as named SQL++ parameters and never string
    interpolated. Referencing a missing user attribute fails closed (`1 = 0`).
- **Field grants (`fieldGrant`)**: `allow` patterns (supporting trailing `*`
  wildcards such as `LogAttributes.http.*`) and optional `except` exclusions.
  - Structural columns required by the source definition (`Timestamp`, and
    configured trace/span/severity/session correlation fields) remain visible so
    timelines and waterfalls function normally; these exceptions are displayed
    in the role editor preview.
  - Bare `*` projections rewrite to explicit allowed columns, and partially
    visible dynamic maps (`LogAttributes`, `SpanAttributes`,
    `ResourceAttributes`) rewrite to Couchbase 8.0 native object comprehensions
    (`OBJECT p.name: p.val FOR p IN OBJECT_PAIRS(...) WHEN ... END`).
  - **Inference and oracle protection**: Referencing a denied field in `SELECT`,
    Lucene/SQL `WHERE`, `GROUP BY`, `ORDER BY`, or `HAVING` returns
    `403 Forbidden` (`PERMISSION_DENIED`). Unqualified free-text Lucene terms
    expand only across allowed text columns.
- **Multi-role union**: When multiple grants match a source, unrestricted rows
  win if any matching grant omits `rowFilter`; otherwise grant predicates are
  combined with `OR`. Unrestricted fields win if any matching grant omits
  `fieldGrant`; otherwise visible fields are the union of each grant's
  `allow − except` policy.
- **Restricted-source guardrails**: Principals with active row or field
  restrictions on a source cannot run `rawQuery` or any SQL filter fragment
  against that source, and write privileges on restricted grants are limited to
  `read` and `createDoc`.
- **Role preview (`POST /api/security/roles/preview`)**: In **Team settings**,
  then **Security**, then **Roles**, administrators can dry-run (`EXPLAIN`) or
  sample-execute draft grants against any readable source with simulated
  principal attributes, inspecting the rendered SQL++, visible columns, and
  sanitized sample rows bounded by the caller's own privileges.

## Least-privilege Couchbase connection credentials

As defense-in-depth alongside application-level query authorization, configure a
dedicated Couchbase Server 8.x / Capella database user for each connection
rather than sharing cluster administrator credentials:

- Grant only **`query_select[bucket:scope:collection]`** and
  **`data_reader[bucket:scope:collection]`** scoped to the exact collections
  backing that team's sources (plus **`query_manage_index`** or
  **`query_system_catalog`** only if `INFER` or cluster monitoring is needed).
- Avoid cluster-wide roles (`admin`, `ro_admin`, `query_select[*]`,
  `data_reader[*]`) on telemetry connections.
- When editing a connection in **Team settings**, then **Data**, then
  **Connections**, Couchbase Traces checks `system:keyspaces` accessible to the
  connection's credentials and shows a non-blocking warning if the credentials
  can read collections outside the team's configured sources.
