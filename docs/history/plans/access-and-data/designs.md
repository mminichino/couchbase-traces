# Metadata & security schema designs (`cbt_meta.app`)

Status: approved Phase A0 specification for Phases A1–A11 (`v1.2.0`).

All application metadata lives in the Couchbase `cbt_meta` bucket under scope `app` (`packages/api/src/metadata/`). Every collection is provisioned idempotently by `ensureMetaSchema()` (`packages/api/src/metadata/provision.ts`), validated with Zod schemas in `packages/api/src/metadata/schemas.ts`, and versioned through `METADATA_SCHEMA_VERSION` (`packages/api/src/metadata/schemaVersion.ts`).

---

## 1. File / module structure

```text
packages/common-utils/src/
  rbac/
    privileges.ts            # FeaturePrivilege, DataPrivilege, BuiltInRoleId, Zod schemas
    builtInRoles.ts          # Immutable viewer, editor, admin, superuser definitions
    evaluate.ts              # EffectivePrivileges union/cap resolver, wildcard source matcher
    fieldPolicy.ts           # Compiled allow/except wildcard field matcher (S3)
    rowPolicy.ts             # Template interpolation ({{user.*}}) + AST compiler (S4)

packages/api/src/
  metadata/
    collections.ts           # META_COLLECTIONS + maxTTL registry (extended A1–A9)
    provision.ts             # Deferred GSI index definitions + BUILD INDEX
    schemaVersion.ts         # METADATA_SCHEMA_VERSION (1 -> 6 across A1..A9) + forward migrations
    schemas.ts               # Zod document schemas for existing + 9 new collections
    migrations/
      v2MultiTeam.ts         # A1: singleton team -> Admin team, user.team -> memberships + defaultTeam
      v3RbacRoles.ts         # A2: default Admin team superuser role + org key role defaults
      v4SourceAliases.ts     # A5: backfill unique slug aliases on existing sources
    repositories/
      teams.ts               # A1: remove team_singleton, multi-team CRUD, Admin team guard
      users.ts               # A1/A2/A9: defaultTeam, isSuperuser, isDisabled, nullable password hash
      memberships.ts         # A1: user <-> team memberships + roleIds + last-superuser guard
      roles.ts               # A2: custom role CRUD + unique_keys claim
      auditLogs.ts           # A2: append-only audit log writer + paginated query
      dataTasks.ts           # A5: async _delete_by_query / _update_by_query task tracker
      uploadJobs.ts          # A6: CSV/NDJSON/log background import job state
      reportJobs.ts          # A7/A8: export job queue + chunked artifact store (report_chunks)
      authProviders.ts       # A9/A10: OIDC & SAML provider configs (encrypted secrets)
      identities.ts          # A9/A10: external IdP subject -> userId link
  rbac/
    middleware.ts            # requireFeature, requireTeamAdmin, requireSuperuser, route registry
    authorizeQuery.ts        # A3/A4: ChartConfig & EXPLAIN raw SQL++ source/RLS/FLS enforcement
  auth/sso/
    oidcProvider.ts          # A9: openid-client v6 adapter + state/PKCE/nonce store
    samlProvider.ts          # A10: @node-saml/node-saml v5 adapter + replay cache
    reconcileGroups.ts       # A9: IdP group -> team membership reconciliation

packages/reporter/           # A8: Dedicated Playwright Chromium PDF/PNG worker image
```

---

## 2. Interfaces and function signatures

### 2.1 Shared privilege engine (`packages/common-utils/src/rbac/`)

