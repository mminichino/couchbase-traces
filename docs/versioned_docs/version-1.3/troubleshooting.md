---
title: 'Troubleshooting'
description:
  'Diagnose startup failures, missing data, authentication errors and collector
  connectivity problems.'
sidebar_position: 4
---

# Troubleshooting

Start with the logs. With Docker Compose, run `docker compose ps -a` to see
which service is unhealthy or has exited, then `docker compose logs <service>`
for that service. The services are `couchbase`, `couchbase-init`, `ingest`,
`otel-collector`, `app` and `reporter`. On Kubernetes, use
`kubectl logs deploy/<name>-app` (also `-ingest`, `-reporter` and
`-otel-collector`) and, for the setup job, `kubectl logs job/<name>-setup`.
`<name>` is the release name, with `-couchbase-traces` appended unless the
release name already contains `couchbase-traces`.

## Health checks

| Service          | Check                                                         | Healthy                                                  |
| ---------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| `app`            | `curl http://localhost:8080/api/health`                       | HTTP 200 with `"data": "OK"` and the version             |
| `app`            | `curl http://localhost:8080/api/ready`                        | HTTP 200. HTTP 503 means the metadata store is not ready |
| `ingest`         | `GET /health` with `Authorization: Bearer <CBT_INGEST_TOKEN>` | HTTP 200 `{"status":"ok"}`                               |
| `otel-collector` | `curl http://localhost:13133/`                                | HTTP 200                                                 |
| `reporter`       | `GET /health` on port `4340`                                  | HTTP 200                                                 |
| `couchbase`      | `curl http://localhost:8091/ui/index.html`                    | HTTP 200                                                 |

Ingest is not published to the host in the default Compose file, so rely on the
health status that `docker compose ps` shows for it.

## The stack does not start

### Compose stops with `set ... in .env`

Compose refuses to start when a required variable is empty, for example
`set CBT_INGEST_TOKEN in .env`. There is no tracked `.env`. Run
`scripts/dev-env-init.sh` to create one with generated secrets. If you already
have a `.env`, the script leaves it alone: add the missing variable by hand, or
compare it with `.env.example`.

### `CBT_INGEST_TOKEN must be at least 32 characters`

The ingest service rejects a short token and exits. Generate one with
`openssl rand -hex 24` and set the same value for `CBT_INGEST_TOKEN` on the
collector, the app and ingest. The reporter exits with
`CBT_REPORTER_TOKEN is required to start the reporter` when its token is empty.

### `couchbase-init` fails or never finishes

`couchbase-init` initializes the cluster, creates buckets, users, collections
and indexes, and exits with 0. Read its log with
`docker compose logs couchbase-init`. Setup exit codes are:

| Code | Meaning                                                                                 |
| ---- | --------------------------------------------------------------------------------------- |
| `1`  | Invalid or missing configuration, for example an unset user or password variable        |
| `2`  | A bucket is missing                                                                     |
| `3`  | Authentication failed or the credential lacks permission                                |
| `4`  | An index build timed out (`index build timed out`). Raise `--wait-timeout-s` and re-run |
| `5`  | Anything else                                                                           |

Other causes:

- `CBT_COUCHBASE_RAM_MB (...) must exceed CBT_METADATA_RAM_MB (...) by at least 100`:
  the metadata bucket is carved out of the data quota. Raise
  `CBT_COUCHBASE_RAM_MB` or lower `CBT_METADATA_RAM_MB`.
