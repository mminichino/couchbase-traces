---
title: "Security architecture and threat model"
description: "Trust boundaries, STRIDE analysis, and the production hardening checklist."
sidebar_position: 3
---
# Couchbase Traces Security Architecture & Threat Model

This document describes the Couchbase Traces security model, trust boundaries,
STRIDE threat analysis, role-based access control (RBAC) matrix, row- and
field-level security (RLS/FLS) guarantees, audit logging, and production
deployment hardening checklist.

For day-to-day administration, see:

- [Role-based access control (`docs/rbac.md`)](./rbac.md)
- [Single sign-on overview (`docs/sso.md`)](./sso/overview.md) — [OIDC (`docs/sso-oidc.md`)](./sso/oidc.md) and [SAML 2.0 (`docs/sso-saml.md`)](./sso/saml.md)
- [Data API (`docs/data-api.md`)](../ingest/data-api.md)
- [Reporting & PDF/PNG export (`docs/reporting.md`)](../use/reporting.md)

---

## 1. Protected Assets

| Asset | Storage / Location | Confidentiality / Integrity Requirement |
|---|---|---|
| Telemetry documents (logs, traces, metrics, sessions) | Couchbase Server 8.x / Capella telemetry buckets (`otel` by default) | Scoped per team source, enforced by source grants, RLS predicates, and FLS projections |
| Application metadata (`users`, `teams`, `memberships`, `roles`, `dashboards`, `alerts`, `saved_searches`) | `cbt_meta.app.*` collections | Strict multi-tenant isolation by `team` ID (`404` on cross-team ID access) |
| Encrypted secrets (Couchbase connection passwords, webhook secrets, OIDC client secrets / `private_key_jwt`, SAML SP private keys) | `cbt_meta.app.*` encrypted with AES-256-GCM (`CBT_MASTER_KEY`) | Never returned in plaintext or ciphertext by any API endpoint; redacted from logs and audit events |
| Authentication credentials & tokens | Bcrypt password hashes, SHA-256 hashed API keys, single-use OIDC state/PKCE, SAML replay/request KV keys, single-use render tokens | Constant-time or one-time atomic KV consumption with TTL expiration |
| Export & upload staging data | `cbt_meta.app.report_jobs`, `report_chunks`, `upload_jobs`, `upload_chunks` | Team- and owner-scoped access checks, bounded size/TTL, formula-injection escaping on CSV output |
| Security audit trail | Structured stdout (`"cbt.audit": true`) and `cbt_meta.app.audit_logs` | Append-only via application service; superuser-only read access; automatic secret redaction |

---

## 2. Trust Boundaries

1. **Browser ↔ Web API (`/api/*`)**:
   - Cookie-authenticated sessions (`httpOnly`, `SameSite=Lax`, `secure` under HTTPS) rotated on every password and SSO login to prevent session fixation.
   - Defense-in-depth CSRF middleware (`csrfSessionGuard`) validates `Origin`, `Referer`, and `Sec-Fetch-Site` on all state-changing session requests (`POST`, `PUT`, `PATCH`, `DELETE`).
