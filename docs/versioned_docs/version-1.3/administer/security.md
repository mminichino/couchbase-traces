---
title: 'Security architecture and threat model'
description:
  'Protected assets, trust boundaries, and STRIDE threat analysis for Couchbase
  Traces.'
sidebar_position: 5
---

# Security architecture and threat model

This page describes the Couchbase Traces security model: protected assets, trust
boundaries, a STRIDE threat analysis, a summary of what each role can reach, and
the guarantees and limits of row-level and field-level security (RLS and FLS).

For day-to-day administration and deployment, see:

- [Role-based access control](./rbac.md)
- [Single sign-on overview](./sso/overview.md), [OpenID Connect](./sso/oidc.md),
  and [SAML 2.0](./sso/saml.md)
- [Production hardening checklist](./hardening.md)
- [Data API](../ingest/data-api.md)
- [Reporting](../use/reporting.md)

## Protected assets

| Asset                                                                                                                                     | Storage and location                                                                                                                                           | Confidentiality and integrity requirement                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Telemetry documents (logs, traces, metrics, sessions)                                                                                     | Couchbase Server 8.x or Capella telemetry bucket (`otel` by default)                                                                                           | Scoped per team source, enforced by source grants, RLS predicates, and FLS projections               |
| Application metadata (`users`, `teams`, `memberships`, `roles`, `dashboards`, `alerts`, `saved_searches`)                                 | `cbt_meta.app.*` collections                                                                                                                                   | Strict multi-tenant isolation by team id (`404` on cross-team id access)                             |
| Encrypted secrets (Couchbase connection passwords, webhook secrets, OIDC client secrets and `private_key_jwt` keys, SAML SP private keys) | `cbt_meta.app.*`, encrypted with AES-256-GCM (`CBT_MASTER_KEY`)                                                                                                | Never returned in plaintext or ciphertext by an API endpoint; redacted from logs and audit events    |
| Authentication credentials and tokens                                                                                                     | scrypt password hashes, SHA-256 hashed organization API keys, single-use OIDC state and PKCE values, SAML replay and request KV keys, single-use render tokens | Constant-time comparison or one-time atomic KV consumption with TTL expiry                           |
| Export and upload staging data                                                                                                            | `cbt_meta.app.report_jobs`, `report_chunks`, `upload_jobs`, `upload_chunks`                                                                                    | Team- and owner-scoped access checks, bounded size and TTL, formula-injection escaping on CSV output |
| Security audit trail                                                                                                                      | Structured stdout (`"cbt.audit": true`) and `cbt_meta.app.audit_logs`                                                                                          | Written only by the application; superuser-only read access; automatic secret redaction              |

## Trust boundaries

1. **Browser to web API (`/api/*`)**:
   - Cookie-authenticated sessions (`httpOnly`, `SameSite=Lax`, `secure` under
     HTTPS), regenerated on every password and SSO login to prevent session
     fixation.
   - CSRF middleware (`csrfSessionGuard`) validates `Origin`, `Referer`, and
     `Sec-Fetch-Site` on state-changing session requests (`POST`, `PUT`,
     `PATCH`, `DELETE`).
2. **External clients and shippers to External API v2 (`/api/v2/*`) and the Data
   API (`/api/v2/data/*`)**:
   - Stateless `Authorization: Bearer <key>` authentication with personal API
     access keys or organization API keys. The effective privileges of an
     organization key are intersected with its creator's live privileges. See
     [API keys](./api-keys.md).
3. **Identity providers to authentication callbacks (`/api/auth/oidc/*`,
   `/api/auth/saml/*`)**:
   - Outbound IdP discovery and metadata fetches pass through an SSRF guard
     (HTTPS only by default; blocks loopback, RFC 1918 private, carrier-grade
     NAT, and `169.254.169.254` cloud metadata addresses).
   - Inbound tokens and assertions are checked for signature, issuer and
     audience, timestamps, PKCE and nonce (OIDC), or `InResponseTo`, an atomic
     assertion replay lock, and XXE and XSW checks (SAML 2.0).
