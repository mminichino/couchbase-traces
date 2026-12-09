---
title: 'Architecture'
description:
  'The services that make up Couchbase Traces, how telemetry flows through them,
  and what each one stores in Couchbase.'
sidebar_position: 3
---

# Architecture

Couchbase Traces is five small services in front of one Couchbase cluster. The
same layout is used by the Docker Compose stack and the Helm chart.

## Components

| Component        | Image                                                | What it does                                                                                                                                                   |
| ---------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`            | `ghcr.io/mminichino/couchbase-traces`                | The web UI (port `8080`), the API (`8000`), the OpAMP server (`4320`), the Data API listener (`4330`) and the alert task. One container runs all of them.      |
| `ingest`         | `ghcr.io/mminichino/couchbase-traces-ingest`         | Receives OTLP from the collector on port `4320` and writes documents to the `otel` bucket. Also provides the one-shot `setup` command.                         |
| `otel-collector` | `ghcr.io/mminichino/couchbase-traces-otel-collector` | A custom OpenTelemetry Collector. Receives telemetry from your applications and forwards it to `ingest`. Its configuration comes from the `app` through OpAMP. |
| `reporter`       | `ghcr.io/mminichino/couchbase-traces-reporter`       | Headless Chromium worker that renders dashboard PDFs and PNGs. It holds no Couchbase credentials.                                                              |
| Couchbase        | Server Enterprise 8.x or Capella                     | Stores everything. Needs the Data, Query, Index and Search services.                                                                                           |

The ingest service and the OpAMP server both default to port `4320`. They run in
different containers, so the ports do not collide.

## Data flow

```mermaid
flowchart LR
  subgraph Sources["Your systems"]
    SDK["Applications and agents<br/>(OTLP, Fluent Forward)"]
    SHIP["Log shippers<br/>(Data API)"]
    BROWSER["Browsers<br/>(session replay SDK)"]
  end

  subgraph CBT["Couchbase Traces"]
    COL["otel-collector<br/>4317 gRPC, 4318 HTTP,<br/>24225 Fluent Forward"]
    ING["ingest<br/>4320"]
    APP["app<br/>UI 8080, API 8000,<br/>OpAMP 4320, Data API 4330,<br/>alert task"]
    REP["reporter<br/>4340"]
  end

  subgraph CB["Couchbase"]
    OTEL[("otel bucket<br/>telemetry")]
    META[("cbt_meta bucket<br/>app metadata")]
  end

  USER["Browser (you)"]

  SDK -->|"OTLP + ingestion API key"| COL
  BROWSER -->|"OTLP + ingestion API key"| COL
  COL -->|"OTLP/HTTP + CBT_INGEST_TOKEN"| ING
  ING -->|"KV writes"| OTEL
  SHIP -->|"HTTP and NDJSON"| APP
  USER -->|"HTTPS"| APP
  APP -->|"SQL++ and Search queries"| OTEL
  APP -->|"metadata reads and writes"| META
  COL <-->|"OpAMP: configuration and team keys"| APP
  REP -->|"claims render jobs"| APP
  REP -->|"opens dashboards"| APP
