---
title: 'Quick start'
description:
  'Run Couchbase Traces with Docker Compose, create the first user, and send
  sample telemetry.'
sidebar_position: 1
---

# Quick start

This page takes you from a fresh clone to a running stack with data on screen.
You run the published images with Docker Compose, including a single-node
Couchbase Server Enterprise 8.x container, so you need no cluster of your own.
For a production deployment, start at the
[deployment overview](../deploy/overview.md).

![The search page showing log events and the histogram](/img/screenshots/search/results.png)

## Before you begin

- Docker with Compose v2. Give Docker at least **6 GB** of memory: the compose
  stack runs Couchbase with a 2 GB data quota, 512 MB for the index service and
  512 MB for the search service, next to the app, ingest, collector and
  reporter.
- `git` and `openssl`. The helper script falls back to Node.js when `openssl` is
  missing.
- Node.js 22 or later and Yarn 4, only for the sample-data step below.

## Start the stack

1. Clone the repository and create the environment file:

   ```bash
   git clone https://github.com/mminichino/couchbase-traces.git
   cd couchbase-traces
   scripts/dev-env-init.sh
   ```

   The script copies `.env.example` to `.env` and replaces every `CHANGE_ME_*`
   value with a random secret. It never overwrites an existing `.env`. Back up
   the generated `CBT_MASTER_KEY`: it encrypts the connection, webhook and
   single sign-on secrets stored in Couchbase, and they cannot be read without
   it.

2. Start the stack:

   ```bash
   docker compose up -d
   ```

   Compose starts Couchbase, then runs the one-shot `couchbase-init` service. It
   initializes the cluster and creates the `otel` and `cbt_meta` buckets, the
   database users, the collections and the indexes. The `ingest`, `app` and
   `otel-collector` services wait for it to finish.

3. Wait until the app is ready:

   ```bash
   docker compose ps
   curl http://localhost:8080/api/ready
   ```

   `couchbase-init` exits with code 0 when it is done; that is expected. The
   `/ready` endpoint returns HTTP 200 once the app has verified the metadata
   collections and indexes, and HTTP 503 until then. The first start can take a
   few minutes while Couchbase builds indexes. If something stays unhealthy, see
   [troubleshooting](../troubleshooting.md).

Compose publishes these ports on the host:

| Port    | Service                                  |
| ------- | ---------------------------------------- |
| `8080`  | Web UI (`CBT_APP_PORT`)                  |
| `8000`  | API (`CBT_API_PORT`)                     |
| `4330`  | Data API (`CBT_DATA_API_PORT`)           |
| `4317`  | OTLP gRPC receiver of the collector      |
| `4318`  | OTLP HTTP receiver of the collector      |
| `24225` | Fluent Forward receiver of the collector |
| `13133` | Collector health check                   |
| `8888`  | Collector self-metrics                   |
| `8091`  | Couchbase admin UI, bound to `127.0.0.1` |

## Create the first user