4. **API to the isolated Chromium reporter (`packages/reporter`)**:
   - Runs as a separate unprivileged container with no Couchbase credentials,
     and blocks outbound navigation except to the configured app origin
     (`CBT_REPORTER_APP_URL`).
   - Authenticates each render job with a single-use KV-backed render token
     (`render_tok::<sha256>`, at most 5 minutes) exchanged for an ephemeral
     session limited to read-only rendering of the single target dashboard.
5. **Collector to ingest (`packages/ingest`)**:
   - Authenticated with the shared `CBT_INGEST_TOKEN` (at least 32 characters)
     and a dedicated Couchbase database user (`cbt_ingest` by default) that
     holds data read and write roles on the telemetry collections and has no
     access to metadata.
6. **API to Couchbase Server 8.x or Capella**:
   - All SQL++ statements use named parameters for values and a backtick-quoting
     helper that rejects identifiers containing a backtick.

## STRIDE threat analysis

| Category                   | Threat                                                                                                                                                                                   | Control                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spoofing**               | Session fixation across login; forged OIDC tokens; replayed or unsigned SAML assertions; XML signature wrapping (XSW)                                                                    | `req.session.regenerate` on password, OIDC, and SAML login. OIDC PKCE (`S256`), state, nonce, and JWKS verification. SAML signature enforcement, SHA-1 rejection, XSW structural validation, and an atomic Couchbase KV replay cache.                                                                                                                             |
| **Spoofing**               | Cross-site request forgery (CSRF) on cookie-authenticated endpoints                                                                                                                      | `SameSite=Lax` cookies and a global `csrfSessionGuard` that inspects `Origin`, `Referer`, and `Sec-Fetch-Site` and audits blocked requests (`auth.csrf.blocked`).                                                                                                                                                                                                 |
| **Tampering**              | SQL++ injection through chart configs, Lucene filters, the Data API query DSL, or RLS expressions                                                                                        | Server-side SQL++ rendering from structured configs, strict backtick identifier validation, named SQL++ parameters, and refusal of user SQL fragments where RLS or FLS applies.                                                                                                                                                                                   |
| **Tampering**              | CSV formula injection (`=`, `+`, `-`, `@` prefixes) in exported reports or upload error CSVs                                                                                             | RFC 4180 quoting plus a leading single quote on cells that start with a formula character.                                                                                                                                                                                                                                                                        |
| **Repudiation**            | Unaccounted privilege changes, failed logins, bulk deletes, or report downloads                                                                                                          | A structured audit trail covering `auth.*`, `user.*`, `team.*`, `role.*`, `org_key.*`, `me.*`, `sso.*`, and `report.*` actions with actor, IP, team, and redacted detail. See [audit log](./rbac.md#security-administration-and-audit-log).                                                                                                                       |
| **Information disclosure** | Cross-team id enumeration (reading, changing, or deleting another team's dashboard, alert, source, connection, webhook, upload, or report)                                               | Team-scoped repository lookups that return `404 Not Found`, never `403` with metadata.                                                                                                                                                                                                                                                                            |
| **Information disclosure** | Secret leakage (Couchbase passwords, OIDC client secrets, SAML private keys, webhook secrets) through REST responses or exports                                                          | AES-256-GCM encryption at rest and stripping of secret fields at the repository boundary.                                                                                                                                                                                                                                                                         |
| **Information disclosure** | Row- or field-level bypass through `SELECT *`, `META()`, subqueries, `EXPLAIN`, raw SQL++, or a Data API document `GET`                                                                  | Server-side SQL++ wrapping with mandatory RLS `WHERE` predicates and FLS projection. Raw SQL++ and `EXPLAIN` are gated by `rawQuery` and an unrestricted grant. The Data API evaluates RLS and FLS before it returns a document.                                                                                                                                  |
| **Information disclosure** | Server-side request forgery (SSRF) through an OIDC issuer, SAML metadata URL, or alert webhook URL; open redirects after login                                                           | Identity provider fetches resolve the host once, reject private, loopback, link-local, and metadata addresses, connect to the validated address, re-validate every redirect, and apply a timeout and a 1 MiB body cap. Webhook URLs are validated, checked again at connect time, and never followed through redirects. Post-login return paths must be relative. |
| **Denial of service**      | Brute-force logins, oversized NDJSON `_bulk` bodies, binary or zip-bomb uploads, unbounded report jobs, or Chromium memory growth                                                        | Per-IP auth rate limiters, per-key Data API rate limiters, streaming body size caps, binary upload rejection by file signature, per-team concurrent report job limits, and reporter browser context recycling.                                                                                                                                                    |
| **Elevation of privilege** | A delegated admin assigning `superuser`; an organization API key outliving its creator's privileges; an alert running after its creator is demoted; a render token reaching other routes | Subset checks on role and key creation, live intersection with the creator's privileges on organization keys, re-evaluation of the alert's run-as user on every execution, and render sessions locked to one route and dashboard.                                                                                                                                 |

## Privilege and surface summary

For the exact feature levels of each built-in role, see the
[role-privilege matrix](./rbac.md#role-privilege-matrix).

| Role        | Search and web UI     | Dashboards and alerts | Sources and connections         | File upload and Data API           | Exports          | Security administration             |
| ----------- | --------------------- | --------------------- | ------------------------------- | ---------------------------------- | ---------------- | ----------------------------------- |
| `superuser` | All teams and sources | Full                  | Full, plus `system:*` keyspaces | Full                               | All formats      | Users, teams, roles, SSO, audit log |
| `admin`     | Team sources          | Full                  | Full for the active team        | Full for granted sources           | All formats      | None (`403`)                        |
| `editor`    | Read team sources     | Full                  | Read-only                       | None                               | Enabled          | None (`403`)                        |
| `viewer`    | Read team sources     | Read-only             | Read-only                       | None                               | Disabled         | None (`403`)                        |
| Custom role | Per `features` map    | Per `features` map    | Per `features.sources`          | Per `fileUpload` and source grants | Per sub-features | Per `manageSecurity`                |

### Row-level and field-level security notes and limits

- **Deterministic SQL++ wrapping**: When any matching grant has a `rowFilter` or
  `fieldGrant`, the server compiles user queries against a restricted subquery
  projection instead of the raw collection, binds parameters safely, and
  disables user SQL fragments so user predicates can't escape the RLS wrapper.
  The row predicate renders as its own group: `WHERE (rowPredicate) AND (rest)`.
- **SQL fragment validation**: Every SQL++ fragment a client sends (`where`,
  `filters[].sql`, `having`, `aggCondition`, and the SQL in `select`, `groupBy`,
  and `orderBy`) is checked on every query path (query config, External API v2,
  MCP, alerts, and exports). A fragment that passes needs no `rawQuery`. A
  failing fragment is refused with `403` and audited unless the caller holds
  `rawQuery`, and that statement still goes through the `EXPLAIN` keyspace
  check.
- **Timestamp expressions**: `timestampValueExpression` and
  `bucketTimestampValueExpression` in a client chart config are ignored and
  replaced by the stored source's values. A source's own values are validated
  when it is saved.
- **Multi-grant union**: When several roles grant `read` on the same source, row
  filters combine with logical `OR` (an unrestricted grant yields unrestricted
  rows), and field grants combine as the union of allowed fields.
- **Operational characteristics**:
  - Aggregations (`COUNT`, `AVG`, histograms) run only over the RLS-filtered
    rows, so counts reflect only rows the caller can see.
  - Query latency can vary with index selectivity on RLS predicates. On large
    buckets, create covering GSI indexes that include high-cardinality RLS
    filter attributes such as `ServiceName` or tenant tags.
  - Raw SQL++ (`rawQuery`) and `system:*` catalog access (`systemKeyspaces`) are
    denied whenever restricted RLS or FLS grants apply to the target source.

## Hardening checklist

The production hardening checklist now has its own page:
[Production hardening checklist](./hardening.md).