```

### Ingestion path

1. A client sends OTLP to the collector over gRPC (`4317`) or HTTP (`4318`). The
   collector also accepts Fluent Forward on `24225`, and Datadog agent traffic
   on `8126` when `ENABLE_DATADOG_RECEIVER=true`. Clients present the team
   ingestion API key in the `Authorization` header. The collector enforces it
   when the team has collector authentication turned on, which the first team
   has by default.
2. The collector batches the data and forwards it to `ingest` over OTLP/HTTP as
   JSON, gzip-compressed, with `Authorization: Bearer <CBT_INGEST_TOKEN>`. Logs
   go to `/v1/logs`, traces to `/v1/traces`, metrics to `/v1/metrics`, and
   browser session events to `/v1/sessions`.
3. `ingest` converts each record to a JSON document and writes it to the
   matching collection in the `otel` bucket with a key-value write. It sets an
   expiry on each document from the `CBT_*_TTL` retention settings. When more
   than `CBT_INGEST_MAX_INFLIGHT_REQUESTS` requests are in flight it answers
   `503`, and the collector retries.

Other writers bypass the collector. The [Data API](./ingest/data-api.md) and
[file upload](./ingest/file-upload.md) go through the `app`, which applies
role-based access control before writing into a team source.

### Query path

The browser talks only to the `app`. The Next.js server proxies `/api/*` to the
API process. The API reads and writes app metadata in `cbt_meta` with the
metadata user, and runs telemetry queries as SQL++ against `otel` through the
team's connection. Full-text matching uses the Couchbase Search service. The API
checks every query against the caller's privileges before it runs, and row-level
and field-level filters are added to the rendered query. See
[role-based access control](./administer/rbac.md).

### Collector configuration

The collector image runs under an OpAMP supervisor. It connects to the `app`
(`OPAMP_SERVER_URL`), which builds the pipeline configuration: the receivers, a
bearer-token check built from the team ingestion keys, and the exporters that
point at `ingest`. The team ingestion keys and each team's collector
authentication setting go into that configuration. You can also run the
collector standalone with your own configuration; see the
[collector guide](./ingest/opentelemetry-collector.md).

### Reports and alerts

- The **alert task** is a separate process in the `app` container. It evaluates
  alerts on a schedule and sends notifications to webhooks.
- The **reporter** polls the API for queued report jobs, opens the dashboard in
  headless Chromium with a short-lived render token, and uploads the PDF or PNG
  back to the API. It authenticates to the API with `CBT_REPORTER_TOKEN`.

## What each Couchbase bucket holds

| Bucket     | Written by                      | Read by         | Contents                                                                                                     |
| ---------- | ------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------ |
| `otel`     | `ingest`, Data API, file upload | `app` (queries) | `otel_logs`, `otel_traces`, five `otel_metrics_*` collections, `otel_sessions`                               |
| `cbt_meta` | `app`                           | `app`           | Teams, users, roles, connections, sources, saved searches, dashboards, alerts, audit logs, sessions and more |

Each service uses its own Couchbase user, scoped to what it needs:

| User variable                | Roles                                                  | Used by                                  |
| ---------------------------- | ------------------------------------------------------ | ---------------------------------------- |
| `CBT_COUCHBASE_INGEST_USER`  | `data_writer` and `data_reader` on the telemetry scope | `ingest`                                 |
| `CBT_COUCHBASE_QUERY_USER`   | `query_select`, `query_system_catalog`, `fts_searcher` | The default connection, used by queries  |
| `CBT_METADATA_USER`          | Read, write and query roles on `cbt_meta`              | `app`                                    |
| `CBT_COUCHBASE_MONITOR_USER` | `ro_admin` (optional)                                  | The cluster page, through the connection |

The full role lists are in
[self-managed Couchbase](./deploy/couchbase-self-managed.md).

## Startup order

1. Couchbase starts and becomes healthy.
2. The setup step creates the collections and indexes, and on a self-managed
   cluster can also create the buckets and users. In Compose this is the
   `couchbase-init` service. In Helm it is the setup job (`setup.enabled=true`).
   With `CBT_METADATA_AUTO_PROVISION=true` the `app` creates its own metadata
   keyspace instead.
3. `ingest` and `app` start once setup has finished. The `app` connects to
   `cbt_meta`, verifies the collections and indexes, runs pending migrations,
   and then reports ready on `/ready`.
4. The collector starts after `ingest` is healthy and the `app` has started. It
   connects to the `app` through OpAMP and begins receiving.
5. `reporter` starts after the `app`.

This is the order Docker Compose enforces with `depends_on`.

## Deployment shapes

- **Docker Compose** runs every service plus a single-node Couchbase. See
  [Docker Compose](./deploy/docker-compose.md).
- **Kubernetes** uses the Helm chart: one Deployment per service and an optional
  Ingress that routes to the `app` only. Collector, ingest and reporter Services
  are `ClusterIP` by default. Set `otelCollector.service.type` to expose the
  collector. See [Kubernetes (Helm chart)](./deploy/kubernetes-helm.md).
- **Your own Couchbase or Capella** replaces the Couchbase container with your
  cluster in either of the above. See [Capella](./deploy/couchbase-capella.md)
  and [bring your own Couchbase](./deploy/bring-your-own-couchbase.md).
- **All-in-one** is a single image that bundles Couchbase, for demos. It is
  built locally and not published.

## Scaling notes

- The `app` can run more than one replica. File upload staging and privilege
  caches are designed for it; see
  [running multiple API replicas](./deploy/multiple-replicas.md).
- `ingest` is stateless and can scale on its own. It is CPU and network bound.
- Index builds and Search indexing run inside Couchbase, so size the index and
  search service quotas for your data volume. See the
  [sizing table](./deploy/overview.md#sizing).
