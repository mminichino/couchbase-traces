---
title: 'Bring your own Couchbase'
description:
  'Connect the stack to your Couchbase cluster: secrets, connection, metadata,
  ingest, and logging settings.'
sidebar_position: 5
---

# Bring your own Couchbase

If you already run Couchbase Server 8.x or Capella, deploy the API/UI container
with `CBT_METADATA_CONNSTR` (plus `CBT_METADATA_USER` / `CBT_METADATA_PASSWORD`)
and a Couchbase connection configured in the UI (or via `DEFAULT_CONNECTIONS`).
See [self-managed Couchbase](./couchbase-self-managed.md) and
[Capella](./couchbase-capella.md). The cluster needs the `cbt_meta` bucket and a
metadata user; `ingest setup` creates both on self-managed clusters (see
[app metadata settings](#app-metadata-settings)).

To get started, you can run the following image:

```bash
docker run -e CBT_METADATA_CONNSTR=couchbase://YOUR_COUCHBASE_HOST -e CBT_METADATA_USER=YOUR_USER -e CBT_METADATA_PASSWORD=YOUR_PASSWORD -e CBT_MASTER_KEY=YOUR_64_HEX_KEY -p 8080:8080 ghcr.io/mminichino/couchbase-traces:1
```

The `CBT_METADATA_*` variables point the API at the Couchbase cluster that holds
the `cbt_meta` app metadata bucket. `CBT_MASTER_KEY` is the key that encrypts
secrets stored in it; generate one once with `openssl rand -hex 32` and reuse it
on every start. Afterwards, visit http://localhost:8080 and add a Couchbase
connection.

## Secrets at rest

The API encrypts the secrets it stores in `cbt_meta` with AES-256-GCM: Couchbase
connection passwords (including monitor passwords and TLS CA certificates),
webhook secrets, OIDC client secrets and `private_key_jwt` keys, and SAML
service-provider private keys. The key comes from `CBT_MASTER_KEY`
(`TOKEN_ENCRYPTION_KEY` is accepted as an alias): 32 bytes, as 64 hex characters
or standard base64.

```bash
openssl rand -hex 32
```

- With `NODE_ENV=production` (every published image) the API and the alert task
  refuse to start without a key, unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`. That
  override stores secrets unencrypted and is for evaluation only.
- A malformed key stops the process at startup.
- Keep the key stable and backed up. Losing or changing it makes every stored
  secret unreadable: connections and webhooks must be re-entered. There is no
  online key rotation in this release.
- On every startup, when a key is set, the API re-encrypts any secret still
  stored as plain text (for example one written while no key was configured).
- The all-in-one image does not generate a key. Pass `-e CBT_MASTER_KEY=...` (or
  `CBT_ALLOW_PLAINTEXT_SECRETS=true` for a throwaway demo).

Before deploying into production, set the `EXPRESS_SESSION_SECRET` environment
variable to a random string (e.g. `openssl rand -hex 32`). Without it the API
generates one per process, which signs users out on every restart and prevents
replicas from sharing sessions. The old public default value is also replaced
with a per-process secret when authentication is enabled.

To customize the frontend URL, set the `FRONTEND_URL` environment variable to
the URL your Couchbase Traces instance is hosted on.

## Couchbase connection settings

The API runs Couchbase queries with the Couchbase Node.js SDK. These optional
environment variables tune it; each takes a positive integer.

| Variable                           | Default     | Purpose                                                    |
| ---------------------------------- | ----------- | ---------------------------------------------------------- |
| `CBT_COUCHBASE_DEFAULT_TIMEOUT_MS` | `60000`     | Query timeout when the request and source set none         |
| `CBT_COUCHBASE_MAX_TIMEOUT_MS`     | `600000`    | Upper bound for any query timeout                          |
| `CBT_COUCHBASE_CONNECT_TIMEOUT_MS` | `10000`     | Timeout for opening a cluster connection                   |
| `CBT_COUCHBASE_DNS_SRV_TIMEOUT_MS` | `2000`      | DNS SRV lookup budget when a connstr names one hostname    |
| `CBT_COUCHBASE_CLUSTER_IDLE_MS`    | `600000`    | Idle time before a cached cluster connection is closed     |
| `CBT_COUCHBASE_MAX_CLUSTERS`       | `50`        | Cluster connections kept open per API process              |
| `CBT_COUCHBASE_MAX_BUFFERED_BYTES` | `268435456` | Result size limit for formats that buffer the whole result |
| `CBT_COUCHBASE_FRAME_ROWS`         | `500`       | Rows per streamed result frame                             |

Full stacks query Couchbase through the API (SQL++).

## App metadata settings

Teams, users, sessions, saved searches, dashboards, alerts, and connections are
stored in the Couchbase bucket `cbt_meta` (scope `app`). The API refuses to
start without it. `CBT_METADATA_CONNSTR` defaults to `CBT_COUCHBASE_CONNSTR`, so
metadata and telemetry can share a cluster.

| Variable                        | Default                      | Purpose                                                                                                |
| ------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| `CBT_METADATA_CONNSTR`          | `CBT_COUCHBASE_CONNSTR`      | Cluster that holds the metadata bucket                                                                 |
| `CBT_METADATA_USER`             | (required)                   | Metadata user (`data_reader`, `data_writer`, and `query_*` on the bucket, plus `query_system_catalog`) |
| `CBT_METADATA_PASSWORD`         | (required)                   | Password for `CBT_METADATA_USER`                                                                       |
| `CBT_METADATA_BUCKET`           | `cbt_meta`                   | Metadata bucket                                                                                        |
| `CBT_METADATA_SCOPE`            | `app`                        | Metadata scope                                                                                         |
| `CBT_METADATA_RAM_MB`           | `256`                        | Bucket quota when setup creates the bucket                                                             |
| `CBT_METADATA_AUTO_PROVISION`   | `false`                      | Let the API create missing collections and indexes (needs `scope_admin` and `query_manage_index`)      |
| `CBT_METADATA_CA_CERT_PATH`     | `CBT_COUCHBASE_CA_CERT_PATH` | CA certificate for `couchbases://`                                                                     |
| `CBT_METADATA_WAN_PROFILE`      | `CBT_COUCHBASE_WAN_PROFILE`  | Use the SDK's WAN timeouts (on by default for `couchbases://`)                                         |
| `CBT_METADATA_TX_DURABILITY`    | `majority`                   | Transaction durability, `majority` or `none`                                                           |
| `CBT_METADATA_KV_TIMEOUT_MS`    | `2500`                       | Key-value operation timeout                                                                            |
| `CBT_METADATA_QUERY_TIMEOUT_MS` | `10000`                      | Metadata query timeout                                                                                 |
| `CBT_METADATA_TX_TIMEOUT_MS`    | `15000`                      | Transaction timeout                                                                                    |
| `CBT_METADATA_INDEX_WAIT_MS`    | `120000`                     | Startup wait for metadata indexes to come online                                                       |

## Ingest settings

The ingest service receives OTLP from the collector and writes it to Couchbase.
It needs `CBT_INGEST_TOKEN` (32 or more characters, shared with the collector)
and the ingest user (`CBT_COUCHBASE_INGEST_USER` /
`CBT_COUCHBASE_INGEST_PASSWORD`).

| Variable                            | Default     | Purpose                                      |
| ----------------------------------- | ----------- | -------------------------------------------- |
| `CBT_INGEST_PORT`                   | `4320`      | Listen port                                  |
| `CBT_INGEST_HOST`                   | `0.0.0.0`   | Listen address                               |
| `CBT_INGEST_MAX_BODY_BYTES`         | `16777216`  | Largest compressed request body              |
| `CBT_INGEST_MAX_DECOMPRESSED_BYTES` | `134217728` | Largest decompressed request body            |
| `CBT_INGEST_MAX_DOC_BYTES`          | `20970496`  | Largest single document                      |
| `CBT_INGEST_MAX_INFLIGHT_REQUESTS`  | `64`        | Concurrent requests before ingest sheds load |
| `CBT_INGEST_KV_CONCURRENCY`         | `256`       | Concurrent key-value writes                  |
| `CBT_INGEST_KV_TIMEOUT_MS`          | `10000`     | Key-value write timeout                      |

## Completed-requests log settings

Every product query carries an `cbt-<surface>-<uuid>` client context id, but
`system:completed_requests` only keeps requests slower than the cluster's
threshold (1000 ms by default), so most of them are not recorded. Ingest setup
can change the two cluster-wide Query settings; leave a variable unset and setup
does not touch that setting.

| Variable                               | Default | Purpose                                                                                        |
| -------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `CBT_COUCHBASE_COMPLETED_THRESHOLD_MS` | unset   | `queryCompletedThreshold`: log requests slower than this many ms; `0` logs all, `-1` logs none |
| `CBT_COUCHBASE_COMPLETED_LIMIT`        | unset   | `queryCompletedLimit`: entries kept per query node; `-1` means no limit, `0` keeps none        |
| `CBT_COUCHBASE_MGMT_PORT`              | `8091`  | Management REST port setup calls (`18091` for `couchbases://`)                                 |

Setup writes them with `POST /settings/querySettings`, which needs the Full
Admin or Cluster Admin role. Without it setup logs a warning and continues. A
re-run with the same values writes nothing, `--dry-run` prints what it would
set, and a value that is not an integer from -1 up exits 1 before setup contacts
the cluster. On Capella setup skips this step; see
[Capella](./couchbase-capella.md).

Logging every request costs Query memory on every query node: each entry holds
the statement and its plan, up to the limit. On a busy production cluster keep
the threshold above 0 and the default limit, and log the queries you need with a
`statement` qualifier instead. Qualifiers are node-level (`/admin/settings` on
port 8093 of each query node), so a node added later needs them too. For
example, alert queries only:

```bash
curl -u "$CBT_COUCHBASE_ADMIN_USER:$CBT_COUCHBASE_ADMIN_PASSWORD" \
  -H 'Content-Type: application/json' \
  -X POST http://query-node.example:8093/admin/settings \
  -d '{"completed": {"+statement": "%\"surface\":\"alert\"%"}}'
```

## Self-telemetry settings

The API, the task runner and the Next.js server report their own traces and logs
through `@couchbase-traces/otel-node` when `CBT_API_KEY` is set.

| Variable                | Default | Purpose                                                                                                        |
| ----------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `CBT_CAPTURE_HTTP_BODY` | unset   | `true` records HTTP request and response bodies (up to 8 KiB, sensitive keys redacted) on self-telemetry spans |

> **Upgrade note (1.1.1):** the body-capture variable was renamed to
> `CBT_CAPTURE_HTTP_BODY`. The old, non-`CBT_` name is no longer read, so a
> deployment that set it stops capturing bodies until the variable is renamed.
