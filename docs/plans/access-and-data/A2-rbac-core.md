# A2: RBAC core

Goal: a privilege engine shared by API and app, built-in and custom roles, enforcement on every route, security administration UI, and an audit trail.

Depends on: A1. Branch: `mm--a2-rbac-core`.

## Scope

In: feature and team-admin privileges (README 3.1, 3.2), data grant storage and resolution (3.3) without query enforcement, role assignment (3.5), org API key scoping, alert run-as, audit.
Out: enforcing data privileges on queries (A3), row and field security (A4).

## Design

- **Engine** in `packages/common-utils/src/rbac/`: catalog (Zod schemas), built-in role definitions, `resolveEffectivePrivileges(user, team, roles, memberships)` (pure, memoized per request), `can(priv, feature, level)` and `dataPrivilegesFor(sourceAlias)`.
- **Enforcement.** `requirePrivilege(...)` middleware declared per route. A route registry test walks the Express stacks of the main app, external API v2, MCP and OpAMP and fails on any route without a declaration (explicit `public` and `authenticatedOnly` markers are allowed). Object routes still check team ownership (A1).
- **`/me`** returns effective privileges for the active team; app hook `usePrivileges()` hides or disables UI (nav items, buttons, Team settings tabs, tile menus). UI gating is convenience only; the API is authoritative.
- **Security administration** (`manageSecurity`), API under `/security/*` and a **Security** area in Team settings visible only to superusers:
  - Users: list, create local user, reset password, disable, delete, see memberships and identities.
  - Teams (moves from A1's Teams tab): team roles, members and member roles.
  - Roles: list built-ins (read-only), create, edit, clone, delete custom roles; editor for feature levels, sub-features, team-admin privileges and data grants (patterns and privileges now; row filter and field grant fields appear in A4).
- **Admin vs superuser.** Member and invite management moves under `manageSecurity`. `manageTeam` keeps team name, ingestion key, collector auth and other team settings.
- **Org API keys.** `CreateOrgApiKeyModal.tsx` gains a role picker limited to roles whose privileges are a subset of the creator's; at use, privileges = key roles ∩ creator's current privileges. Existing keys migrate to the creator's roles.
- **Alerts run-as.** Alerts record `runAs` (creator or last editor). Evaluation in `tasks/checkAlerts` uses that user's privileges in the alert's team; on loss of access the alert moves to an error state with a clear message instead of silently evaluating.
- **Audit.** Events for login success and failure, logout, role and membership changes, user lifecycle, team lifecycle, API key lifecycle, SSO config changes (A9+), destructive data operations (A5+). Written as structured logs with `cbt.audit=true` and to `audit/<id>` (TTL `CBT_AUDIT_RETENTION_DAYS`, default 90). Superusers see an audit log table in Security.
- **Guards:** built-in roles immutable; `Admin` keeps `superuser`; last superuser cannot be removed, demoted or disabled; a user cannot grant privileges they do not hold.
- **Local app mode** resolves to `superuser`.

## Work items

1. `rbac/` engine, catalog and built-ins with exhaustive unit tests.
2. `roles` repo, team and membership role fields, migration (Admin team gets `superuser`; other memberships `editor`; existing org keys get the creator's roles).
3. Route declarations everywhere, route registry test.
4. `/me` privileges, `usePrivileges()`, UI gating across `packages/app`.
5. Security area: users, teams, roles, audit log.
6. Org API key scoping; alert run-as.
7. Audit writer and retention.

## Tests

- Unit: role resolution matrix (team role only, member role only, both, multiple custom roles, superuser anywhere), sub-feature grants, privilege escalation refusals.
- Integration: for each built-in role, every route returns the expected 2xx or 403 (generated from `route-privileges.md`). Same for an org key scoped to `viewer`.
- Integration: last-superuser and Admin-team guards; custom role CRUD; alert run-as loses access → error state.
- E2E: log in as each built-in role; assert visible nav, Team settings tabs and dashboard actions.

## Gate

- [ ] Route registry test green: zero undeclared routes.
- [ ] Role × route matrix green for all four built-ins and one custom role.
- [ ] Privilege escalation tests green.
- [ ] Audit events emitted for every listed action.
- [ ] README section 5 gate protocol satisfied.
