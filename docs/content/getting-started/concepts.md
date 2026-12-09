---
title: 'Concepts'
description:
  'Teams, connections, sources, buckets, API keys and how Couchbase Traces
  stores data.'
sidebar_position: 2
---

# Concepts

This page explains the objects you meet in Couchbase Traces and where each one
is stored. The [architecture](../architecture.md) page covers the services.

![The team settings page](/img/screenshots/administer/team.png)

## Where data lives

Everything is stored in Couchbase. Two buckets hold it, and no other database is
needed.

| Bucket     | Scope     | Holds                                                                                                   |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------- |
| `otel`     | `default` | Telemetry: logs, traces, metrics and sessions. Written by the ingest service.                           |
| `cbt_meta` | `app`     | App metadata: teams, users, roles, connections, sources, saved searches, dashboards, alerts and others. |

Both names are configurable (`CBT_COUCHBASE_BUCKET` and `CBT_METADATA_BUCKET`).
Both buckets use Magma storage. The app queries them with SQL++ and the Search
service. See [self-managed Couchbase](../deploy/couchbase-self-managed.md).

### Telemetry collections

The `otel` bucket has one collection per kind of data:

| Collection                           | Holds                         |
| ------------------------------------ | ----------------------------- |
| `otel_logs`                          | Log records                   |
| `otel_traces`                        | Spans                         |
| `otel_metrics_gauge`                 | Gauge metrics                 |
| `otel_metrics_sum`                   | Sum metrics                   |
| `otel_metrics_histogram`             | Histogram metrics             |
| `otel_metrics_exponential_histogram` | Exponential histogram metrics |
| `otel_metrics_summary`               | Summary metrics               |
| `otel_sessions`                      | Browser session replay events |

Each record is one JSON document. The document key is `<TraceId>:<SpanId>` for
spans that carry both ids, and a content hash otherwise, so an identical record
that arrives twice collapses into one document. Each document expires at its
event time plus a retention period, set with `CBT_LOGS_TTL`, `CBT_TRACES_TTL`,
`CBT_METRICS_TTL` and `CBT_SESSIONS_TTL` (default `720h`, 30 days). Every metric
collection uses `CBT_METRICS_TTL`. Fields and indexes are listed in the
[data model](../reference/data-model.md) and [indexes](../reference/indexes.md)
references.

### Metadata collections

The `cbt_meta` bucket has one collection per kind of object, in the `app` scope.
The ones you work with most are `teams`, `users`, `memberships`, `roles`,
`connections`, `sources`, `saved_searches`, `dashboards`, `alerts`,
`alert_history`, `webhooks`, `favorites` and `audit_logs`. Some collections
expire their documents: `audit_logs` after 90 days, `alert_history` after 30
days and `team_invites` after 30 days. The API checks that the collections and
indexes exist at startup and reports `provisioning` or `indexing` on `/ready`
until they do.

## Teams and users

A **team** owns connections, sources, saved searches, dashboards, alerts,
webhooks and an ingestion API key. A **user** belongs to one or more teams and
holds a **role** in each. Four built-in roles exist: `superuser`, `admin`,
`editor` and `viewer`. Superusers can also define custom roles with feature
privileges, data grants, and row-level and field-level filters.

The first person to sign up creates the `Admin` team and becomes a superuser.
Members of the Admin team are superusers across every team, so invite people to
it deliberately. Everyone else joins by invitation, or through single sign-on if
you configure it. See [role-based access control](../administer/rbac.md) and
[single sign-on](../administer/sso/overview.md).

Team settings is where you manage a team. Its tabs are **Data** (sources and
connections), **Members**, **Security**, **Access**, **API & Agents**,
**Integrations** and **Query Settings**. You only see the tabs your role allows.

## Connections

A **connection** tells Couchbase Traces how to reach a Couchbase cluster for
queries. It stores:

- a name and the cluster connection string (`couchbase://` or `couchbases://`),
- the username and password of a query user,
- optionally a monitor user, used by the cluster page,
- optionally a CA certificate for TLS, a WAN profile flag and a management port.

Connection passwords, monitor passwords and CA certificates are encrypted in
`cbt_meta` with `CBT_MASTER_KEY`. Couchbase is the only supported connection
kind.

