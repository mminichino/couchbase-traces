---
title: 'Production hardening checklist'
description:
  'Secrets, TLS, single sign-on lockout hygiene, webhook and reporter isolation,
  and audit retention to verify before you expose Couchbase Traces to production
  traffic.'
sidebar_position: 6
---

# Production hardening checklist

Before you expose Couchbase Traces to production traffic, verify every item
below. For the reasoning behind these controls, see the
[security architecture and threat model](./security.md). For the full list of
deployment variables, see
[Environment variables](../deploy/environment-variables.md).

## 1. Session and encryption secrets

- Set `EXPRESS_SESSION_SECRET` (for example `openssl rand -hex 32`) to the same
  value on every API replica.
- Set `CBT_MASTER_KEY` (for example `openssl rand -hex 32`;
  `TOKEN_ENCRYPTION_KEY` is accepted as an alias). With `NODE_ENV=production`,
  the API refuses to start without it unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`.
  On startup, existing plaintext secrets are re-encrypted. The key encrypts
  Couchbase connection passwords, webhook secrets, OIDC client secrets, and SAML
  private keys at rest with AES-256-GCM.
- Set `CBT_INGEST_TOKEN` and `CBT_REPORTER_TOKEN` to distinct random secrets of
  at least 32 characters. These are service-to-service tokens, not
  [API keys](./api-keys.md).

## 2. TLS and reverse proxy

- Terminate TLS (`https://`) at your ingress or load balancer and set
  `FRONTEND_URL=https://<your-domain>`, so `Secure` cookies, CSRF origin
  validation, OIDC redirect URIs, and SAML ACS and entity endpoints use HTTPS.
- Use `couchbases://` with certificate verification between every service and
  Couchbase Server or Capella. For a private certificate authority, set
  `CBT_COUCHBASE_CA_CERT_PATH` or, with the Helm chart,
  `couchbase.tls.caSecretName`.

## 3. Authentication and SSO lockout hygiene

- Keep at least one local superuser break-glass account with a strong password
  stored in your enterprise vault.
- When you enforce SSO-only login for regular users, set
  `CBT_LOCAL_LOGIN=superusers`, so password login stays available only to
  break-glass superusers if the identity provider has an outage. See
  [Break-glass superuser recovery](./sso/overview.md#break-glass-superuser-recovery).
- Leave `CBT_SSO_ALLOW_INTERNAL_IDP=false` unless your identity provider runs on
  an isolated private (RFC 1918) address.
- Set `CBT_SSO_PUBLIC_BASE_URL` or `FRONTEND_URL` to the public HTTPS address so
  callback and ACS URLs are correct. See
  [Callback and ACS URLs](./sso/overview.md#callback-and-acs-urls).

## 4. Outbound webhook and reporter isolation

- In restricted environments, set `WEBHOOK_HOSTNAME_ALLOWLIST` (comma-separated
  hostnames) so alert webhooks can only reach approved notification services,
  for example `hooks.slack.com,events.pagerduty.com`.
- Run the reporter (`packages/reporter`) with `runAsNonRoot: true` and dropped
  Linux capabilities. The Helm chart sets `runAsNonRoot: true` for its pods. Add
  a Kubernetes `NetworkPolicy` that allows reporter egress only to the app
  service port. The chart doesn't create one.

## 5. Audit retention

- Set `CBT_AUDIT_RETENTION_DAYS` (default `90`) to match your compliance policy.
- Ship container stdout logs (entries with `"cbt.audit": true`) to immutable
  SIEM storage if you need longer or tamper-resistant retention. See
  [Security administration and audit log](./rbac.md#security-administration-and-audit-log).

## 6. Least-privilege Couchbase credentials

- Give each connection a dedicated Couchbase database user scoped to the
  collections behind that team's sources, rather than cluster administrator
  credentials. See
  [Least-privilege Couchbase connection credentials](./rbac.md#least-privilege-couchbase-connection-credentials).