Open [http://localhost:8080](http://localhost:8080). While the installation has
no team, the landing page sends you to the sign-up page.

1. Enter an email address, a password and the password again, then select
   **Create**. Passwords need 12 to 72 characters with an uppercase letter, a
   lowercase letter, a number and a special character.
2. You land on the search page, signed in.

Only the first sign-up works. It creates the `Admin` team and makes you a
superuser. After that, the sign-up route returns `409` and the page redirects to
the login page. Add other people with team invitations; see
[role-based access control](../administer/rbac.md).

The first sign-up also seeds a default Couchbase connection that points at the
query user, and four default sources: `Logs`, `Traces`, `Metrics` and
`Sessions`. See [concepts](./concepts.md) for what these are. There is no data
yet, so searches come back empty until you send some telemetry.

## Get the ingestion API key

The collector requires the team ingestion API key on every request. The key is
created with the team.

1. Select **Team settings** in the navigation.
2. Open the **API & Agents** tab.
3. Copy the **Ingestion API key**.

Send it in the `Authorization` header, either as the bare key or as
`Bearer <key>`. A request without a valid key gets HTTP 401 from the collector.

## Send sample data

The repository includes a generator that sends synthetic logs, traces, metrics
and sessions for six services (`frontend`, `cart`, `checkout`, `payment`,
`inventory` and `postgres`) over OTLP/HTTP. Run it from the repository root:

```bash
yarn install
yarn workspace @couchbase-traces/ingest sample-data \
  --endpoint http://localhost:4318 \
  --api-key <your ingestion API key>
```

| Option             | Default                 | Meaning                                   |
| ------------------ | ----------------------- | ----------------------------------------- |
| `--endpoint <url>` | `http://localhost:4318` | OTLP/HTTP base URL of the collector       |
| `--api-key <key>`  | `$CBT_API_KEY`          | Value for the `Authorization` header      |
| `--hours <n>`      | `6`                     | Backfill window that ends now             |
| `--seed <n>`       | `42`                    | Random seed, for repeatable data          |
| `--live`           | off                     | Keep sending after the backfill           |
| `--rate <n>`       | `20`                    | Events per second in live mode            |
| `--dry-run`        | off                     | Print the OTLP JSON instead of sending it |

Reload the search page and set the time range to the last 6 hours. Logs appear
in the results, and the other pages fill in too:

- Search: [search guide](../use/search.md)
- Traces and the service map: [traces guide](../use/traces.md)
- Metrics: [metrics guide](../use/metrics.md)
- Client sessions: [session replay guide](../use/session-replay.md)

To send one event by hand instead, post OTLP JSON to the collector:

```bash
curl -sS http://localhost:4318/v1/logs \
  -H 'Content-Type: application/json' \
  -H 'Authorization: <your ingestion API key>' \
  -d '{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"hello"}}]},"scopeLogs":[{"logRecords":[{"timeUnixNano":"'"$(date +%s)"'000000000","severityText":"INFO","body":{"stringValue":"hello from curl"}}]}]}]}'
```

To send telemetry from your own applications and agents, see the
[OpenTelemetry collector guide](../ingest/opentelemetry-collector.md).

## Run the development stack

To work on the code instead, use the development stack. It builds from source
and assigns ports per clone through `scripts/dev-env.sh`, so several clones can
run side by side.

```bash
yarn install        # dependencies and git hooks
make dev            # API, UI, collector, ingest and Couchbase
make dev-sample-data
```

`make dev-sample-data` sends six hours of data to the dev collector. It reads
the key from `CBT_API_KEY` (or `INGESTION_API_KEY`) in `.env` and stops with
`Set CBT_API_KEY or INGESTION_API_KEY in .env` when neither is set. If the
collector rejects that value, run the `yarn workspace ... sample-data` command
above with the team ingestion API key instead.

`make dev` stops the compose stack and prints the logs when `couchbase-init`
fails. To run only the frontend with hot reload and no Docker, use
`yarn app:dev:local`; pages that call the API still need `make dev`. The full
workflow, test commands and reset steps are in the
[development guide](https://github.com/mminichino/couchbase-traces/blob/main/docs/development.md).

## Run a single container

For a demo, build the all-in-one image locally. It bundles Couchbase Server
Enterprise, so it is not published:

```bash
make build-all-in-one
docker run --memory=4g -p 8080:8080 -p 4317:4317 -p 4318:4318 \
  -e CBT_MASTER_KEY="$(openssl rand -hex 32)" \
  ghcr.io/mminichino/couchbase-traces-all-in-one:1
```

The entrypoint refuses to start with less than 4 GB of container memory and
keeps generated secrets under `/data/cbt/`. It does not generate
`CBT_MASTER_KEY`, so pass the same value on every run. See
[Docker Compose](../deploy/docker-compose.md#single-container-all-in-one-local-build).

## Stop and reset

```bash
docker compose down
```

Couchbase data is kept in `.volumes/couchbase` in the repository. To erase all
telemetry and app metadata and start over, run `docker compose down`, delete
that directory, and keep using the same `.env`: the stored database users are
recreated from its passwords.

## Next steps

- [Concepts](./concepts.md): teams, sources, connections and how data is stored.
- [Architecture](../architecture.md): how the services fit together.
- [Deployment overview](../deploy/overview.md): sizing and a production
  checklist.
- [Search](../use/search.md), [chart explorer](../use/chart-explorer.md) and
  [dashboards](../use/dashboards.md): explore the data.