```typescript
export type FeatureLevel = 'none' | 'read' | 'all';

export type FeatureKey =
  | 'search'
  | 'charts'
  | 'dashboards'
  | 'traces'
  | 'sessions'
  | 'presetViews'
  | 'alerts'
  | 'webhooks'
  | 'sources'
  | 'apiKeys'
  | 'ai'
  | 'mcp'
  | 'clusterMonitor'
  | 'iac'
  | 'fileUpload'
  | 'rawQuery';

export type DataPrivilege = 'read' | 'createDoc' | 'write' | 'delete' | 'manage';

export interface FieldGrant {
  allow: string[];   // e.g. ['*'] or ['Timestamp', 'Body', 'LogAttributes.http.*']
  except?: string[]; // e.g. ['LogAttributes.user.email', 'LogAttributes.auth.*']
}

export interface RowFilterSpec {
  language: 'lucene' | 'sqlpp';
  expression: string; // Supports {{user.email}}, {{user.name}}, {{user.teams}}, {{user.attributes.<k>}}
}

export interface SourceGrant {
  sourcePatterns: string[]; // Matches source.alias or source.id or source.name slug ('*', 'logs-*')
  privileges: DataPrivilege[];
  rowFilter?: RowFilterSpec | null;
  fieldGrant?: FieldGrant | null;
}

export interface RoleDefinition {
  id: string; // 'viewer' | 'editor' | 'admin' | 'superuser' | 24-hex custom role id
  name: string;
  builtIn: boolean;
  features: Record<FeatureKey, FeatureLevel>;
  subFeatures: {
    searchExportData: boolean;
    dashboardsExportData: boolean;
    dashboardsExportPdf: boolean;
  };
  teamAdmin: {
    manageTeam: boolean;
    manageSecurity: boolean;
  };
  sourceGrants: SourceGrant[];
  systemKeyspaces: boolean;
}

export interface PrincipalContext {
  userId: string;
  email: string;
  name: string;
  isSuperuser: boolean;
  activeTeamId: string;
  memberTeamIds: string[];
  attributes: Record<string, string | string[]>;
}

export function resolveEffectivePrivileges(params: {
  principal: PrincipalContext;
  teamRoles: RoleDefinition[];
  membershipRoles: RoleDefinition[];
  orgKeyRoleCap?: RoleDefinition[];
  creatorEffective?: EffectivePrivileges;
}): EffectivePrivileges;

export function hasFeature(
  eff: EffectivePrivileges,
  feature: FeatureKey,
  minLevel: 'read' | 'all',
): boolean;

export function resolveSourceAccess(
  eff: EffectivePrivileges,
  source: { id: string; alias?: string; name: string },
): ResolvedSourceAccess;
```

### 2.2 Key repository & middleware signatures (`packages/api/src/`)

```typescript
// Active team & effective privilege resolution on every authenticated request (A1 + A2)
export async function resolveAuthenticatedContext(
  req: Request,
): Promise<{
  user: UserDoc;
  team: TeamDoc;
  memberships: MembershipDoc[];
  effectivePrivileges: EffectivePrivileges;
}>;

// Express route enforcement helpers (A2)
export function requireFeature(
  feature: FeatureKey,
  level: 'read' | 'all',
  subFeature?: keyof RoleDefinition['subFeatures'],
): RequestHandler;
export function requireManageTeam(): RequestHandler;
export function requireManageSecurity(): RequestHandler;

// Query authorization & SQL++ rendering (A3 + A4)
export async function executeAuthorizedChartConfig(params: {
  teamId: string;
  principal: PrincipalContext;
  effectivePrivileges: EffectivePrivileges;
  connectionId: string;
  config: ChartConfigWithOptDateRange;
}): Promise<QueryResult>;

export async function authorizeRawSqlpp(params: {
  teamId: string;
  effectivePrivileges: EffectivePrivileges;
  connection: ConnectionDoc;
  teamSources: SourceDoc[];
  query: string;
  queryParams: Record<string, unknown>;
}): Promise<{ allowedKeyspaces: string[] }>;
```

---

## 3. Data models (`cbt_meta.app`)

### 3.1 Collection & TTL inventory

