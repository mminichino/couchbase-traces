# Couchbase Traces Deployment Guide

Couchbase Traces helps engineers quickly figure out why production is broken by
making it easy to search and visualize logs and traces. Telemetry is stored in
**Couchbase Server 8.x** (or Capella). You can learn more in the
[README](/README.md).

Couchbase Traces can be deployed in a few different ways:

- [Kubernetes (Helm chart)](#kubernetes-helm-chart)
- [Bring Your Own Couchbase](#bring-your-own-couchbase)
- [All-in-one Docker Compose Stack](#all-in-one-docker-compose-stack)
- [Single-container all-in-one (local build)](#single-container-all-in-one-local-build)

## Container image names

Releases publish four images to `ghcr.io/mminichino`. Each release is tagged
`X.Y.Z`, `X.Y`, and `X`, and the newest release also gets `latest`. A prerelease
such as `1.1.0-rc.1` gets only its exact tag. `docker-compose.yml` pulls
`${IMAGE_VERSION}` (the major tag, `IMAGE_VERSION=1` in `.env.example`), so it
follows patch and minor releases.

| Image                       | Name                                                 | Published |
| --------------------------- | ---------------------------------------------------- | --------- |
| Couchbase Traces (UI + API) | `ghcr.io/mminichino/couchbase-traces`                | Yes       |
| Ingest                      | `ghcr.io/mminichino/couchbase-traces-ingest`         | Yes       |
| PDF/PNG Reporter            | `ghcr.io/mminichino/couchbase-traces-reporter`       | Yes       |
| OpenTelemetry collector     | `ghcr.io/mminichino/couchbase-traces-otel-collector` | Yes       |
| All-in-one (with auth)      | `ghcr.io/mminichino/couchbase-traces-all-in-one`     | No        |

The all-in-one image bundles Couchbase Server Enterprise, which is not
redistributed, so it is built locally only. Every image carries
`org.opencontainers.image.version` and `org.opencontainers.image.revision`
labels, and the API reports its version on `/api/health`.

To build an image locally instead of pulling it, run `make build-app`,
`make build-ingest`, `make build-otel-collector`, or `make build-all-in-one`.
Each tags the same names as above with the full version and the major tag.

## Kubernetes (Helm chart)

The Helm chart under [`charts/couchbase-traces`](charts/couchbase-traces) is
published to GitHub Pages. Chart version `X.Y.Z` is kept in lock-step with the
release version and defaults all four product container images (`app`, `ingest`,
`reporter`, and `otel-collector`) to tag `X.Y.Z`.

Add the Helm repository and create a Secret holding your Couchbase credentials
and shared ingest and reporter tokens:

```bash
helm repo add couchbase-traces https://mminichino.github.io/couchbase-traces
helm repo update

kubectl create namespace couchbase-traces
kubectl -n couchbase-traces create secret generic cbt-secrets \
  --from-literal=query-password='<QUERY_PASSWORD>' \
  --from-literal=ingest-password='<INGEST_PASSWORD>' \
  --from-literal=metadata-password='<METADATA_PASSWORD>' \
  --from-literal=monitor-password='' \
  --from-literal=admin-password='<ADMIN_PASSWORD_IF_SETUP_ENABLED>' \
  --from-literal=ingest-token="$(openssl rand -hex 24)" \
  --from-literal=reporter-token="$(openssl rand -hex 24)" \
  --from-literal=express-session-secret="$(openssl rand -hex 32)" \
  --from-literal=api-key='' \
  --from-literal=token-encryption-key="$(openssl rand -hex 32)"
```

The `token-encryption-key` entry (chart value `auth.tokenEncryptionKey`)
populates `CBT_MASTER_KEY`, the key that encrypts stored connection, webhook and
SSO secrets (see [Secrets at rest](#secrets-at-rest)). In production the API
refuses to start without it. For an evaluation only, set
`--set app.allowPlaintextSecrets=true` (`CBT_ALLOW_PLAINTEXT_SECRETS=true`) to
start without a key and keep those secrets unencrypted.

Install the chart against a self-managed Couchbase Server Enterprise 8.x cluster
or Capella:

```bash
helm upgrade --install couchbase-traces couchbase-traces/couchbase-traces --version 1.3.0 \
  --namespace couchbase-traces \
  --set couchbase.connectionString="couchbases://cb.example.cloud.couchbase.com" \
  --set auth.existingSecret=cbt-secrets \
  --set setup.enabled=true
```

On a fresh self-managed cluster where setup should also create the `otel` and
`cbt_meta` buckets and RBAC users, add `--set setup.createBucket=true` and
`--set setup.createUsers=true`. Full chart values and Ingress/TLS options are in
[`charts/couchbase-traces/README.md`](charts/couchbase-traces/README.md).

When you run more than one API replica (`app.replicaCount` above `1`), read
[File uploads with more than one API replica](#file-uploads-with-more-than-one-api-replica).
Upgrading an existing installation? See
[Upgrading from v1.2.x](#upgrading-from-v12x) or
[Upgrading from v1.1.x](#upgrading-from-v11x).

## Bring Your Own Couchbase

If you already run Couchbase Server 8.x or Capella, deploy the API/UI container
with `CBT_METADATA_CONNSTR` (plus `CBT_METADATA_USER` / `CBT_METADATA_PASSWORD`)
and a Couchbase connection configured in the UI (or via `DEFAULT_CONNECTIONS`).
See [docs/self-managed.md](docs/self-managed.md) and
[docs/capella.md](docs/capella.md). The cluster needs the `cbt_meta` bucket and
a metadata user; `ingest setup` creates both on self-managed clusters (see
[App metadata settings](#app-metadata-settings)).

To get started, you can run the following image:

```bash
docker run -e CBT_METADATA_CONNSTR=couchbase://YOUR_COUCHBASE_HOST -e CBT_METADATA_USER=YOUR_USER -e CBT_METADATA_PASSWORD=YOUR_PASSWORD -e CBT_MASTER_KEY=YOUR_64_HEX_KEY -p 8080:8080 ghcr.io/mminichino/couchbase-traces:1
```

The `CBT_METADATA_*` variables point the API at the Couchbase cluster that holds
the `cbt_meta` app metadata bucket. `CBT_MASTER_KEY` is the key that encrypts
secrets stored in it; generate one once with `openssl rand -hex 32` and reuse it
on every start. Afterwards, visit http://localhost:8080 and add a Couchbase
connection.

### Secrets at rest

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

### Couchbase connection settings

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

### App metadata settings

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

### Ingest settings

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

### Completed-requests log settings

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
[docs/capella.md](docs/capella.md).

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

### Self-telemetry settings

The API, the task runner and the Next.js server report their own traces and logs
through `@couchbase-traces/otel-node` when `CBT_API_KEY` is set.

| Variable                | Default | Purpose                                                                                                        |
| ----------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `CBT_CAPTURE_HTTP_BODY` | unset   | `true` records HTTP request and response bodies (up to 8 KiB, sensitive keys redacted) on self-telemetry spans |

> **Upgrade note (1.1.1):** the body-capture variable was renamed to
> `CBT_CAPTURE_HTTP_BODY`. The old, non-`CBT_` name is no longer read, so a
> deployment that set it stops capturing bodies until the variable is renamed.

## All-in-one Docker Compose Stack

The easiest way to get started from scratch is the product Docker Compose stack
(Couchbase, ingest, OpenTelemetry collector, API, and UI). The repository does
not track a `.env`. Create one with generated secrets, then start the stack:

```bash
scripts/dev-env-init.sh
```

The script copies `.env.example` to `.env` and replaces every `CHANGE_ME_*`
value with `openssl rand -hex 24` (`openssl rand -hex 32` for `CBT_MASTER_KEY`).
It never overwrites an existing `.env`. Without the script, copy `.env.example`
and generate each secret yourself. Back up the generated `CBT_MASTER_KEY`: it
encrypts stored connection, webhook, and SSO secrets, and they cannot be read
without it.

To get started, clone this repository and run the following command:

```bash
docker compose up -d
```

This will start the Couchbase Traces stack and open a port for the UI, API, and
OTel collector.

When deploying into production, you'll want to disable any extra ports outside
of the otel collector and api container. Beware that exposing any port in Docker
Compose will make it publicly accessible even when using iptable-based firewalls
such as ufw. See the
[Docker docs](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw)
for more information.

Generate a session secret once with `openssl rand -hex 32`, then set
`EXPRESS_SESSION_SECRET=<generated value>` in `.env.local`, which Git ignores.
Compose forwards this value to the app container when you load `.env.local`
after `.env`:

```bash
docker compose --env-file .env --env-file .env.local up -d
```

Reuse the same secret across restarts and all replicas. Without it the API
generates one per process, which signs users out on every restart and prevents
replicas from sharing sessions.

`CBT_MASTER_KEY` is generated into `.env` by `scripts/dev-env-init.sh`. For a
deployment that does not use that file, generate your own key with
`openssl rand -hex 32` and set `CBT_MASTER_KEY=<generated value>`. Never reuse a
key that appeared in a repository. Compose also forwards
`CBT_ALLOW_PLAINTEXT_SECRETS` (default `false`).

## Single-container all-in-one (local build)

For demos or air-gapped trials, build the all-in-one image locally (bundles
Couchbase Server Enterprise — not redistributed without Couchbase approval):

```bash
make build-all-in-one
docker run --memory=4g -p 8080:8080 -p 4318:4318 \
  ghcr.io/mminichino/couchbase-traces-all-in-one:1
```

Register a user at first visit; the entrypoint generates Couchbase and ingest
secrets under `/data/cbt/secrets.env`. It does not generate `CBT_MASTER_KEY`:
add `-e CBT_MASTER_KEY=$(openssl rand -hex 32)` to the `docker run` command and
reuse the same value on later runs (see [Secrets at rest](#secrets-at-rest)).

## Access control notes

**Members of the Admin team are superusers.** A user is a superuser when they
belong to a team flagged as the Admin team (the first team registered on a new
installation), hold the built-in `superuser` role, or are flagged as a superuser
account. Superusers resolve to full privileges on every team and every source:
team privilege checks do not apply to them, and they can see and administer all
teams. Treat membership of the Admin team as the highest privilege in the
product, and invite people to it deliberately. See [docs/rbac.md](docs/rbac.md).

### File uploads with more than one API replica

By default the API stages upload chunks in the `upload_chunks` collection of the
`cbt_meta` bucket, so any replica can receive any chunk and run the import. No
shared volume or sticky routing is needed. Chunks (up to
`CBT_UPLOAD_CHUNK_MAX_BYTES`, default 8 MiB) expire with the collection's 7-day
`maxTTL`, and sessions that are never committed are swept after
`CBT_UPLOAD_ABANDONED_TTL_MS`. Existing deployments get the collection when
`couchbase-init` (or `CBT_METADATA_AUTO_PROVISION`) runs; schema version 8
requires it.

Set `CBT_UPLOAD_STAGING=local` to stage on the local disk of one replica in
`CBT_UPLOAD_TEMP_DIR` instead. Then every chunk request of an upload and its
import must reach the same replica: mount shared storage, use sticky sessions,
or run one replica. See [docs/upload.md](docs/upload.md).

### Privilege changes with more than one API replica

Every replica caches resolved privileges for `CBT_RBAC_CACHE_TTL_MS`. A role,
membership, or user change bumps a counter (`rbac_epoch`) in the `system`
collection, and each replica reads that counter at most every
`CBT_RBAC_EPOCH_POLL_MS` (default 1000, range 100 to 60000). A revoked privilege
therefore applies on every replica within the poll interval plus one read. If
the counter cannot be read or bumped, the replica falls back to the cache TTL.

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
  [File uploads with more than one API replica](#file-uploads-with-more-than-one-api-replica).
- **The reporter pod defaults to `seccompProfile: RuntimeDefault`.** If the PDF
  renderer fails because the runtime profile blocks Chromium's sandbox, use the
  profile in `packages/reporter/security/seccomp.json` as described in
  `charts/couchbase-traces/values.yaml`.

Pipelines that write straight into your data buckets, for example a Kafka
connector, are not affected.

## Upgrading from v1.1.x

The first start of v1.2.1 moves the `cbt_meta` schema version from 6 to 7.
Nothing needs to be run by hand: the API applies the migration on startup, then
serves traffic.

Before you upgrade:

1. **Set `CBT_MASTER_KEY`** (`openssl rand -hex 32`; see
   [Secrets at rest](#secrets-at-rest)) before the first v1.2.1 start. v7
   re-encrypts the existing connection, webhook and SSO secrets with it. Without
   a key a production API refuses to start, and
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
[File uploads with more than one API replica](#file-uploads-with-more-than-one-api-replica).

## Environment variable reference

Every `CBT_*` variable that code reads is listed here; `make ci-lint` runs
`scripts/ci/check-env-docs.mjs`, which fails when one is missing. The
[Couchbase connection](#couchbase-connection-settings),
[App metadata](#app-metadata-settings), [Ingest](#ingest-settings),
[Completed-requests log](#completed-requests-log-settings) and
[Self-telemetry](#self-telemetry-settings) tables above cover their own
variables. Non-`CBT_` variables the deployment also reads are `FRONTEND_URL`
(public UI URL), `EXPRESS_SESSION_SECRET` (session signing secret),
`DEFAULT_CONNECTIONS` and `DEFAULT_SOURCES` (seed connections and sources), and
`TOKEN_ENCRYPTION_KEY` (alias of `CBT_MASTER_KEY`). Durations marked `ms` are
milliseconds. A value that is not a positive integer falls back to the default
unless a row says otherwise.

### Secrets, authentication and RBAC

| Variable                        | Default                 | Purpose                                                                                                                                                                                                                                   |
| ------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_MASTER_KEY`                | unset                   | 32-byte key (64 hex characters or standard base64) that encrypts stored secrets with AES-256-GCM. Alias `TOKEN_ENCRYPTION_KEY`. Required in production unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`. See [Secrets at rest](#secrets-at-rest) |
| `CBT_ALLOW_PLAINTEXT_SECRETS`   | `false`                 | `true` lets a production process start without a master key and stores secrets unencrypted. Evaluation only                                                                                                                               |
| `CBT_RBAC_EPOCH_POLL_MS`        | `1000`                  | How often a replica reads the shared privilege epoch, in ms (100 to 60000). Bounds how long a revoked privilege lives on another replica                                                                                                  |
| `CBT_RBAC_CACHE_TTL_MS`         | `5000`                  | How long resolved privileges are cached per user, in ms. `0` disables the cache, so a role change applies at once at the cost of more metadata reads                                                                                      |
| `CBT_AUTH_RATE_LIMIT_MAX`       | `30` (`500` in test/CI) | Failed password attempts allowed per window, per client address and per account, on login and Data API Basic password auth                                                                                                                |
| `CBT_AUTH_RATE_LIMIT_WINDOW_MS` | `60000`                 | Window for `CBT_AUTH_RATE_LIMIT_MAX`, in ms. Values below `1000` are ignored                                                                                                                                                              |
| `CBT_LOCAL_LOGIN`               | `all`                   | `all` allows email and password login for everyone; `superusers` restricts it to superusers so other users sign in through SSO                                                                                                            |
| `CBT_AUDIT_RETENTION_DAYS`      | `90`                    | Days an audit log entry is kept. Any positive number; anything else keeps the default                                                                                                                                                     |

### Server, URLs and scheduling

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

### Data API

The Data API listens on its own port. See [docs/data-api.md](docs/data-api.md).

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

### File upload

Chunks are staged in Couchbase by default, so replicas share them. See
[File uploads with more than one API replica](#file-uploads-with-more-than-one-api-replica)
and [docs/upload.md](docs/upload.md).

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

### Reporting and export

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

### Reporter worker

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

#### Sandbox profiles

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

### Single sign-on

See [docs/sso-oidc.md](docs/sso-oidc.md).

| Variable                                | Default                | Purpose                                                                                                               |
| --------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `CBT_SSO_PUBLIC_BASE_URL`               | unset (`FRONTEND_URL`) | Public base URL used to build SSO callback and SAML ACS URLs, when it differs from `FRONTEND_URL`                     |
| `CBT_SSO_ALLOW_INTERNAL_IDP`            | `false`                | `true` lets IdP URLs use plain `http` and resolve to private or internal addresses. Leave `false` outside development |
| `CBT_SAML_METADATA_REFRESH_INTERVAL_MS` | `21600000` (6 hours)   | How often SAML IdP metadata fetched by URL is refreshed, in ms. Values below `60000` are ignored                      |
| `CBT_LOCAL_LOGIN`                       | `all`                  | See [Secrets, authentication and RBAC](#secrets-authentication-and-rbac)                                              |

### Retention (TTL)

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

### Collector and ingest endpoint

| Variable                             | Default      | Purpose                                                                                                                                             |
| ------------------------------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_INGEST_ENDPOINT`                | unset        | Base URL of the ingest service, used by the collector's exporter and by the OpAMP configuration the API sends it. Compose sets `http://ingest:4320` |
| `CBT_OTEL_BATCH_SEND_BATCH_SIZE`     | `10000`      | Collector batch processor `send_batch_size`: items that trigger a send                                                                              |
| `CBT_OTEL_BATCH_SEND_BATCH_MAX_SIZE` | `0` (no cap) | Collector batch `send_batch_max_size`: largest batch. Keep it at or above the batch size or `0`                                                     |
| `CBT_OTEL_BATCH_TIMEOUT`             | `5s`         | Collector batch `timeout`: longest wait before a partial batch is sent                                                                              |

### Cluster setup (ingest setup and Compose initialisation)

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

### Docker Compose images

| Variable                  | Default                                               | Purpose                                      |
| ------------------------- | ----------------------------------------------------- | -------------------------------------------- |
| `CBT_IMAGE_REPO`          | `ghcr.io` (`.env.example`)                            | Registry that Compose pulls every image from |
| `CBT_INGEST_IMAGE_NAME`   | `mminichino/couchbase-traces-ingest` (`.env.example`) | Ingest image name; required by Compose       |
| `CBT_REPORTER_IMAGE_NAME` | `mminichino/couchbase-traces-reporter`                | Reporter image name                          |

### Self-telemetry and CLI

| Variable               | Default | Purpose                                                                                                          |
| ---------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `CBT_EXPORTER_ENABLED` | `true`  | Any value other than `true` stops the browser app from sending its own telemetry, even when `CBT_API_KEY` is set |
| `CBT_SERVICE_KEY`      | unset   | Service key the `cbt` CLI uses to upload source maps when none is passed on the command line                     |
