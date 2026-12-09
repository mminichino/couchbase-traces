---
title: 'Capella'
description:
  'Run Couchbase Traces against a Couchbase Capella cluster on Server 8.x.'
sidebar_position: 7
---

# Capella

Run Couchbase Traces against a **Capella** cluster on Couchbase Server 8.x
instead of a self-managed cluster.

## Prepare Capella

1. Create a cluster on **8.x** with Data, Query, Index, and Search.
2. Create two Magma buckets: `otel` (telemetry, scope `default`) and `cbt_meta`
   (app metadata, 256 MB or more). Setup does not create buckets on Capella.
3. Create database access credentials. Capella manages users, so setup prints
   these roles instead of creating them:

   | Credential                   | Access                                                                                                                                  |
   | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
   | `CBT_COUCHBASE_QUERY_USER`   | `query_select[otel]`, `query_system_catalog`, `fts_searcher[otel]`                                                                      |
   | `CBT_COUCHBASE_INGEST_USER`  | `data_writer[otel:default]`, `data_reader[otel:default]`                                                                                |
   | `CBT_METADATA_USER`          | `data_reader`, `data_writer`, `query_select`, `query_insert`, `query_update`, `query_delete` on `cbt_meta`, plus `query_system_catalog` |
   | `CBT_COUCHBASE_MONITOR_USER` | Optional; cluster management APIs may be restricted on Capella                                                                          |

   The setup credential (`CBT_COUCHBASE_ADMIN_USER`) needs rights to create
   collections and indexes in both buckets. Application-level user roles, teams,
   and audit logs are stored in `cbt_meta` (see
   [role-based access control](../administer/rbac.md)).

4. Allow the deployment host's IP in Capella networking.
5. Copy the connection string (`couchbases://…`).

## Configure the stack

Copy `.env.example` to `.env` and set:

- `CBT_COUCHBASE_CONNSTR`: the Capella connection string; `CBT_METADATA_CONNSTR`
  defaults to it
- `CBT_COUCHBASE_ADMIN_USER` / `CBT_COUCHBASE_ADMIN_PASSWORD`: the setup
  credential
- The query, ingest, and metadata credentials from step 3, and
  `CBT_INGEST_TOKEN` (32 or more characters)
- Optional: `CBT_COUCHBASE_CA_CERT_PATH` for a private CA (see [TLS](#tls))

Keep passwords in `.env.local` (ignored by Git) and pass it after `.env` with
`--env-file .env --env-file .env.local`.

## Start with the override

```bash
docker compose -f docker-compose.yml -f docker-compose.capella.yml \
  --env-file .env --env-file .env.local up -d
```

The override disables the local `couchbase` service, points ingest and the API
at Capella, and runs setup **without** `--create-bucket` and `--create-users`.
Setup creates collections and indexes in both buckets and logs the roles from
step 3. On Kubernetes, install the `couchbase-traces` Helm chart with
`couchbase.connectionString` set to the Capella `couchbases://` endpoint and
`setup.enabled=true` (leaving `setup.createBucket` and `setup.createUsers`
`false`); see [Kubernetes (Helm chart)](./kubernetes-helm.md).

## TLS

- Capella requires TLS, so use a `couchbases://` connection string. Setup
  detects Capella when the connection string contains `.cloud.couchbase.com`.
- `couchbases://` connections use the Couchbase SDK's WAN timeout profile by
  default. Set `CBT_COUCHBASE_WAN_PROFILE=true` or `false` to force it, and
  `CBT_METADATA_WAN_PROFILE` for the metadata cluster.
- By default the SDK verifies the server certificate against its own trust
  store. To trust a private CA, set `CBT_COUCHBASE_CA_CERT_PATH` to a PEM file
  that exists in the container (setup and ingest fail at start with
  `CBT_COUCHBASE_CA_CERT_PATH does not exist` otherwise), and
  `CBT_METADATA_CA_CERT_PATH` if the metadata cluster uses a different CA. On
  Kubernetes, store the PEM in a Secret and set `couchbase.tls.caSecretName`
  (and `couchbase.tls.caSecretKey`, default `ca.crt`).
- A Couchbase connection created in the UI can carry its own CA certificate. It
  is stored encrypted when `CBT_MASTER_KEY` is set.
- Verification failures on the cluster page appear as `TLS verification failed`.
  See [troubleshooting](../troubleshooting.md#couchbase-connection-errors).

## Known limits

- **Completed-requests settings.** Setup does not change the cluster's
  completed-requests settings on Capella, because database credentials cannot
  call the management REST API. `CBT_COUCHBASE_COMPLETED_THRESHOLD_MS` and
  `CBT_COUCHBASE_COMPLETED_LIMIT` are skipped, and setup logs the values it
  wanted (for example `queryCompletedThreshold=...`). Workaround: set
  `queryCompletedThreshold` and `queryCompletedLimit` to those values in the
  Capella UI or through Couchbase support if you need fast queries in
  `system:completed_requests`. See
  [bring your own Couchbase](./bring-your-own-couchbase.md#completed-requests-log-settings)
  for the memory cost.
- **Users and buckets.** Setup never creates buckets or users on Capella. Create
  them in Capella first (steps 2 and 3); setup logs the roles to grant.
- **Cluster monitoring.** Cluster management APIs may be restricted on Capella,
  so the optional monitor credential may not work there.
- **Slow first ingest.** The first ingest triggers index builds. Setup waits up
  to `--wait-timeout-s` (the chart's `setup.waitTimeoutSeconds`, 900 by default)
  for them and exits with code 4 if they are not done; re-run it.

See the
[development guide](https://github.com/mminichino/couchbase-traces/blob/main/docs/development.md)
for local development, [self-managed Couchbase](./couchbase-self-managed.md) for
self-managed clusters, and [environment variables](./environment-variables.md)
for every setting.