When the first team registers, the app seeds one connection from the
`DEFAULT_CONNECTIONS` environment variable. The compose file and the Helm chart
set it to the query user (`CBT_COUCHBASE_QUERY_USER`). That user has
`query_select`, `query_system_catalog` and `fts_searcher` on the telemetry
bucket, so it can read but not write. See
[least-privilege Couchbase connection credentials](../administer/rbac.md#least-privilege-couchbase-connection-credentials).

## Sources

A **source** is a named view of one collection, and it is what you pick in the
search bar, the chart explorer and dashboards. A source has:

- a **kind**: `log`, `trace`, `metric` or `session`,
- a **connection** and a location (bucket, scope and collection),
- the **column expressions** that map the collection's fields to what the UI
  needs, such as the timestamp, body, service name, trace id and span id,
- optionally a **Search index** name for full-text matching, and
- optional links to related sources.

The default sources, created with the first team when
`CBT_DEFAULT_SOURCES_PRESET=couchbase` (set by compose and the chart), are:

| Source     | Kind      | Collection                            | Search index      |
| ---------- | --------- | ------------------------------------- | ----------------- |
| `Logs`     | `log`     | `otel_logs`                           | `fts_otel_logs`   |
| `Traces`   | `trace`   | `otel_traces`                         | `fts_otel_traces` |
| `Metrics`  | `metric`  | the five `otel_metrics_*` collections |                   |
| `Sessions` | `session` | `otel_sessions`                       |                   |

Links between sources are what make correlation work. A log source that points
at a trace source lets you jump from a log line to its trace, and from a span
back to its logs. You can edit the default sources or add your own under **Team
settings**, **Data**, for example to query another collection.

## API keys

Three kinds of keys exist, each for a different job.

| Key                     | Created                                                  | Used for                                                                                             |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Ingestion API key       | With the team; can be rotated                            | Sending telemetry to the collector. Sent as `Authorization: <key>` or `Authorization: Bearer <key>`. |
| Personal API access key | With your user; can be rotated                           | The external API and the [MCP server](../integrations/mcp.md), acting as you.                        |
| Organization API key    | By a user with the API keys privilege; prefix `cbt_org_` | The [Data API](../ingest/data-api.md) and other automation that should not act as a person.          |

All three are under **Team settings**, **API & Agents**. Requests made with a
personal or organization key run with that key's privileges, so role-based
access control, row-level security and field-level security apply. An
organization key can never exceed the privileges of the person who created it.

Separately, the services authenticate to each other with shared tokens that you
set at deployment time: `CBT_INGEST_TOKEN` between the collector, the app and
the ingest service, and `CBT_REPORTER_TOKEN` between the app and the reporter.
Both must be at least 32 characters. Do not confuse them with the keys above.

## Saved searches, dashboards and alerts

- A **saved search** stores a search so you can reopen it or base an alert on
  it. Mark one as a favorite to list it in the navigation.
- A **dashboard** is a set of chart tiles. Dashboards can also be imported.
- An **alert** runs a query on a schedule and notifies a **webhook** when its
  condition is met. The query comes from a saved search, a dashboard tile, or a
  definition stored on the alert itself. Alerts run as a chosen user, so that
  user's row-level and field-level security applies to the query.
- A **webhook** is a team-level notification endpoint, managed under **Team
  settings**, **Integrations**.

All of these belong to a team and are stored in `cbt_meta`. See the guides for
[search](../use/search.md), [dashboards](../use/dashboards.md) and
[alerts](../use/alerts.md).

## Glossary

| Term              | Meaning                                                                               |
| ----------------- | ------------------------------------------------------------------------------------- |
| Admin team        | The team created by the first sign-up. Its members are superusers.                    |
| Alert             | A scheduled query with a condition and one or more notification channels.             |
| Capella           | Couchbase's hosted database service. Supported when the cluster runs Server 8.x.      |
| Collector         | The custom OpenTelemetry Collector that receives telemetry and forwards it to ingest. |
| Connection        | A stored set of credentials and settings for reaching a Couchbase cluster.            |
| `cbt_meta`        | The bucket that holds app metadata.                                                   |
| Data API          | The document and bulk API under `/api/v2/data/*` for log shippers.                    |
| Ingest            | The service that receives OTLP from the collector and writes documents to Couchbase.  |
| Ingestion API key | The per-team key that clients present to the collector.                               |
| Master key        | `CBT_MASTER_KEY`, the key that encrypts secrets stored in `cbt_meta`.                 |
| OpAMP             | The protocol the app uses to push configuration to the collector.                     |
| OTLP              | The OpenTelemetry protocol, over gRPC (port 4317) or HTTP (port 4318).                |
| `otel`            | The bucket that holds telemetry.                                                      |
| RBAC              | Role-based access control, with row-level and field-level security.                   |
| Reporter          | The headless Chromium worker that renders dashboard PDFs and PNGs.                    |
| SQL++             | Couchbase's query language, which the app uses for every query.                       |
| Saved search      | A stored search that you can reopen or use for an alert.                              |
| Source            | A named view of a collection with a kind (log, trace, metric or session).             |
| Span              | One timed operation in a trace.                                                       |
| Team              | The unit that owns sources, dashboards, alerts and an ingestion API key.              |
| Trace             | A tree of spans that share a trace id.                                                |
