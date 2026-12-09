---
title: Overview
slug: /
description:
  Couchbase Traces is an observability UI for logs, traces, metrics, and
  sessions that runs on Couchbase.
sidebar_position: 1
---

# Couchbase Traces

Couchbase Traces is an observability UI for logs, traces, metrics, and sessions.
It runs on **Couchbase Server Enterprise 8.x** (self-managed) and **Capella**,
and queries with SQL++. Telemetry and app metadata (teams, users, dashboards,
alerts) both live in Couchbase; no other database is needed.

![The Couchbase Traces search page with a log histogram and results table](/img/screenshots/search/results.png)

## What it includes

Search, dashboards, traces, metrics, sessions, alerts, and Kubernetes views on
Couchbase SQL++, plus enterprise access control and data workflows:

- **Multi-team and granular RBAC** with row-level (RLS) and field-level (FLS)
  security ([role-based access control](./administer/rbac.md),
  [security architecture](./administer/security.md))
- **Enterprise single sign-on** through OpenID Connect and SAML 2.0 with JIT
  provisioning and IdP group-to-team mapping
  ([single sign-on](./administer/sso/overview.md))
- **Document and bulk Data API** (`/api/v2/data/*`) compatible with Beats,
  Fluent Bit, Vector, and Logstash ([Data API](./ingest/data-api.md))
- **Browser file upload** for CSV, NDJSON, and unstructured log files
  ([file upload](./ingest/file-upload.md))
- **Data and visual reporting** that exports CSV, NDJSON, multi-tile ZIP, and
  headless-Chromium dashboard PDF and PNG ([reporting](./use/reporting.md))

PromQL and the careers page are not part of the product. The sign-offs are
recorded in
[`parity.md`](https://github.com/mminichino/couchbase-traces/blob/main/docs/history/parity.md).

## Supported versions

| Component        | Supported                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| Couchbase Server | Enterprise Edition 8.0 or later (dev and CI use `enterprise-8.0.4`); Community Edition and 7.x are not supported |
| Capella          | Clusters on Server 8.x                                                                                           |
| Services         | Data, Query, Index, Search                                                                                       |
| Bucket storage   | Magma                                                                                                            |

## Images

| Image                   | Name                                                 |
| ----------------------- | ---------------------------------------------------- |
| UI and API              | `ghcr.io/mminichino/couchbase-traces`                |
| Ingest                  | `ghcr.io/mminichino/couchbase-traces-ingest`         |
| PDF/PNG Reporter        | `ghcr.io/mminichino/couchbase-traces-reporter`       |
| OpenTelemetry collector | `ghcr.io/mminichino/couchbase-traces-otel-collector` |

Releases are tagged `X.Y.Z`, `X.Y`, `X`, and `latest`. See
[container images](./deploy/images.md).

## Coming from another observability stack

Couchbase Traces is not a drop-in replacement for an existing deployment:

- Telemetry goes to Couchbase collections through the ingest service, and app
  metadata goes to the `cbt_meta` bucket.
- Environment variables use the `CBT_` prefix (for example the API key is
  `CBT_API_KEY`).
- Data from other stacks is not migrated.

## Where to go next

Get started:

- [Quick start](./getting-started/quick-start.md): run the Docker Compose stack,
  sign in and send sample data.
- [Concepts](./getting-started/concepts.md): teams, sources, connections, API
  keys, and how data is stored.
- [Architecture](./architecture.md): components and data flow.

Use Couchbase Traces:

- [Search](./use/search.md), [chart explorer](./use/chart-explorer.md) and
  [dashboards](./use/dashboards.md)
- [Traces](./use/traces.md), [metrics](./use/metrics.md) and
  [session replay](./use/session-replay.md)
- [Alerts](./use/alerts.md) and [Kubernetes views](./use/kubernetes.md)

Deploy and send data:

- [Deployment overview](./deploy/overview.md): Helm chart, Docker Compose, and
  configuration.
- [Self-managed Couchbase](./deploy/couchbase-self-managed.md) and
  [Capella](./deploy/couchbase-capella.md): prepare the cluster.
- [OpenTelemetry collector](./ingest/opentelemetry-collector.md): send telemetry
  in.

If something does not work, see [troubleshooting](./troubleshooting.md).