| Collection | Phase | Key format | `maxTTL` | `unique_keys` namespaces | GSI indexes |
|---|---|---|---|---|---|
| `teams` *(updated)* | A1, A2 | `<24-hex id>` | `0` | `team_api_key` (`[apiKey]`), `team_name` (`[lower(name)]`) | *(existing `ix_teams_api_key`)* |
| `users` *(updated)* | A1, A2, A9 | `<24-hex id>` | `0` | `user_email`, `user_access_key` | `ix_users_default_team(defaultTeam)` |
| `sources` *(updated)* | A3, A5 | `<24-hex id>` | `0` | `source_alias` (`[team, alias]`) | `ix_sources_team(team)` *(existing)* |
| `team_invites` *(updated)* | A1, A2 | `<24-hex id>` | `0` | `team_invite_token`, `team_invite_email` | `ix_team_invites_team(team)` *(existing)* |
| `memberships` *(new)* | A1 | `<teamId>::<userId>` | `0` | — (composite key is naturally unique!) | `ix_memberships_user(userId, teamId)`, `ix_memberships_team(teamId, userId)` |
| `roles` *(new)* | A2 | `<24-hex id>` | `0` | `role_name` (`[lower(name)]`) | `ix_roles_name(name)` |
| `audit_logs` *(new)* | A2 | `<24-hex id>` | `7776000` (90d) | — | `ix_audit_team_ts(IFMISSINGORNULL(teamId, '_global_'), timestamp DESC)`, `ix_audit_ts(timestamp DESC)` |
| `data_tasks` *(new)* | A5 | `<24-hex id>` | `86400` (24h) | — | `ix_data_tasks_team(team, createdAt DESC)` |
| `upload_jobs` *(new)* | A6 | `<24-hex id>` | `604800` (7d) | — | `ix_upload_jobs_team(team, createdAt DESC)` |
| `report_jobs` *(new)* | A7, A8 | `<24-hex id>` | `604800` (7d) | — | `ix_report_jobs_team(team, createdAt DESC)`, `ix_report_jobs_status(status, createdAt ASC)` |
| `report_chunks` *(new)* | A7, A8 | `chunk::<jobId>::<6-digit-seq>` | `604800` (7d) | — | `ix_report_chunks_job(jobId, seq ASC)` |
| `auth_providers` *(new)* | A9, A10 | `<24-hex id>` | `0` | `auth_provider_slug` (`[slug]`) | `ix_auth_providers_slug(slug, enabled)` |
| `identities` *(new)* | A9, A10 | `ident::<providerId>::<sha256(subject)>` | `0` | — (composite key is naturally unique!) | `ix_identities_user(userId, providerId)` |
| `system` *(ephemeral keys)* | A8–A10 | `render_tok::<sha256>`, `oidc_state::<sha256>`, `saml_jti::<providerId>::<sha256>` | `0` (per-doc KV `expiry`) | — | *(KV-only lookup & atomic `insert`/`remove`)* |

### 3.2 Updated schemas on existing collections

#### `teams/<id>` (A1 + A2)
- **Removed:** `team_singleton` claim in `unique_keys` (deleted by v2 migration).
- **Added fields:**
  - `isSystemAdminTeam: z.boolean().default(false)` — `true` on the initial `Admin` team; guards against deletion or removal of `'superuser'` from `roleIds`.
  - `roleIds: z.array(z.string()).default(['viewer'])` — roles granted to every member of this team (`['superuser']` on the `Admin` team).
  - `allowedAuthMethods: z.array(z.enum(['password', 'oidc', 'saml'])).optional()`.

