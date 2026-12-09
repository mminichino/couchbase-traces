---
title: "Environment variables"
description: "Every CBT_* environment variable the stack reads."
sidebar_position: 10
---
# Environment variable reference

Every `CBT_*` variable that code reads is listed here; `make ci-lint` runs
`scripts/ci/check-env-docs.mjs`, which fails when one is missing. The
[Couchbase connection](./bring-your-own-couchbase.md#couchbase-connection-settings),
[App metadata](./bring-your-own-couchbase.md#app-metadata-settings), [Ingest](./bring-your-own-couchbase.md#ingest-settings),
[Completed-requests log](./bring-your-own-couchbase.md#completed-requests-log-settings) and
[Self-telemetry](./bring-your-own-couchbase.md#self-telemetry-settings) tables above cover their own
variables. Non-`CBT_` variables the deployment also reads are `FRONTEND_URL`
(public UI URL), `EXPRESS_SESSION_SECRET` (session signing secret),
`DEFAULT_CONNECTIONS` and `DEFAULT_SOURCES` (seed connections and sources), and
`TOKEN_ENCRYPTION_KEY` (alias of `CBT_MASTER_KEY`). Durations marked `ms` are
milliseconds. A value that is not a positive integer falls back to the default
unless a row says otherwise.

## Secrets, authentication and RBAC

| Variable                        | Default                 | Purpose                                                                                                                                                                                                                                   |
| ------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_MASTER_KEY`                | unset                   | 32-byte key (64 hex characters or standard base64) that encrypts stored secrets with AES-256-GCM. Alias `TOKEN_ENCRYPTION_KEY`. Required in production unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`. See [Secrets at rest](./bring-your-own-couchbase.md#secrets-at-rest) |
| `CBT_ALLOW_PLAINTEXT_SECRETS`   | `false`                 | `true` lets a production process start without a master key and stores secrets unencrypted. Evaluation only                                                                                                                               |
| `CBT_RBAC_EPOCH_POLL_MS`        | `1000`                  | How often a replica reads the shared privilege epoch, in ms (100 to 60000). Bounds how long a revoked privilege lives on another replica                                                                                                  |
| `CBT_RBAC_CACHE_TTL_MS`         | `5000`                  | How long resolved privileges are cached per user, in ms. `0` disables the cache, so a role change applies at once at the cost of more metadata reads                                                                                      |
| `CBT_AUTH_RATE_LIMIT_MAX`       | `30` (`500` in test/CI) | Failed password attempts allowed per window, per client address and per account, on login and Data API Basic password auth                                                                                                                |
| `CBT_AUTH_RATE_LIMIT_WINDOW_MS` | `60000`                 | Window for `CBT_AUTH_RATE_LIMIT_MAX`, in ms. Values below `1000` are ignored                                                                                                                                                              |
| `CBT_LOCAL_LOGIN`               | `all`                   | `all` allows email and password login for everyone; `superusers` restricts it to superusers so other users sign in through SSO                                                                                                            |
| `CBT_AUDIT_RETENTION_DAYS`      | `90`                    | Days an audit log entry is kept. Any positive number; anything else keeps the default                                                                                                                                                     |

## Server, URLs and scheduling

| Variable                                                            | Default                                                     | Purpose                                                                                                                                                                                                                              |
| ------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CBT_API_PORT`                                                      | `8000` (image entrypoints)                                  | Port the API listens on. The UI server proxies `/api` to it                                                                                                                                                                          |
| `CBT_APP_PORT`                                                      | `8080` (image entrypoints)                                  | Port the UI listens on                                                                                                                                                                                                               |
| `CBT_APP_URL`                                                       | `http://localhost` (image entrypoints)                      | Scheme and host of the UI, without the port. With `CBT_APP_PORT` it forms `FRONTEND_URL` when that is unset, and feeds the CSRF origin check                                                                                         |
| `CBT_APP_LISTEN_HOSTNAME`                                           | `0.0.0.0`                                                   | Address the UI server binds to                                                                                                                                                                                                       |
| `CBT_OPAMP_PORT`                                                    | `4320`                                                      | Port of the OpAMP server the collector connects to                                                                                                                                                                                   |
| `CBT_LOG_LEVEL`                                                     | `info` (API), `error` (all-in-one entrypoint)               | Log level for the API and the collector (`debug`, `info`, `warn`, `error`)                                                                                                                                                           |
| `CBT_ALERT_SCHEDULER_LEASE`                                         | `true`                                                      | Take a lease so one replica runs the alert scheduler at a time. `false` makes every replica schedule alerts                                                                                                                          |
| `CBT_ALERT_TICK_MS`                                                 | `60000`                                                     | Interval between scheduled alert runs, in ms. The lease lasts twice this                                                                                                                                                             |
| `CBT_DEFAULT_SOURCES_PRESET`                                        | unset (`couchbase` in the image entrypoints)                | `couchbase` seeds Logs, Traces, Sessions and Metrics sources for a team's first Couchbase connection. Ignored when `DEFAULT_SOURCES` is set                                                                                          |
| `CBT_COUCHBASE_BUCKET`                                              | `otel`                                                      | Telemetry bucket named by the seeded sources                                                                                                                                                                                         |
| `CBT_COUCHBASE_SCOPE`                                               | `default`                                                   | Telemetry scope named by the seeded sources                                                                                                                                                                                          |
| `CBT_COUCHBASE_QUERY_USER` / `CBT_COUCHBASE_QUERY_PASSWORD`         | `cbt_query` / unset                                         | Query user that setup creates and the default connection uses. The Data API also treats a connection logging in as this user (or any name ending `_query`) as read-only and writes through the Data API key-value credential instead |
| `CBT_COUCHBASE_MONITOR_USER` / `CBT_COUCHBASE_MONITOR_PASSWORD`     | unset (`cbt_monitor` in the all-in-one entrypoint)          | Read-only admin (`ro_admin`) user for cluster monitoring. Ingest setup with `--create-users` creates it along with the query and ingest users and fails when a name or password is missing. Skipped on Capella                       |
| `CBT_COUCHBASE_PROVISION_USER` / `CBT_COUCHBASE_PROVISION_PASSWORD` | `CBT_COUCHBASE_ADMIN_USER` / `CBT_COUCHBASE_ADMIN_PASSWORD` | Credential that creates collections and indexes for **New source** in file upload and Data API auto-create. Needs collection management and `query_manage_index` on the bucket                                                       |

## Data API

The Data API listens on its own port. See [data-api.md](../ingest/data-api.md).

| Variable                                            | Default                                                                                     | Purpose                                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `CBT_DATA_API_ENABLED`                              | `true`                                                                                      | `false` stops the Data API listener                                                                                    |
| `CBT_DATA_API_PORT`                                 | `4330`                                                                                      | Listen port                                                                                                            |
| `CBT_DATA_API_PASSWORD_AUTH`                        | `true`                                                                                      | `false` disables Basic auth with an email and password; API keys still work. Failed password attempts are rate limited |
| `CBT_DATA_API_CONCURRENCY`                          | `128`                                                                                       | Concurrent key-value mutations per bulk request                                                                        |
| `CBT_DATA_API_MAX_BODY_BYTES`                       | `104857600` (100 MiB)                                                                       | Largest uncompressed `_bulk` request body                                                                              |
| `CBT_DATA_API_MAX_REQUEST_BYTES`                    | `104857600` (100 MiB)                                                                       | Alias of `CBT_DATA_API_MAX_BODY_BYTES`                                                                                 |
| `CBT_DATA_API_MAX_DOC_BYTES`                        | `20971520` (20 MiB)                                                                         | Largest single document, in UTF-8 bytes. Also bounds a line in a file upload                                           |
| `CBT_DATA_API_BATCH_SIZE`                           | `500`                                                                                       | Default page size of `_update_by_query` and `_delete_by_query`                                                         |
| `CBT_DATA_API_MAX_BY_QUERY_DOCS`                    | `100000`                                                                                    | Most documents one by-query call may change                                                                            |
| `CBT_DATA_API_KV_TIMEOUT_MS`                        | `10000`                                                                                     | Key-value operation timeout, in ms                                                                                     |
| `CBT_DATA_API_QUERY_TIMEOUT_MS`                     | `30000`                                                                                     | SQL++ timeout, in ms                                                                                                   |
| `CBT_DATA_API_RATE_LIMIT_MAX`                       | `6000`                                                                                      | Requests per minute per principal or API key                                                                           |
| `CBT_DATA_API_DEFAULT_TIMESTAMP_FIELD`              | `@timestamp`                                                                                | Timestamp field set on auto-created Log sources                                                                        |
| `CBT_DATA_API_AUTO_CREATE`                          | `false`                                                                                     | `true` lets a write to a missing alias create the collection and a Log source (needs `manage`)                         |
| `CBT_DATA_API_AUTO_CREATE_SOURCES`                  | `false`                                                                                     | Alias of `CBT_DATA_API_AUTO_CREATE`                                                                                    |
| `CBT_DATA_API_KV_USER` / `CBT_DATA_API_KV_PASSWORD` | `CBT_COUCHBASE_INGEST_USER` / `CBT_COUCHBASE_INGEST_PASSWORD`, then `CBT_COUCHBASE_ADMIN_*` | Credential used for Data API key-value writes when the connection's query user cannot write                            |

## File upload

Chunks are staged in Couchbase by default, so replicas share them. See
[File uploads with more than one API replica](./multiple-replicas.md#file-uploads-with-more-than-one-api-replica)
and [file-upload.md](../ingest/file-upload.md).

| Variable                          | Default                     | Purpose                                                                              |
| --------------------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| `CBT_UPLOAD_MAX_BYTES`            | `104857600` (100 MB)        | Largest upload, in bytes. Values above `1073741824` (1 GB) are capped                |
| `CBT_UPLOAD_STAGING`              | `couchbase`                 | `couchbase` stages chunks and error CSVs in `upload_chunks`; `local` uses the disk   |
| `CBT_UPLOAD_CHUNK_MAX_BYTES`      | `8388608` (8 MiB)           | Largest chunk a client may send (max 16 MiB). Clients read it from `/uploads/config` |
| `CBT_UPLOAD_TEMP_DIR`             | `<os.tmpdir()>/cbt-uploads` | Directory for `local` staging only                                                   |
| `CBT_UPLOAD_ABANDONED_TTL_MS`     | `86400000` (24 hours)       | Age after which an uncommitted upload session is swept                               |
| `CBT_UPLOAD_BATCH_SIZE`           | `500` (max `5000`)          | Documents per key-value batch                                                        |
| `CBT_UPLOAD_WRITER_CONCURRENCY`   | `64` (max `256`)            | Concurrent key-value writes per import job                                           |
| `CBT_UPLOAD_KV_TIMEOUT_MS`        | `10000` (max `60000`)       | Per-document write timeout, in ms                                                    |
| `CBT_UPLOAD_PROVISION_TIMEOUT_MS` | `60000` (max `300000`)      | Total wait for a new collection and its timestamp index to become usable, in ms      |
| `CBT_UPLOAD_PROVISION_POLL_MS`    | `250` (max `5000`)          | Poll interval while waiting for that, in ms                                          |

## Reporting and export

Scheduled and on-demand exports and PDF/PNG reports. Values above a stated
maximum are capped at it.

| Variable                        | Default                                               | Purpose                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_REPORT_RETENTION_DAYS`     | `7` (max `365`)                                       | Days a finished report or export is kept                                                                                                              |
| `CBT_EXPORT_MAX_ROWS`           | `1000000`                                             | Most rows one export may contain                                                                                                                      |
| `CBT_EXPORT_SYNC_MAX_ROWS`      | `10000` (capped at `CBT_EXPORT_MAX_ROWS`)             | Largest export returned in the request. Larger ones run as background jobs                                                                            |
| `CBT_EXPORT_MAX_BYTES`          | `104857600` (100 MiB)                                 | Largest export file, in bytes                                                                                                                         |
| `CBT_CSV_ESCAPE_FORMULAS`       | `true`                                                | Prefix cells that start with `=`, `+`, `-` or `@` so spreadsheets do not run them. `false`, `0` or `no` turns it off                                  |
| `CBT_REPORT_RUNNER_CONCURRENCY` | `2` (max `16`)                                        | Report jobs one API process runs at a time                                                                                                            |
| `CBT_REPORT_CHUNK_MAX_BYTES`    | `8388608` (8 MiB, max 10 MiB)                         | Size of one stored result chunk. Shared by the API and the reporter                                                                                   |
| `CBT_RENDER_TOKEN_TTL_SECONDS`  | `120` (max `300`)                                     | Lifetime of the single-use token that lets the reporter's browser open a dashboard, in seconds                                                        |
| `CBT_REPORT_RENDER_TIMEOUT_MS`  | `120000` (max `600000`)                               | Time one render may take, in ms. Shared by the API and the reporter                                                                                   |
| `CBT_REPORT_RENDER_STALE_MS`    | `150000` at the default render timeout (max `600000`) | Age after which a render with no heartbeat is treated as lost and retried. Defaults to the render timeout plus 30 seconds, between 45 and 180 seconds |
| `CBT_REPORTER_TOKEN`            | unset                                                 | Shared secret between the API and the reporter workers: set the same value on both. The reporter refuses to start without it                          |

## Reporter worker

The Chromium reporting worker (`couchbase-traces-reporter` image).

| Variable                             | Default                            | Purpose                                                                |
| ------------------------------------ | ---------------------------------- | ---------------------------------------------------------------------- |
| `CBT_REPORTER_API_URL`               | `http://127.0.0.1:8000`            | API base URL the worker polls for jobs. Must be `http` or `https`      |
| `CBT_REPORTER_APP_URL`               | `http://127.0.0.1:8080`            | UI base URL the worker's browser opens. Must be `http` or `https`      |
| `CBT_REPORTER_WORKER_ID`             | `reporter-<hostname>-<random hex>` | Name the worker reports under. Set it for stable names across restarts |
| `CBT_REPORTER_PORT`                  | `4340` (max `65535`)               | Health endpoint port                                                   |
| `CBT_REPORTER_CONCURRENCY`           | `2` (max `8`)                      | Concurrent render contexts per worker                                  |
| `CBT_REPORTER_RECYCLE_AFTER`         | `25` (max `500`)                   | Renders before the browser is restarted, to bound memory               |
| `CBT_REPORTER_POLL_INTERVAL_MS`      | `1500` (max `60000`)               | Delay between job polls, in ms                                         |
| `CBT_REPORTER_HEARTBEAT_INTERVAL_MS` | `10000` (max `60000`)              | Heartbeat interval for a running render, in ms                         |
| `CBT_REPORTER_SHUTDOWN_GRACE_MS`     | `25000` (max `120000`)             | Time a stopping worker waits for running renders, in ms                |
| `CBT_CHROMIUM_EXECUTABLE_PATH`       | unset (the bundled Chromium)       | Path of a Chromium binary to use instead                               |

### Sandbox profiles

The worker starts Chromium with its own sandbox on, and it never passes
`--no-sandbox`. That sandbox builds user, PID and network namespaces and chroots
into an empty directory, which Docker's default seccomp profile only allows with
`CAP_SYS_ADMIN`. The reporter drops every capability, so use the profile in
`packages/reporter/security/` instead of adding capabilities:

```bash
docker run --security-opt seccomp=packages/reporter/security/seccomp.json \
  --security-opt no-new-privileges --cap-drop ALL \
  --read-only --tmpfs /tmp --shm-size 256m -e HOME=/tmp \
  ghcr.io/mminichino/couchbase-traces-reporter:X.Y.Z
```

`seccomp.json` is Docker's default profile with the capability-gated and
`ptrace` entries removed, and `clone`, `chroot`, `unshare` and `setns` allowed
without a capability. Each added entry carries a `comment` saying why.

On a host with AppArmor, load `apparmor-cbt-reporter` and add
`--security-opt apparmor=cbt-reporter`:

```bash
sudo apparmor_parser -r -W packages/reporter/security/apparmor-cbt-reporter
```

On Kubernetes the chart sets `seccompProfile.type: RuntimeDefault`. If your
runtime's default blocks Chromium's sandbox, put `seccomp.json` under the
kubelet's seccomp directory on each node and set
`reporter.securityContext.seccompProfile` to `type: Localhost` with the
profile's path. CI runs `scripts/ci/check-reporter-sandbox.sh`, which starts the
image under these options, waits for `/ready` and renders a PDF.

## Single sign-on

See [oidc.md](../administer/sso/oidc.md).

| Variable                                | Default                | Purpose                                                                                                               |
| --------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `CBT_SSO_PUBLIC_BASE_URL`               | unset (`FRONTEND_URL`) | Public base URL used to build SSO callback and SAML ACS URLs, when it differs from `FRONTEND_URL`                     |
| `CBT_SSO_ALLOW_INTERNAL_IDP`            | `false`                | `true` lets IdP URLs use plain `http` and resolve to private or internal addresses. Leave `false` outside development |
| `CBT_SAML_METADATA_REFRESH_INTERVAL_MS` | `21600000` (6 hours)   | How often SAML IdP metadata fetched by URL is refreshed, in ms. Values below `60000` are ignored                      |
| `CBT_LOCAL_LOGIN`                       | `all`                  | See [Secrets, authentication and RBAC](#secrets-authentication-and-rbac)                                              |

## Retention (TTL)

Documents written by ingest expire after the signal's TTL. Setup also applies it
as the collection's maximum expiry. A value is a Go-style duration (`720h`,
`90m`, `1h30m`) or whole days (`30d`); anything else stops ingest or setup with
an error naming the variable. The Helm chart sets these from `ingest.ttl.*`.

| Variable                       | Default                                               | Purpose                                                       |
| ------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------- |
| `CBT_LOGS_TTL`                 | `CBT_OTEL_EXPORTER_TABLES_TTL`, else `720h` (30 days) | Retention of log documents                                    |
| `CBT_TRACES_TTL`               | same                                                  | Retention of span documents                                   |
| `CBT_METRICS_TTL`              | same                                                  | Retention of metric documents                                 |
| `CBT_SESSIONS_TTL`             | same                                                  | Retention of session replay documents                         |
| `CBT_OTEL_EXPORTER_TABLES_TTL` | `720h`                                                | Fallback TTL for every signal that has no variable of its own |

## Collector and ingest endpoint

| Variable                             | Default      | Purpose                                                                                                                                             |
| ------------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_INGEST_ENDPOINT`                | unset        | Base URL of the ingest service, used by the collector's exporter and by the OpAMP configuration the API sends it. Compose sets `http://ingest:4320` |
| `CBT_OTEL_BATCH_SEND_BATCH_SIZE`     | `10000`      | Collector batch processor `send_batch_size`: items that trigger a send                                                                              |
| `CBT_OTEL_BATCH_SEND_BATCH_MAX_SIZE` | `0` (no cap) | Collector batch `send_batch_max_size`: largest batch. Keep it at or above the batch size or `0`                                                     |
| `CBT_OTEL_BATCH_TIMEOUT`             | `5s`         | Collector batch `timeout`: longest wait before a partial batch is sent                                                                              |

## Cluster setup (ingest setup and Compose initialisation)

Read by `ingest setup` and by the Compose `couchbase` init container. The Helm
chart runs the same setup as a job.

| Variable                               | Default                                           | Purpose                                                                                                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_COUCHBASE_INDEX_REPLICAS`         | `0`                                               | Replicas for telemetry indexes. Must be a whole number                                                                                                                                                                                       |
| `CBT_METADATA_REPLICAS`                | `0`                                               | Data replicas for the `cbt_meta` bucket. Must be a whole number                                                                                                                                                                              |
| `CBT_METADATA_INDEX_REPLICAS`          | `CBT_COUCHBASE_INDEX_REPLICAS`                    | Replicas for metadata indexes. Must be a whole number                                                                                                                                                                                        |
| `CBT_METADATA_SETUP`                   | `true`                                            | `false` makes the Compose init container skip the metadata setup (`--no-metadata`)                                                                                                                                                           |
| `CBT_EXTERNAL_COUCHBASE`               | unset                                             | `true` points Compose initialisation at an existing cluster: it creates no bucket or users, only collections and indexes                                                                                                                     |
| `CBT_COUCHBASE_HOST`                   | `couchbase` (`127.0.0.1` in the all-in-one image) | Host the init script contacts                                                                                                                                                                                                                |
| `CBT_COUCHBASE_RAM_MB`                 | `2048` (Compose), `1024` (all-in-one)             | Data service quota, in MB. Must exceed `CBT_METADATA_RAM_MB` by at least 100                                                                                                                                                                 |
| `CBT_COUCHBASE_INDEX_RAM_MB`           | `512` (Compose), `256` (all-in-one)               | Index service quota, in MB                                                                                                                                                                                                                   |
| `CBT_COUCHBASE_SEARCH_RAM_MB`          | `512` (Compose), `256` (all-in-one)               | Search service quota, in MB                                                                                                                                                                                                                  |
| `CBT_COUCHBASE_INIT_WAIT_SECONDS`      | `300`                                             | How long init waits for Couchbase to answer, in seconds                                                                                                                                                                                      |
| `CBT_COUCHBASE_REBALANCE_WAIT_SECONDS` | `CBT_COUCHBASE_INIT_WAIT_SECONDS`                 | How long init waits for the rebalance to finish, in seconds                                                                                                                                                                                  |
| `CBT_COUCHBASE_REBALANCE_POLL_SECONDS` | `2`                                               | Rebalance status poll interval, in seconds                                                                                                                                                                                                   |
| `CBT_COUCHBASE_ALT_HOSTNAME`           | unset                                             | Hostname Compose initialisation registers as the node's alternate address, for clients outside the Docker network (`?network=external`). Unset skips it; it is also skipped while the management and key-value ports stay `8091` and `11210` |
| `CBT_COUCHBASE_ALT_MGMT_PORT`          | `8091`                                            | Alternate management port                                                                                                                                                                                                                    |
| `CBT_COUCHBASE_ALT_VIEW_PORT`          | `8092`                                            | Alternate view port                                                                                                                                                                                                                          |
| `CBT_COUCHBASE_ALT_QUERY_PORT`         | `8093`                                            | Alternate query port                                                                                                                                                                                                                         |
| `CBT_COUCHBASE_ALT_FTS_PORT`           | `8094`                                            | Alternate search port                                                                                                                                                                                                                        |
| `CBT_COUCHBASE_ALT_KV_PORT`            | `11210`                                           | Alternate key-value port                                                                                                                                                                                                                     |

## Docker Compose images

| Variable                  | Default                                               | Purpose                                      |
| ------------------------- | ----------------------------------------------------- | -------------------------------------------- |
| `CBT_IMAGE_REPO`          | `ghcr.io` (`.env.example`)                            | Registry that Compose pulls every image from |
| `CBT_INGEST_IMAGE_NAME`   | `mminichino/couchbase-traces-ingest` (`.env.example`) | Ingest image name; required by Compose       |
| `CBT_REPORTER_IMAGE_NAME` | `mminichino/couchbase-traces-reporter`                | Reporter image name                          |

## Self-telemetry and CLI

| Variable               | Default | Purpose                                                                                                          |
| ---------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `CBT_EXPORTER_ENABLED` | `true`  | Any value other than `true` stops the browser app from sending its own telemetry, even when `CBT_API_KEY` is set |
| `CBT_SERVICE_KEY`      | unset   | Service key the `cbt` CLI uses to upload source maps when none is passed on the command line                     |
