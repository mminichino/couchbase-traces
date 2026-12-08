# @couchbase-traces/app

## 1.3.0

### Minor Changes

- Read SQL++ column types and hints; the filter sidebar, group-by ordering and
  row panel use `hint: 'category'` and `datetime` instead of type text.
- Add a Load more button to the audit log in the security tab.
- Self-telemetry is first-party code written from `docs/telemetry.md`.

## 1.2.2

### Patch Changes

- Fix the filter pane failing with "Only plain SQL++ expressions are allowed in
  metadata calls": filter conditions now backtick-quote reserved-word field
  names.

## 1.2.1

### Patch Changes

- Rename remaining product and backend-specific UI text, hide "New source"
  without a provisioning credential, and fix upload into a new source.

## 1.2.0

### Minor Changes

- Add multi-team switcher, global Security administration UI (Teams, Users,
  Roles with RLS/FLS live preview, API Keys, Audit Logs, and OIDC/SAML SSO
  providers), and privilege-gated navigation and actions (`usePermissions`).
- Add browser CSV/NDJSON/log File Upload wizard (`/upload`), Search and
  Dashboard CSV/NDJSON/ZIP/PDF/PNG export menus, print-ready `?render=1`
  dashboard layout, SSO login provider buttons, and governed
  `queryConfig`-backed paginated tables and trace waterfalls.

## 1.1.4

### Patch Changes

- Add webhook signing secret and rotation fields in `WebhookForm`, remove the
  obsolete connection UI branch and backend-named identifiers, rename internal
  helpers/prefixes to `cbt`, fold duplicate-code clones, and lower ESLint
  `--max-warnings` cap to `492`.

## 1.1.3

### Patch Changes

- Lower ESLint `--max-warnings` cap to the measured warning count (`495`) and
  enforce tight cap matching via `scripts/ci/lint-cap.mjs`.

## 1.1.2

### Patch Changes

- Propagate `source.from.scopeName` across metadata hooks (including React Query
  cache keys), search filter facet value queries, autocomplete, source forms,
  dashboards, alert preview charts, and Kubernetes/Services views so sources in
  non-default Couchbase scopes no longer query `<bucket>.default`.

## 1.1.1

### Patch Changes

- Local `Badge` and `Separator` replace the third-party UI package; browser RUM
  and session replay are ported into `src/telemetry` (same replay record
  format); the Next.js server uses `@couchbase-traces/otel-node`.

## 1.1.0

### Minor Changes

- Lock-stepped with the product at 1.1.0. End-to-end team settings tests read
  the saved team name instead of the loading placeholder.

## 1.0.2

### Patch Changes

- The dashboard Add menu is disabled until the dashboard loads, so a group added
  right after opening a dashboard is no longer dropped; the development image
  locks its shared Yarn cache mount.

## 1.0.1

### Patch Changes

- The UI and API image builds for amd64 and arm64 in one run again (locked Yarn
  cache mount).

## 1.0.0

### Major Changes

- First Couchbase Traces release, lock-stepped with the product at 1.0.0. See
  the root `CHANGELOG.md` for release notes.