#### `users/<id>` (A1 + A2 + A9)
- **Changed fields:**
  - `defaultTeam: idSchema.nullable().default(null)` — replaces single-team `team` for human users (`isVirtual: false`); migrated from `user.team` in v2 migration. (`team` is kept populated on `isVirtual: true` org API keys, and mirrored to `defaultTeam` on read for backward compatibility during A1).
  - `hash: z.string().nullable().default(null)` and `salt: z.string().nullable().default(null)` — nullable for SSO-provisioned users who have no local password.
  - `isSuperuser: z.boolean().default(false)` — direct global superuser flag (in addition to membership in any team/role holding `superuser`).
  - `isDisabled: z.boolean().default(false)` — disables login, active sessions, personal access keys, and org API keys created by this user.
  - `attributes: z.record(z.string(), z.union([z.string(), z.array(z.string())])).default({})` — user attributes synced from IdP claims or set by superuser for RLS `{{user.attributes.*}}` templates.
  - Org API key fields (when `isVirtual === true`):
    - `roleIds: z.array(z.string()).default(['admin'])` — roles assigned to the org key at creation (must be a subset of creator's privileges).
    - `createdByUserId: idSchema.optional()` — used to re-intersect org key privileges with creator's current privileges at runtime.

#### `sources/<id>` (A3 + A5)
- **Added fields:**
  - `alias: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/).optional()` — URL-safe source alias for the Data API (`/api/data/:alias/...`) and RBAC `sourcePatterns` (`logs-*`). Claimed per team via `claimUnique(kv, 'source_alias', [team, alias], id)`.

#### `team_invites/<id>` (A1 + A2)
- **Added fields:**
  - `roleIds: z.array(z.string()).default(['editor'])` — initial membership roles assigned when invite is accepted.

### 3.3 New collection schemas

#### 1. `memberships` (`<teamId>::<userId>`) — Phase A1 / A2 / A9

```typescript
export const membershipDocSchema = z.object({
  id: z.string(), // `${teamId}::${userId}` (49 ASCII bytes)
  teamId: idSchema,
  userId: idSchema,
  roleIds: z.array(z.string()).default([]), // Combined with team.roleIds
  source: z.enum(['local', 'sso']).default('local'),
  providerId: idSchema.nullable().default(null), // Set when managed by SSO group sync
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
```

#### 2. `roles` (`<24-hex id>`) — Phase A2 / A4

Built-in roles (`viewer`, `editor`, `admin`, `superuser`) are immutable constants in `packages/common-utils/src/rbac/builtInRoles.ts` (reserved IDs rejected on custom role creation). Custom roles are global definitions stored in `cbt_meta.app.roles`:

```typescript
export const roleDocSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(64).regex(/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,63}$/),
  description: z.string().max(512).default(''),
  features: z.record(featureKeySchema, featureLevelSchema),
  subFeatures: z.object({
    searchExportData: z.boolean().default(false),
    dashboardsExportData: z.boolean().default(false),
    dashboardsExportPdf: z.boolean().default(false),
  }),
  teamAdmin: z.object({
    manageTeam: z.boolean().default(false),
    manageSecurity: z.boolean().default(false),
  }),
  sourceGrants: z.array(sourceGrantSchema).default([]),
  systemKeyspaces: z.boolean().default(false),
  createdBy: idSchema.nullable().default(null),
  updatedBy: idSchema.nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
```

#### 3. `audit_logs` (`<24-hex id>`) — Phase A2

```typescript
export const auditLogDocSchema = z.object({
  id: idSchema,
  timestamp: z.number(), // Epoch ms for fast range GSI scans
  actorId: z.string().nullable(),
  actorEmail: z.string().nullable().default(null),
  actorType: z.enum(['user', 'org_key', 'system', 'anonymous']),
  teamId: idSchema.nullable().default(null),
  action: z.string(), // e.g. 'auth.login', 'rbac.denied', 'role.updated', 'membership.added', 'sso.login', 'data.delete_by_query', 'report.exported'
  targetType: z.string().nullable().default(null),
  targetId: z.string().nullable().default(null),
  outcome: z.enum(['allow', 'deny', 'error']),
  ip: z.string().nullable().default(null),
  userAgent: z.string().max(512).nullable().default(null),
  details: z.record(z.string(), z.unknown()).default({}), // Never contains secrets, tokens, or raw passwords
});
```

#### 4. `data_tasks` (`<24-hex id>`) — Phase A5

Tracks asynchronous `POST /api/data/:target/_delete_by_query?wait_for_completion=false` and `_update_by_query?wait_for_completion=false` executions:

```typescript
export const dataTaskDocSchema = z.object({
  id: idSchema,
  team: idSchema,
  createdBy: idSchema,
  sourceId: idSchema,
  action: z.enum(['delete_by_query', 'update_by_query']),
  status: z.enum(['running', 'completed', 'cancelled', 'failed']),
  cancelRequested: z.boolean().default(false),
  total: z.number().int().nonnegative().default(0),
  updated: z.number().int().nonnegative().default(0),
  deleted: z.number().int().nonnegative().default(0),
  batches: z.number().int().nonnegative().default(0),
  versionConflicts: z.number().int().nonnegative().default(0),
  failures: z.array(z.record(z.string(), z.unknown())).max(100).default([]),
  startedAt: isoDateSchema,
  completedAt: isoDateSchema.nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
```

#### 5. `upload_jobs` (`<24-hex id>`) — Phase A6

```typescript
export const uploadJobDocSchema = z.object({
  id: idSchema,
  team: idSchema,
  createdBy: idSchema,
  sourceId: idSchema,
  fileName: z.string().max(256),
  format: z.enum(['csv', 'ndjson', 'log']),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  totalBytes: z.number().int().nonnegative(),
  bytesProcessed: z.number().int().nonnegative().default(0),
  rowsProcessed: z.number().int().nonnegative().default(0),
  rowsIndexed: z.number().int().nonnegative().default(0),
  rowsFailed: z.number().int().nonnegative().default(0),
  mapping: z.object({
    timestampField: z.string().optional(),
    timestampFormat: z.enum(['iso8601', 'epoch_ms', 'epoch_s', 'epoch_ns', 'auto']).default('auto'),
    delimiter: z.string().max(4).optional(),
    hasHeader: z.boolean().optional(),
    grokOrRegexPattern: z.string().max(1024).optional(),
    multilineStartRegex: z.string().max(512).optional(),
    fieldTypes: z.record(z.string(), z.enum(['string', 'number', 'boolean', 'json'])).default({}),
    staticAttributes: z.record(z.string(), z.string()).default({}),
  }),
  sampleErrors: z.array(z.object({
    line: z.number().int(),
    message: z.string(),
  })).max(50).default([]),
  startedAt: isoDateSchema.nullable().default(null),
  completedAt: isoDateSchema.nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
```

#### 6. `report_jobs` (`<24-hex id>`) & `report_chunks` (`chunk::<jobId>::<seq>`) — Phase A7 & A8

```typescript
export const reportJobDocSchema = z.object({
  id: idSchema,
  team: idSchema,
  createdBy: idSchema,
  kind: z.enum([
    'search_csv',
    'search_ndjson',
    'dashboard_csv_zip',
    'dashboard_pdf',
    'dashboard_png',
  ]),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'expired']),
  params: z.object({
    dashboardId: idSchema.optional(),
    savedSearchId: idSchema.optional(),
    tileId: z.string().optional(),
    chartConfig: z.record(z.string(), z.unknown()).optional(),
    dateRange: z.tuple([z.string(), z.string()]),
    filters: z.array(z.record(z.string(), z.unknown())).default([]),
    layout: z.enum(['print', 'preserve']).default('print'),
    theme: z.enum(['light', 'dark']).default('light'),
    paperFormat: z.enum(['A4', 'Letter']).default('A4'),
    landscape: z.boolean().default(false),
    maxRows: z.number().int().positive().max(1_000_000).default(100_000),
  }),
  fileName: z.string(),
  contentType: z.string(),
  totalBytes: z.number().int().nonnegative().default(0),
  rowCount: z.number().int().nonnegative().default(0),
  truncated: z.boolean().default(false),
  chunkCount: z.number().int().nonnegative().default(0),
  sha256: z.string().nullable().default(null),
  attempts: z.number().int().nonnegative().default(0),
  maxAttempts: z.number().int().positive().default(2),
  workerId: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  startedAt: isoDateSchema.nullable().default(null),
  completedAt: isoDateSchema.nullable().default(null),
  expiresAt: isoDateSchema,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});

export const reportChunkDocSchema = z.object({
  id: z.string(), // `chunk::${jobId}::${String(seq).padStart(6, '0')}`
  jobId: idSchema,
  seq: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative(),
  dataB64: z.string(), // Up to 768 KiB raw bytes (~1.02 MiB base64) per KV doc
  createdAt: isoDateSchema,
});
```

#### 7. `auth_providers` (`<24-hex id>`) & `identities` (`ident::<providerId>::<sha256(subject)>`) — Phase A9 & A10

```typescript
export const groupMappingSchema = z.object({
  idpGroup: z.string().min(1).max(256),
  teamId: idSchema,
  roleIds: z.array(z.string()).min(1),
});

export const authProviderDocSchema = z.object({
  id: idSchema,
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  name: z.string().min(1).max(100),
  kind: z.enum(['oidc', 'saml']),
  enabled: z.boolean().default(true),
  emailDomains: z.array(z.string().toLowerCase()).default([]), // Optional home-realm discovery
  autoLinkExistingUsers: z.boolean().default(false),
  trustUnverifiedEmail: z.boolean().default(false),
  allowUnmappedUsers: z.boolean().default(false),
  defaultTeamId: idSchema.nullable().default(null),
  defaultRoleIds: z.array(z.string()).default(['viewer']),
  groupClaim: z.string().default('groups'),
  attributeMappings: z.record(z.string(), z.string()).default({}), // user.attributes.<k> <- claim name
  groupMappings: z.array(groupMappingSchema).default([]),
  oidc: z.object({
    issuerUrl: z.string().url(),
    clientId: z.string().min(1),
    clientSecretCiphertext: z.string().min(1), // Encrypted with tokenEncryption.ts (CBT_APP_SECRET / CBT_ENCRYPTION_KEY)
    scopes: z.array(z.string()).default(['openid', 'profile', 'email']),
    endSessionRedirect: z.boolean().default(true),
  }).optional(),
  saml: z.object({
    idpEntityId: z.string().min(1),
    idpSsoUrl: z.string().url(),
    idpSloUrl: z.string().url().optional(),
    idpCertificatesPem: z.array(z.string().min(1)).min(1), // Supports rollover with >=2 certs
    spEntityId: z.string().min(1),
    spSigningKeyCiphertext: z.string().optional(),
    spSigningCertPem: z.string().optional(),
    nameIdFormat: z.string().default('urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'),
    wantAssertionsSigned: z.boolean().default(true),
    wantAuthnResponseSigned: z.boolean().default(false),
    allowIdpInitiated: z.boolean().default(false),
    acceptedClockSkewMs: z.number().int().min(0).max(300_000).default(60_000),
    emailAttribute: z.string().default('email'),
    nameAttribute: z.string().default('displayName'),
  }).optional(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});

export const identityDocSchema = z.object({
  id: z.string(), // `ident::${providerId}::${sha256Hex(subject)}`
  providerId: idSchema,
  subject: z.string().min(1).max(1024),
  userId: idSchema,
  email: z.string(),
  lastGroups: z.array(z.string()).default([]),
  lastLoginAt: isoDateSchema,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
```

---

## 4. Forward migration protocol (`METADATA_SCHEMA_VERSION`)

Every phase bump runs idempotently inside `ensureMetaSchema()` guarded by a CAS transition on `cbt_meta.app.system['schema_version']`:

1. **`v1 -> v2` (Phase A1 — Multi-team):**
   - Remove `unique_keys` entry `team_singleton::singleton` (if present).
   - If exactly one team exists, mark `isSystemAdminTeam: true`, rename to `Admin` only if its name is the untouched default `'My Team'` or preserve custom name while setting `isSystemAdminTeam: true` and `roleIds: ['superuser']` (Decision D10: existing team becomes the Admin superuser workspace so zero existing members lose access).
   - For every human user (`isVirtual !== true`) with `user.team`: upsert `memberships/${user.team}::${user.id}` (`roleIds: ['superuser']` on the migrated Admin team, `source: 'local'`) and set `user.defaultTeam = user.team`, `user.isSuperuser = true`.
2. **`v2 -> v3` (Phase A2 — RBAC & Audit):**
   - Backfill `roleIds: ['admin']` on existing virtual org API keys (`isVirtual === true`) that lack `roleIds`.
3. **`v3 -> v4` (Phase A5 — Data API source aliases):**
   - Backfill deterministic URL-safe `alias` slugs on existing `sources` (disambiguating collisions within a team with `-2`, `-3`) and claim `source_alias` in `unique_keys`.
4. **`v4 -> v5` (Phase A7/A8 — Reporting) & `v5 -> v6` (Phase A9/A10 — SSO):**
   - Provision collections and deferred GSI indexes; zero destructive mutations to v4 documents.

---

## 5. Error handling

| Failure mode | Detection | HTTP status & response | Recovery / safeguard |
|---|---|---|---|
| Missing feature or data privilege | `requireFeature` / `authorizeQuery` | `403 Forbidden` `{ error: 'Forbidden', code: 'insufficient_privileges', required }` | Append `outcome: 'deny'` entry to `audit_logs`; UI hides/disables gated controls proactively |
| Cross-team resource ID access | Repository lookup always scopes by `activeTeamId` | `404 Not Found` (never `403`, preventing resource ID enumeration across teams!) | Active team falls back cleanly to `defaultTeam` if membership in session team is revoked |
| Removing last superuser or deleting `Admin` team | Pre-commit check inside CAS-guarded membership/team/user mutation | `409 Conflict` `{ code: 'last_superuser_protected' \| 'admin_team_protected' }` | Invariant tested under concurrent requests |
| CAS conflict on Data API write or job claim | `CasMismatchError` from Couchbase SDK | `409 Conflict` (`version_conflict_engine_exception` on Data API; transparent retry on internal job claim) | Caller re-reads `_seq_no` / `_primary_term` |
| Report worker crash mid-render | `status = 'running'` with stale `updatedAt` > 3 minutes | Reaper transitions job back to `'queued'` (if `attempts < maxAttempts`) or `'failed'` | Ephemeral render token expires automatically via 120s KV TTL |
| SSO IdP unreachable / invalid signature / replay | `openid-client` / `@node-saml` / `saml_jti` `DocumentExistsError` | `401 Unauthorized` redirect to `/login?error=sso_failed` | Audit logged; local password login remains active for `superuser` (`Decision D7`) |

---

## 6. Edge cases

1. **User removed from their currently active session team:** `resolveAuthenticatedContext` detects missing membership in `req.session.activeTeamId`, automatically switches `activeTeamId` to the user's `defaultTeam` (or first remaining membership), and returns `403` (`no_team_membership`) only if the user belongs to zero teams and is not a `superuser`.
2. **Superuser switching into a team where they have no explicit `memberships` doc:** Allowed by `Decision D5`/`D6`! `GET /api/teams` returns all teams to a `superuser`, and `POST /api/me/active-team` accepts any existing `teamId` for a `superuser`.
3. **SSO group removal vs manual local membership:** Each `memberships` doc tracks `source: 'local' | 'sso'` and `providerId`. SSO login reconciliation adds/updates/removes **only** memberships with `source === 'sso' && providerId === currentProvider.id`, never wiping local memberships or the last `superuser`.
4. **Org API key privilege escalation prevention:** When user $U$ creates an org API key with `roleIds`, creation fails (`403`) if the union of `roleIds` exceeds $U$'s effective privileges in that team. At request time, the key's privileges are intersected with `createdByUserId`'s current effective privileges (and immediately deny all requests if `createdByUserId` is disabled or removed from the team).
5. **Couchbase 250-byte KV key limit on `identities`:** SAML `NameID` or OIDC `sub` can exceed 200 bytes. Keying `identities` as `ident::<providerId>::<sha256Hex(subject)>` (96 ASCII bytes fixed!) and storing the raw `subject` inside the JSON body avoids `InvalidArgumentError` on long subjects while preserving `O(1)` KV lookup!

---

## 7. Acceptance criteria (for Phase A0 schema sign-off)

- Every new and modified collection in Phases A1–A10 has an explicit key pattern (< 250 bytes), Zod schema, `maxTTL`, `unique_keys` namespace (where secondary uniqueness is needed), and covering GSI index definition.
- Forward migration path from `v1.1.x` (`METADATA_SCHEMA_VERSION = 1`) preserves 100% of existing data and elevates the existing single team to the `Admin` team (`Decision D10`).
- Zero secrets (`clientSecret`, `spSigningKey`, render tokens, session secrets) are stored in plaintext in `cbt_meta`.
