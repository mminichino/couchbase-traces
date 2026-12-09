---
title: 'Upgrading'
description: 'Upgrade notes from earlier releases.'
sidebar_position: 9
---

# Upgrading

## Upgrading from v1.2.x

The first start of v1.3.0 moves the `cbt_meta` schema version from 7 to 8. The
step only adds the `upload_chunks` collection; it rewrites no documents.

Before you upgrade:

1. **Back up the `cbt_meta` bucket.** A v1.2.x API refuses to start against a
   newer schema version, so rolling the image back needs the backup restored.
2. **Make sure something creates the new collection and indexes.** v1.3.0 needs
   the `upload_chunks` collection and the audit log indexes
   `ix_audit_team_ts_id` and `ix_audit_ts_id`. Until they exist the API logs
   `Metadata keyspace not ready`, retries, and does not run the migration. Use
   one of:

   - Helm: `--set setup.enabled=true`. The setup job runs as a `pre-upgrade`
     hook and creates them before the new pods start.
   - Any deployment: `CBT_METADATA_AUTO_PROVISION=true` (Helm
     `metadata.autoProvision=true`). The API credential needs `scope_admin` and
     `query_manage_index` on the bucket.
   - Docker Compose: the `couchbase-init` service creates them; run it again
     (`docker compose up couchbase-init`).

   Both `setup.enabled` and `metadata.autoProvision` default to `false`.

3. **Do not use `helm upgrade --reuse-values`.** It keeps the old chart's values
   and skips the one this release adds
   (`reporter.securityContext.seccompProfile`). Export your values and pass them
   as a file. If you pin image tags, set them to `1.3.0`.

Upgrade with Helm:

```bash
helm get values couchbase-traces -n couchbase-traces > values-current.yaml
helm repo update couchbase-traces
helm upgrade couchbase-traces couchbase-traces/couchbase-traces \
  --version 1.3.0 --namespace couchbase-traces \
  -f values-current.yaml --set setup.enabled=true
```

Then check that the API logs `Metadata store ready` and that
`curl <host>/api/health` reports `"version": "1.3.0"`. Moving from 7 to 8 logs
no migration line of its own. After that you can drop the old audit indexes
`ix_audit_team_ts` and `ix_audit_ts`; nothing reads them.

What changes for clients:

- **Query column types are SQL++ types.** Results from the query API, external
  API v2, MCP tools and the CLI describe each column with `type` (`number`,
  `string`, `object`, `array`), an optional `hint` (`integer`, `unsigned`,
  `float`, `datetime`, `map`, `category`) and `items`. The old `UInt64`,
  `Float64`, `Nullable(...)` and `LowCardinality(...)` strings are gone. Update
  any client that parses `type`.
- **Audit log paging uses a cursor.** `GET /security/audit-logs` takes `cursor`
  and returns `nextCursor` while `hasMore`; `offset` is removed.
- **Uploads stage in Couchbase.** With more than one API replica no shared
  volume or sticky routing is needed. Set `CBT_UPLOAD_STAGING=local` to keep the
  old disk staging. See
  [file uploads with more than one API replica](./multiple-replicas.md#file-uploads-with-more-than-one-api-replica).
- **The reporter pod defaults to `seccompProfile: RuntimeDefault`.** If the PDF
  renderer fails because the runtime profile blocks Chromium's sandbox, use the
  profile in
  [`packages/reporter/security/seccomp.json`](https://github.com/mminichino/couchbase-traces/blob/main/packages/reporter/security/seccomp.json)
  as described in
  [Kubernetes (Helm chart)](./kubernetes-helm.md#reporter-seccomp-profile).

Pipelines that write straight into your data buckets, for example a Kafka
connector, are not affected.

## Upgrading from v1.1.x

The first start of v1.2.1 moves the `cbt_meta` schema version from 6 to 7.
Nothing needs to be run by hand: the API applies the migration on startup, then
serves traffic.

Before you upgrade:

1. **Set `CBT_MASTER_KEY`** (`openssl rand -hex 32`; see
   [secrets at rest](./bring-your-own-couchbase.md#secrets-at-rest)) before the
   first v1.2.1 start. v7 re-encrypts the existing connection, webhook and SSO
   secrets with it. Without a key a production API refuses to start, and
   `CBT_ALLOW_PLAINTEXT_SECRETS=true` leaves those secrets unencrypted. In the
   Helm chart, put the key in the `token-encryption-key` Secret entry
   (`auth.tokenEncryptionKey`).
2. **Back up the `cbt_meta` bucket.** Older releases refuse to start against a
   newer schema version, so rolling the image back needs the backup restored.

What v7 changes:

- **Secrets are encrypted at rest.** Connection and monitor passwords, TLS CA
  certificates, webhook secrets, SSO client secrets and SAML private keys that
  are stored as plain text are rewritten as AES-256-GCM envelopes. The same
  sweep runs on every start, so a secret written later without a key is
  encrypted once a key exists.
- **Row filters key on team ids.** A role's row filter that compared a team
  field (for example `team`, `teamName`) with a literal team name has the name
  replaced by the team's id, so renaming a team no longer changes what a filter
  matches. Each such role is recorded in the audit log as
  `rbac.role.row_filter.team_ids_rewritten`. Filters that cannot be rewritten
  safely are left as they were and recorded as
  `rbac.role.row_filter.needs_review`: filters that use `{{user.teams}}` (it
  used to expand to names as well as ids), and team names shared by several
  teams. Review those roles by hand.
- **Alerts get a run-as principal.** Alerts without `runAs` are backfilled with
  their creator, so scheduled evaluation runs under that user's row and field
  security. An alert whose creator no longer exists is left unset and recorded
  once as `alert.run_as.unresolved`, with a sample of the alert ids. Re-save
  each of those alerts as a current user.
- **Data API Basic password auth is rate limited.** Failed password attempts
  share the login budget (`CBT_AUTH_RATE_LIMIT_MAX` per
  `CBT_AUTH_RATE_LIMIT_WINDOW_MS`); API keys are not limited. Set
  `CBT_DATA_API_PASSWORD_AUTH=false` to accept API keys only.

The migrations are safe to run on several pods at once and to re-run. A pod
takes a lease in Couchbase (`schema_migration`) before it migrates and the
others wait. Each migration pages through its collection in batches, and a
re-run skips every document it has already converted, so an interrupted upgrade
resumes where it stopped. Read the audit log (**Team settings**, Security) after
the first start for the `rbac.role.row_filter.*` and `alert.run_as.unresolved`
entries.

If you scale to more than one API replica, also read
[File uploads with more than one API replica](./multiple-replicas.md#file-uploads-with-more-than-one-api-replica).
