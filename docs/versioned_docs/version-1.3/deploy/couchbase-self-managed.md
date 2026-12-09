---
title: 'Self-managed Couchbase'
description:
  'Requirements, users, and first-time setup for a self-managed Couchbase Server
  8.x cluster.'
sidebar_position: 6
---

# Self-managed Couchbase

Couchbase Traces runs on **Couchbase Server Enterprise Edition 8.0 or later**,
self-managed. Community Edition and 7.x are not supported. Dev and CI pin
`couchbase/server:enterprise-8.0.4`.

## Requirements

| Component | Requirement                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Services  | Data, Query, Index, Search                                                                                                                  |
| Storage   | Magma bucket storage (8.0 default)                                                                                                          |
| Buckets   | `otel` for telemetry (`CBT_COUCHBASE_BUCKET`, scope `default`) and `cbt_meta` for app metadata (`CBT_METADATA_BUCKET`, scope `app`, 256 MB) |
| RAM       | Plan data, index, and search quotas; dev compose uses 2 GB / 512 MB / 512 MB                                                                |
| TLS       | Recommended in production; use `couchbases://` and provide the CA with `CBT_COUCHBASE_CA_CERT_PATH`                                         |

No other database is needed: teams, users, roles, memberships, audit logs,
sessions, dashboards, saved searches, alerts, and connections live in
`cbt_meta`; the API does not start without it. See
[role-based access control](../administer/rbac.md) for application roles, team
memberships, and audit logging.

## Users

`ingest setup --create-users` creates four users with these roles:

| User variable                | Roles                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_COUCHBASE_QUERY_USER`   | `query_select[otel]`, `query_system_catalog`, `fts_searcher[otel]`                                                                      |
| `CBT_COUCHBASE_INGEST_USER`  | `data_writer[otel:default]`, `data_reader[otel:default]`                                                                                |
| `CBT_COUCHBASE_MONITOR_USER` | `ro_admin` (optional; cluster page Infrastructure and Status tabs)                                                                      |
| `CBT_METADATA_USER`          | `data_reader`, `data_writer`, `query_select`, `query_insert`, `query_update`, `query_delete` on `cbt_meta`, plus `query_system_catalog` |

## First-time setup

With admin credentials and network access to the cluster, set the variables
below in the shell or an env file kept out of Git, and run setup once:

```bash
yarn workspace @couchbase-traces/ingest build
yarn workspace @couchbase-traces/ingest setup --create-bucket --create-users \
  --bucket-ram-mb 2048
```

Setup reads `CBT_COUCHBASE_CONNSTR`, `CBT_COUCHBASE_ADMIN_USER`,
`CBT_COUCHBASE_ADMIN_PASSWORD`, the user variables above with their passwords,
and `CBT_METADATA_*`. Or run `docker/couchbase/init.sh` inside the ingest image
against your cluster (the compose `couchbase-init` service does this).

Other flags: `--dry-run` prints the plan without connecting, `--skip-search`
skips search indexes, `--recreate-drifted` rebuilds indexes whose definition
changed, `--index-replicas N` sets index replicas (default
`CBT_COUCHBASE_INDEX_REPLICAS`, else 0), `--wait-timeout-s N` bounds the index
build wait, and `--no-metadata` skips `cbt_meta`.

To record fast queries in `system:completed_requests`, set
`CBT_COUCHBASE_COMPLETED_THRESHOLD_MS` (for example `0`) and optionally
`CBT_COUCHBASE_COMPLETED_LIMIT`; setup applies them cluster wide and needs Full
Admin or Cluster Admin for that step (without it, a warning). Logging every
request costs Query memory; see
[bring your own Couchbase](./bring-your-own-couchbase.md#completed-requests-log-settings).

Setup is idempotent: an existing bucket, collection, index, or user reports
`exists` or `updated`. Right after cluster initialization the data service can
briefly reject the new admin password; setup retries authentication failures for
up to 60 seconds before it exits with code 3. The other exit codes are listed in
[troubleshooting](../troubleshooting.md#couchbase-init-fails-or-never-finishes).

## Sizing

- **GSI and primary indexes** on each telemetry collection serve SQL++ search
  and charts; [the index reference](../reference/indexes.md) lists them.
- **Search indexes** (`fts_otel_logs`, `fts_otel_traces`) on log and trace
  bodies; they build in the background after setup.
- **Ingest** is CPU and network bound; size it separately from query nodes when
  traffic is high.

## Run the product stack

Fill `.env` from `.env.example`, then:

```bash
docker compose up -d
```

Compose points `DEFAULT_CONNECTIONS` at the query user. For a cluster outside
compose, use the override from [the Capella guide](./couchbase-capella.md)
(`docker-compose.capella.yml`); it works for any external cluster. On
Kubernetes, install the Helm chart with `setup.enabled=true`,
`setup.createBucket=true`, and `setup.createUsers=true` (see
[Kubernetes (Helm chart)](./kubernetes-helm.md)). All settings are in
[environment variables](./environment-variables.md).
