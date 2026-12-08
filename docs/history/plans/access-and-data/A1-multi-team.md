# A1: Multiple teams

Goal: replace the singleton team with isolated, multi-member teams, add the team switcher and the Add team function, and migrate existing deployments.

Depends on: A0. Branch: `mm--a1-multi-team`.

## Current state

- `packages/api/src/metadata/repos/teams.ts` enforces one team (`team_singleton` key, `createFirst`, `getOnly`).
- `users/<id>` holds one `team`; `getNonNullUserWithTeam` (50 call sites) returns it.
- `POST /register/password` in `routers/api/root.ts` creates the team and first user and refuses once a team exists.
- Every content repo already filters by team id, so isolation holds once the active team is resolved correctly.

## Design

- **Membership docs** `memberships/<teamId>::<userId>` replace `users.team`. Keep a `defaultTeam` on the user for bearer-key requests and first login.
- **Active team.** Browser sessions store `activeTeamId`; `getNonNullUserWithTeam(req)` returns it after a membership check (signature unchanged, so the 50 call sites need no edits). Personal access keys select a team with the `X-CBT-Team` header, falling back to `defaultTeam`. Org API keys stay bound to their team.
- **Admin team.** The first registration creates `Admin` with `isAdminTeam: true`; its role assignment (`superuser`) is stored now and enforced in A2. `GET /installation` becomes "is the deployment initialized".
- **Team lifecycle** (API under `/security/teams`, superuser-only from A2; until A2 lands, Admin-team members only):
  - Create: name, optional seeding of default connections and sources (reuse `setupTeamDefaults`).
  - Rename, delete (typed confirmation; cascade delete of all team-scoped documents as a background task; `Admin` undeletable).
  - Add and remove members: existing user, or invite by email (extend `teamInvites` with `teamId`).
- **UI.**
  - Team switcher in the left nav and user menu, with the active team name always visible. Switching calls `POST /me/active-team` and resets the TanStack Query cache.
  - Team settings page (`packages/app/src/TeamPage.tsx`) gains a **Teams** tab for Admin-team members: list, Add team, rename, delete, members per team.
  - `JoinTeamPage.tsx` joins the invited team and switches to it.
- **Scheduled tasks.** `tasks/checkAlerts` and `tasks/provisionDashboards` already iterate all teams or all alerts; verify each resolves the alert's own team for connections and webhooks.
- **Ingestion.** The OTLP ingest token stays deployment-wide. Each team keeps its own collector API key (`teams.getByApiKey`) for OpAMP.
- **Local app mode** keeps the synthetic local user and team.

## Migration

`schemaVersion` bump with an idempotent migration: the existing team gets `isAdminTeam: true` and is renamed `Admin` only if it still has the default `<email>'s Team` name; each user with a `team` gets a membership; `team_singleton` is deleted; `defaultTeam` set. Rerunning is a no-op.

## Work items

1. Repos: `memberships` repo; `teams` repo drops singleton methods, adds `create`, `rename`, `remove` (cascade), `listForUser`.
2. User schema: `team` → `defaultTeam`; `IUser` exposes `activeTeam` and `teams[]` summary; update `findUserByAccessKey`, passport serialization.
3. Middleware: active-team resolution in `middleware/auth.ts` for sessions, personal keys and org keys; 403 when not a member.
4. Registration and invites per team; join flow.
5. Team APIs and Teams tab; team switcher; query cache reset.
6. Cascade delete task with progress and resumability.
7. Migration plus fixture snapshot of a v1.1.x `cbt_meta`.
8. Update MCP and external API v2 to honor `X-CBT-Team`.

## Tests

- Unit: active-team resolution matrix (session, personal key with and without header, org key, non-member, local mode).
- Integration, isolation: two teams with identical object names; for every content route and every external API v2 and MCP tool, team B cannot read, list, update or delete team A's objects by id (generated from the route list in `route-privileges.md`).
- Integration: cascade delete removes every team-scoped document type; Admin delete refused.
- Migration: v1.1.x snapshot migrates; rerun is a no-op; all existing users land in Admin.
- E2E: register first user, create team B, invite a user into B, switch teams, confirm each team sees only its own sources and dashboards.

## Gate

- [ ] Isolation suite green with every route covered (no route without a team test).
- [ ] Migration and rerun green on the snapshot.
- [ ] E2E multi-team flow green.
- [ ] Section 5 gate protocol in README satisfied.