2. **External Clients & Shippers ↔ External API v2 (`/api/v2/*`) & Data API (`/api/v2/data/*`)**:
   - Stateless `Authorization: Bearer <key>` authentication using personal API keys or scoped organization API keys (whose effective privileges are intersected with the creator's live privileges).
3. **Identity Providers ↔ Auth Callbacks (`/api/auth/oidc/*`, `/api/auth/saml/*`)**:
   - Outbound IdP discovery and metadata fetches pass through `assertSafeIdpUrl` (HTTPS-only by default; blocks loopback, RFC 1918 private, CGNAT, and `169.254.169.254` cloud metadata IPs).
   - Inbound tokens/assertions verify cryptographic signatures, issuer/audience, timestamps, PKCE + nonce (OIDC), or `InResponseTo` + atomic JTI replay lock + XXE/XSW checks (SAML 2.0).
4. **API ↔ Isolated Chromium Reporting Worker (`packages/reporter`)**:
   - Runs as a separate unprivileged container with **zero Couchbase credentials** and outbound network navigation blocked except to the configured `CBT_INTERNAL_APP_URL`.
   - Authenticates per render job via a single-use, 5-minute TTL KV-backed render token (`render_tok::<sha256>`) exchanged for an ephemeral session restricted strictly to read-only rendering of the single target dashboard ID.
5. **Collector ↔ Ingest (`packages/ingest`)**:
   - Authenticated via shared `CBT_INGEST_TOKEN` (`>= 32` bytes) and isolated Couchbase database user (`cbt_ingest`) holding KV write roles without metadata access.
6. **API ↔ Couchbase Server 8.x / Capella**:
   - All SQL++ queries use named parameters (`$p1`, `$p2`, ...) for values and a backtick-quoting helper that rejects embedded backticks in identifiers.

---

## 3. STRIDE Threat Analysis & Automated Verification

| Category | Threat Scenario | Control & Mitigation | Automated Verification Suite |
|---|---|---|---|
| **Spoofing** | Session fixation across login; forged OIDC tokens; replayed or unsigned SAML assertions; XML Signature Wrapping (XSW) | `req.session.regenerate` on password/OIDC/SAML login; OIDC PKCE (`S256`) + state + nonce + JWKS verification; SAML signature enforcement, SHA-1 rejection, XSW structural validation, and atomic Couchbase KV replay cache (`saml_jti::*`) | `a11SecurityAuthAndBounds.test.ts`, `oidcSecurityNegative.test.ts`, `samlSecurityNegative.test.ts` |
| **Spoofing** | Cross-Site Request Forgery (CSRF) on cookie-authenticated endpoints | `SameSite=Lax` cookies + global `csrfSessionGuard` inspecting `Origin`/`Referer`/`Sec-Fetch-Site` and logging `auth.csrf.blocked` | `a11SecurityAuthAndBounds.test.ts` |
| **Tampering** | SQL++ injection via chart configs, Lucene filters, Data API Query DSL, or RLS expressions | AST-validated SQL++ compilation (`renderChartConfigCouchbase`), strict backtick identifier validation, named SQL++ parameters, and `forbidUserSqlWhere` when RLS/FLS applies | `queryAuthBypass.test.ts`, `rlsFlsLeakSuite.test.ts`, `dataApiSecurityAndMatrix.test.ts` |
| **Tampering** | Malicious CSV formula injection (`=CMD(...)`, `+`, `-`, `@`) in exported reports or upload error CSVs | RFC 4180 quoting plus leading single-quote neutralization (`'=...`) on formula-triggering cell prefixes | `a11SecurityAuthAndBounds.test.ts`, `csvStream.test.ts` |
| **Repudiation** | Unaccounted privilege changes, failed logins, bulk deletes, or report downloads | Structured audit emitter (`emitAuditEvent`) covering `auth.*`, `user.*`, `team.*`, `role.*`, `apikey.*`, `sso.*`, `data.*`, `upload.*`, `report.*` with actor, IP, team, and redacted diff metadata | `audit.test.ts`, `dataApiAuthAndAudit.test.ts` |
| **Information Disclosure** | Cross-team ID enumeration (`GET/PUT/DELETE` on another team's dashboard, alert, source, connection, webhook, upload, or report) | Team-scoped repository lookups returning `404 Not Found` (never `403` with metadata) across all team-owned resources | `a11SecurityIsolationAndSecrets.test.ts` |
| **Information Disclosure** | Secret leakage (Couchbase passwords, OIDC client secrets, SAML private keys, webhook secrets) via REST responses or exports | AES-256-GCM envelope encryption at rest + DTO stripping at repository boundaries | `a11SecurityIsolationAndSecrets.test.ts` |
| **Information Disclosure** | Row- or field-level data bypass via `SELECT *`, `META()`, subqueries, `EXPLAIN`, raw SQL++, or Data API `_doc` GET | Server-side SQL++ AST wrapping with mandatory RLS `WHERE` predicates and explicit FLS `OBJECT_REMOVE` / allow-list projection; raw SQL++ and `EXPLAIN` gated by `rawQuery` + unrestricted grant; Data API KV GET evaluates RLS/FLS before returning | `rlsFlsLeakSuite.test.ts`, `queryAuthBypass.test.ts`, `dataApiSecurityAndMatrix.test.ts`, `role-matrix.spec.ts` |
| **Information Disclosure** | Server-Side Request Forgery (SSRF) via OIDC issuer, SAML metadata URL, or alert webhook URL; open redirects after login | `ssrfSafeFetch` (OIDC discovery, JWKS, token and userinfo, SAML metadata) resolves the host once, rejects private, loopback, link-local and metadata addresses, connects to the validated IP (Host and SNI unchanged), re-validates every redirect hop, and applies a timeout and 1 MiB body cap; webhooks use `validateWebhookUrl` plus a connect-time `webhookLookup` check and refuse redirects; both share `isPrivateIp`. `/couchbase/test` sends a stored connection password only to the stored host and CA. `sanitizeReturnTo` enforces relative single-slash paths | `a11SecurityAuthAndBounds.test.ts`, `oidcSecurityNegative.test.ts`, `samlSecurityNegative.test.ts` |
| **Denial of Service** | Brute-force logins, oversized NDJSON `_bulk` bodies, binary/zip-bomb uploads, unbounded report jobs, or Chromium memory growth | Per-IP auth rate limiters, per-key Data API token-bucket rate limiters, streaming body byte caps, magic-byte binary upload rejection, per-team concurrent report job limits, and reporter context recycling | `a11SecurityAuthAndBounds.test.ts`, `a11Performance.test.ts` |
| **Elevation of Privilege** | Delegated admin assigning `superuser`, org API key outliving creator's privileges, alert running after creator demotion, or render token pivoting to other routes | Subset privilege checks on role/key creation, live creator privilege intersection on org keys, `runAsUserId` re-evaluation on alert execution, and route/dashboard-locked render sessions | `rbacMiddleware.test.ts`, `renderTokenSecurity.test.ts`, `a11SecurityAuthAndBounds.test.ts` |

---

## 4. Privilege & Surface Summary

| Role / Capability | Web UI & Search | Dashboards & Alerts | Sources & Connections | File Upload & Data API | Exports (CSV/JSON/PDF) | Security Admin (`/security/*`) |
|---|---|---|---|---|---|---|
| `superuser` | All teams & sources | Full CRUD | Full CRUD + `system:*` | Full CRUD + `_delete_by_query` | All formats | Users, Teams, Roles, SSO, Audit |
| `admin` | Team sources | Full CRUD | Full CRUD (active team) | Full CRUD (granted sources) | All formats | None (`403`) |
| `editor` | Read team sources | Full CRUD | Read-only | None by default | Enabled | None (`403`) |
| `viewer` | Read team sources | Read-only | Read-only | None (`403`) | Disabled by default | None (`403`) |
| Custom Role | Per `features` map | Per `features` map | Per `features.sources` | Per `fileUpload` + `sourceGrants` | Per `subFeatures` | Per `teamAdmin.manageSecurity` |

### Row- and Field-Level Security Notes & Limitations

- **Deterministic SQL++ wrapping**: When any matching grant carries a `rowFilter` or `fieldGrant`, the server compiles user queries against a restricted subquery projection rather than the raw collection, binds parameters safely, and disables user SQL fragments (`forbidUserSqlWhere`) so user predicates cannot escape the RLS wrapper. The row predicate is rendered as its own group, `WHERE (rowPredicate) AND (rest)`.
- **SQL fragment validation**: Every SQL++ fragment a client sends (`where`, `filters[].sql`, `having`, `aggCondition`, and the SQL in `select`, `groupBy`, `orderBy`) is structurally checked on every path (query-config, external API v2, MCP, alerts, exports). Unrestricted users with a fragment that passes need no `rawQuery`; a failing fragment is refused with 403 and audited unless the caller holds `rawQuery`, and that statement still goes through the `EXPLAIN` keyspace check.
- **Timestamp expressions**: `timestampValueExpression` and `bucketTimestampValueExpression` in a client chart config are ignored and replaced by the stored source's values; a source's own values are validated when it is saved.
- **Multi-grant union**: When multiple roles grant `read` on the same source, row filters combine via logical `OR` (`(rls_A) OR (rls_B)` — an unrestricted grant yields unrestricted rows), and field grants combine as the union of allowed fields (or intersection of denied fields when no allow-list is active).
- **Known operational characteristics**:
  - Aggregations (`COUNT`, `AVG`, histograms) execute strictly over the RLS-filtered row set, so row counts reflect only rows visible to the caller.
  - Query latency can vary with index selectivity on RLS predicates (standard database timing behavior); create covering GSI indexes that include high-cardinality RLS filter attributes (such as `ServiceName` or tenant tags) on large buckets.
  - Raw SQL++ execution (`rawQuery`) and `system:*` catalog access (`systemKeyspaces`) are denied whenever restricted RLS/FLS grants apply to the target source.

---

## 5. Production Deployment Hardening Checklist

Before exposing Couchbase Traces to production traffic, verify every item below:

1. **Session & Encryption Secrets**:
   - Set `EXPRESS_SESSION_SECRET` (`openssl rand -hex 32`) identically across all API replicas.
   - Set `CBT_MASTER_KEY` (`openssl rand -hex 32`; `TOKEN_ENCRYPTION_KEY` is accepted as an alias). With `NODE_ENV=production` the API refuses to start without it unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`. On startup, existing plaintext or `v1:none:` secrets are re-encrypted. Set it so Couchbase connection passwords, webhook secrets, OIDC client secrets, and SAML private keys are encrypted at rest with AES-256-GCM.
   - Set `CBT_INGEST_TOKEN` and `CBT_REPORTER_TOKEN` to distinct random secrets of at least 32 characters.
2. **TLS & Reverse Proxy**:
   - Terminate TLS (`https://`) at your Ingress or load balancer and set `FRONTEND_URL=https://<your-domain>` so `Secure` cookies, CSRF origin validation, OIDC redirect URIs, and SAML ACS/Entity endpoints bind to HTTPS.
   - Use `couchbases://` with certificate verification (`CBT_COUCHBASE_CA_CERT_PATH` / `couchbase.tls.caSecretName` for private CAs) between all services and Couchbase Server / Capella.
3. **Authentication & SSO Lockout Hygiene**:
   - Configure at least one local superuser break-glass account with a strong password stored in your enterprise vault.
   - When enforcing SSO-only login for regular users, set `CBT_LOCAL_LOGIN=superusers` so password login remains available exclusively to break-glass superusers if the IdP experiences an outage.
   - Leave `CBT_SSO_ALLOW_INTERNAL_IDP=false` unless your IdP runs on an isolated private RFC 1918 address with no public DNS endpoint.
4. **Outbound Webhook & Reporter Isolation**:
   - Set `WEBHOOK_HOSTNAME_ALLOWLIST` (comma-separated hostnames) in restricted environments so alert webhooks can only target approved notification services (e.g. `hooks.slack.com,events.pagerduty.com`).
   - Run `packages/reporter` with `runAsNonRoot: true`, dropped Linux capabilities, and Kubernetes `NetworkPolicy` allowing egress only to the `app` service port.
5. **Audit Retention**:
   - Configure `CBT_AUDIT_RETENTION_DAYS` (default `90`) to match your compliance policy and ship container stdout logs (`"cbt.audit": true`) to immutable SIEM storage if external retention is required.