- The init script waits up to `CBT_COUCHBASE_INIT_WAIT_SECONDS` (300 by default)
  for the Couchbase UI on port 8091. A slow machine can exceed it. Check that
  Docker has enough memory (see [Docker memory](#docker-memory)).
- Right after cluster initialization the data service can briefly reject the
  admin credentials. Setup logs
  `Couchbase data service has not accepted the admin credentials yet; retrying`
  and gives up after 60 seconds with exit code 3.
- Passwords in `.env` changed after the first start. The Couchbase data in
  `.volumes/couchbase` still holds the old credentials. Restore the old values,
  or erase the volume as described in the
  [quick start](./getting-started/quick-start.md#stop-and-reset).

### `CBT_MASTER_KEY is not set`

A production start without a master key fails with
`CBT_MASTER_KEY is not set. Production refuses to store connection, webhook and SSO secrets in plain text.`
Set `CBT_MASTER_KEY` to 32 bytes: 64 hex characters (`openssl rand -hex 32`) or
standard base64 (`openssl rand -base64 32`). The other key errors are
`CBT_MASTER_KEY must decode to 32 bytes, got N` and
`CBT_MASTER_KEY must be standard base64 or 64 hex characters`. For a throwaway
evaluation you can set `CBT_ALLOW_PLAINTEXT_SECRETS=true` instead. See
[secrets at rest](./deploy/bring-your-own-couchbase.md#secrets-at-rest).

If you change the key on an existing installation, the stored connection and
webhook secrets can no longer be decrypted and must be entered again.

### `CBT_METADATA_USER is required`

The app needs `CBT_METADATA_CONNSTR` (or `CBT_COUCHBASE_CONNSTR`),
`CBT_METADATA_USER` and `CBT_METADATA_PASSWORD`, and exits with a message that
names the missing one. See
[app metadata settings](./deploy/bring-your-own-couchbase.md#app-metadata-settings).

### `Metadata schema version N is newer than this release supports`

The `cbt_meta` bucket was written by a newer release, and an older image will
not start against it. Deploy the newer release, or restore a `cbt_meta` backup
from the older one. See [upgrading](./deploy/upgrading.md).

## The app is up but not ready

`/ready` returns HTTP 503 with a `metadata` object until the metadata store is
usable. The `state` field is one of:

| State          | Meaning                                                               | What to do                                                                                                      |
| -------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `connecting`   | The app has not connected to the metadata cluster yet                 | Check `CBT_METADATA_CONNSTR`, DNS and the firewall. The log says `Metadata cluster connection failed, retrying` |
| `provisioning` | Collections or indexes are missing (`missing ...` in the detail)      | Run setup, or set `CBT_METADATA_AUTO_PROVISION=true`                                                            |
| `indexing`     | An index exists but is still building (`building index ...`)          | Wait. The app re-checks every 5 seconds and logs `Metadata keyspace not ready`                                  |
| `degraded`     | A check failed, for example a transaction probe or a permission error | Read the `Metadata store degraded` log line. The `CBT_METADATA_USER` roles may be incomplete                    |
| `ready`        | Normal. The log says `Metadata store ready`                           | None                                                                                                            |

The metadata user needs `data_reader`, `data_writer`, `query_select`,
`query_insert`, `query_update` and `query_delete` on `cbt_meta`, plus
`query_system_catalog`. After an upgrade, a missing collection or index from the
new release keeps the app in `provisioning` until setup creates it; see
[upgrading](./deploy/upgrading.md).

## Sign-in and keys

### Cannot sign up

Only the first sign-up works. After a team exists, the sign-up route answers
`409 teamAlreadyExists`. Ask an admin for an invitation. Passwords must be 12 to
72 characters with an uppercase letter, a lowercase letter, a number and a
special character from `!@#$%^&*(),.?":{}|<>;-+=`.

### `Too many authentication attempts, please try again later.`

Password login and sign-up are rate limited per client IP, and the API answers
HTTP 429. Wait for the window to pass, or tune `CBT_AUTH_RATE_LIMIT_MAX` and
`CBT_AUTH_RATE_LIMIT_WINDOW_MS`. Behind a proxy, every user can share one IP, so
check that the proxy forwards the client address.

### Signed out after every restart, or between replicas

Set `EXPRESS_SESSION_SECRET` to one stable random value
(`openssl rand -hex 32`). Without a safe value each process generates its own
secret, so sessions end on restart and replicas cannot share them.

### Telemetry is rejected with 401

When collector authentication is enforced, the collector checks the
`Authorization` header against the team ingestion API keys. Copy the current key
from **Team settings**, **API & Agents**. The header value can be the bare key
or `Bearer <key>`. A Datadog agent sends the key in `DD_API_KEY`.

If the collector accepts data but ingest rejects it, ingest answers
`401 unauthorized` and the collector logs export failures. The collector and the
ingest service must use the same `CBT_INGEST_TOKEN`; ingest also counts rejected
and expired records in the `cbt_ingest_records_total` metric.

### Data API and external API return 401 or 403

Send the key as `Authorization: Bearer <key>`. Organization keys (`cbt_org_...`)
are bound to their team and reject a different `X-CBT-Team` header with
`403 security_exception`. Check the privileges the key's owner or role holds.
See [Data API](./ingest/data-api.md) and
[role-based access control](./administer/rbac.md).

## No data in the UI

Work down this list; each step rules out one stage of the pipeline.

1. **Time range.** The default range may not include your events. Widen it.
2. **Source.** Check that the page uses the right source and that the source
   still points at an existing collection (**Team settings**, **Data**).
3. **Retention.** Ingest sets each document to expire at its event time plus the
   retention period (`CBT_LOGS_TTL` and the other `CBT_*_TTL` variables, 720
   hours by default) and skips records that are already past it. Events with old
   timestamps are not stored.
4. **Collector.** `docker compose logs otel-collector` should show no export
   errors. The health endpoint on port `13133` must answer.
5. **Ingest.** `docker compose logs ingest` should show writes, not Couchbase
   errors. Requests above `CBT_INGEST_MAX_INFLIGHT_REQUESTS` (64 by default) get
   `503 too many requests` with a `Retry-After` header.
6. **Couchbase.** Open the Couchbase UI and check that documents are arriving in
   `otel` > `default` > `otel_logs`. If they are there but the UI shows nothing,
   the problem is on the query side: check the connection's credentials and the
   state of the indexes.
7. **Search results are missing but SQL filters work.** The Search indexes
   (`fts_otel_logs`, `fts_otel_traces`) may still be building. Check them in the
   Couchbase UI under Search.
8. **Row-level security.** A custom role with a row filter can hide rows.
   Compare what a superuser sees. See
   [row-level and field-level security](./administer/rbac.md#row-level-and-field-level-security).

## Index build state

The telemetry indexes are created by setup, and the app verifies the metadata
indexes at startup. If queries are slow or fail while an index is building, wait
for the build. Check progress in the Couchbase UI under **Indexes**, or with
`SELECT name, state FROM system:indexes` in the query workbench. Setup waits for
builds up to `--wait-timeout-s` (the chart's `setup.waitTimeoutSeconds`, 900 by
default) and exits with code 4 if they are not done. Re-running setup is safe.
The index list is in [indexes](./reference/indexes.md).

## Collector connectivity

- **Wrong port or protocol.** Port `4317` is gRPC and `4318` is HTTP. An HTTP
  client pointed at `4317`, or a gRPC client pointed at `4318`, fails. OTLP/HTTP
  paths are `/v1/logs`, `/v1/traces` and `/v1/metrics`.
- **Not reachable from outside.** In Compose, ports `4317`, `4318`, `24225`,
  `13133` and `8888` are published. On Kubernetes the collector Service is
  `ClusterIP` by default; set `otelCollector.service.type` to `LoadBalancer` or
  `NodePort`. The chart's Ingress only routes to the app service.
- **The collector gets its configuration from the app.** In OpAMP mode the
  collector reads its pipelines from the OpAMP server in the `app` container
  (`OPAMP_SERVER_URL`, `http://app:4320` in Compose). If `app` is down or the
  URL is wrong, the collector cannot receive its configuration. Check that `app`
  runs and that the collector can resolve it.
- **Datadog agents.** The receiver on `8126` is off unless the app process has
  `ENABLE_DATADOG_RECEIVER=true`. See
  [Datadog ingestion](./ingest/datadog-statsd.md#enable-the-receiver).

## Couchbase connection errors

- **Capella.** Add the deployment host's IP to the cluster's allowed IPs, use
  the `couchbases://` connection string, and use database credentials rather
  than organization credentials. See [Capella](./deploy/couchbase-capella.md).
- **TLS or private CA.** Provide the CA with `CBT_COUCHBASE_CA_CERT_PATH` (and
  `CBT_METADATA_CA_CERT_PATH` if the metadata cluster differs). On Kubernetes
  set `couchbase.tls.caSecretName`.
- **Cluster page shows an error.** The Infrastructure and Status tabs call the
  Couchbase management API. Failures are reported as `Timed out`,
  `Connection refused`, `Could not resolve host` or `TLS verification failed`.
  The optional monitor user (`CBT_COUCHBASE_MONITOR_USER`, role `ro_admin`) is
  used for these calls.
- **Queries time out.** The default query timeout is 60 seconds
  (`CBT_COUCHBASE_DEFAULT_TIMEOUT_MS`), capped by
  `CBT_COUCHBASE_MAX_TIMEOUT_MS`. See
  [Couchbase connection settings](./deploy/bring-your-own-couchbase.md#couchbase-connection-settings).

## Docker memory

Couchbase needs headroom. The Compose stack sets a 2 GB data quota, 512 MB for
the index service and 512 MB for the search service, before the other services.
Give Docker at least 6 GB.

- A container that exits with code 137 was killed, usually by the kernel for
  lack of memory. Increase Docker Desktop's memory limit and start again.
- The all-in-one image exits at startup with
  `ERROR: Couchbase Traces all-in-one needs at least 4 GB of container memory`.
  Run it with `--memory=4g` or more.
- The service quotas are set when the cluster is first initialized. Change
  `CBT_COUCHBASE_RAM_MB`, `CBT_COUCHBASE_INDEX_RAM_MB` and
  `CBT_COUCHBASE_SEARCH_RAM_MB` in `.env` before the first start, or erase the
  volume to apply new values.

## PDF and PNG exports fail

The reporter runs Chromium with its own sandbox, which needs user namespaces.
Where the container runtime's default seccomp profile blocks that, renders fail.
On Kubernetes, install the profile from
`packages/reporter/security/seccomp.json` on each node and set
`reporter.securityContext.seccompProfile` as described in the comments of the
chart's `values.yaml`. In Compose the reporter needs the `shm_size: 256m` the
file already sets. Also check that `CBT_REPORTER_TOKEN` is identical on the app
and the reporter. See [reporting](./use/reporting.md).

## Alerts do not send

- Alerts are evaluated by the alert task (`cbt task check-alerts`) in the `app`
  container. The container stops all its processes when one fails, so a restart
  loop on `app` can come from the alert task. Read the `ALERT-TASK` lines in the
  log.
- If you set `WEBHOOK_HOSTNAME_ALLOWLIST`, a webhook can only target the listed
  hostnames. Webhooks to private or loopback addresses, and to the Couchbase
  endpoints in your connection strings, are always blocked.
- See
  [alert webhook template variables](./use/alert-webhook-template-variables.md).
