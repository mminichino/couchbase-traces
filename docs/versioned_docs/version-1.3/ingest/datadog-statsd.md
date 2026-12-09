---
title: 'Datadog and StatsD ingestion'
description:
  'Send Datadog Agent traces, metrics, and logs, and StatsD metrics, to
  Couchbase Traces through the bundled collector.'
sidebar_position: 2
---

# Datadog and StatsD ingestion

The [bundled collector](./opentelemetry-collector.md) includes the Datadog
receiver and the StatsD receiver. Both translate their input into OpenTelemetry
data, which then follows the same pipelines as OTLP data into Couchbase.

Both receivers are opt-in. Neither is enabled by default, and the default
Compose and Helm deployments do not publish their ports.

## Datadog Agent ingestion

The Datadog receiver runs one HTTP server on port `8126` that serves the Datadog
intake API for **traces, metrics, and logs**.

### Enable the receiver

How you enable it depends on the collector mode (see
[collector modes](./opentelemetry-collector.md#collector-modes)):

- **OpAMP mode (default).** Set `ENABLE_DATADOG_RECEIVER=true` on the `app`
  service, which runs the OpAMP server. The server then adds a `datadog`
  receiver listening on `0.0.0.0:8126` with `read_timeout: 60s` and attaches it
  to the `traces`, `metrics`, and `logs/in` pipelines.
- **Standalone mode.** Declare a `datadog` receiver in your
  [custom config](./opentelemetry-collector.md#custom-collector-config) and add
  it to the `receivers` lists of the `traces`, `metrics`, and `logs/in`
  pipelines. A pipeline `receivers` list replaces the base list, so repeat
  `otlp/cbt`:

  ```yaml
  receivers:
    datadog:
      endpoint: 0.0.0.0:8126
      read_timeout: 60s
  service:
    pipelines:
      traces:
        receivers: [otlp/cbt, datadog]
      metrics:
        receivers: [otlp/cbt, datadog]
      logs/in:
        receivers: [otlp/cbt, datadog]
  ```

The default `docker-compose.yml` publishes ports `13133`, `24225`, `4317`,
`4318`, and `8888` for the collector. Publish `8126` yourself, and expose it on
the Kubernetes service if the agent runs outside the pod network. The Helm chart
service exposes only the OTLP, health, and metrics ports.

### Point the Datadog Agent at the collector

Set the agent's intake URLs to the collector's `:8126` endpoint (for example
`DD_APM_DD_URL` for traces and `DD_DD_URL` for metrics), and configure the logs
endpoint in the agent's logs settings. These are Datadog Agent settings. Check
your agent version's documentation for the exact names.

### Authentication

In OpAMP mode, the receiver is authenticated only when the team has at least one
[ingestion API key](../administer/api-keys.md) and collector authentication is
enforced for the team. In that case it validates the `DD-API-KEY` header against
the team ingestion keys, the same keys the OTLP receiver accepts. Set the
Datadog Agent's `DD_API_KEY` to a Couchbase Traces ingestion key.

If collector authentication is not enforced, the receiver accepts
unauthenticated traffic on port `8126`. Do not expose that port to untrusted
networks in that configuration.

In standalone mode, authentication is whatever you configure yourself. The
standalone `OTLP_AUTH_TOKEN` and OIDC options apply to the OTLP receiver only.

## StatsD ingestion

The StatsD receiver ingests StatsD-formatted metrics over UDP. It accepts any
StatsD client. It also understands the DogStatsD tag extension. Valued tags
(`#tag:value`) work without extra config. Bare tags (`#mytag`) are dropped
unless you set `enable_simple_tags: true`.

The receiver binds `localhost:8125/udp` by default, which only accepts local
traffic. Set `endpoint: 0.0.0.0:8125` so clients outside the container can reach
it.

:::warning Single replica only StatsD aggregation state lives in each collector
instance's memory with no coordination between replicas. If the same metric
reaches two replicas, each aggregates it separately and the totals are split.
Send StatsD traffic to a single dedicated collector instance. The default
Compose and all-in-one deployments run one collector, so this only matters if
you scale out. :::

Publish the port yourself. The default `docker-compose.yml` does not map
`8125/udp`, and the standalone collector image only declares it with `EXPOSE`,
which does not reserve a host port. The all-in-one image does not declare it.

### OpAMP mode

In OpAMP mode the OpAMP server sets the `receivers` and `exporters` of the
default `metrics` pipeline and overwrites changes to them from a custom config.
Use a separate pipeline name, which the remote config never touches:

```yaml
receivers:
  statsd:
    endpoint: 0.0.0.0:8125
    enable_simple_tags: true
service:
  pipelines:
    metrics/statsd:
      receivers: [statsd]
      exporters: [otlphttp/couchbase]
      processors: [memory_limiter, batch]
```

Save this as your custom config and point `CUSTOM_OTELCOL_CONFIG_FILE` at it
(see
[custom collector config](./opentelemetry-collector.md#custom-collector-config)).

### Standalone mode

In standalone mode `metrics` is a plain pipeline, so add the receiver to it.
Repeat `otlp/cbt` because the list is replaced, not appended:

```yaml
receivers:
  statsd:
    endpoint: 0.0.0.0:8125
    enable_simple_tags: true
service:
  pipelines:
    metrics:
      receivers: [otlp/cbt, statsd]
```

## Span metrics for Datadog traces

Datadog traces can feed the span metrics connector like any other trace source.
See [span metrics](./opentelemetry-collector.md#span-metrics) for the
configuration and for where to list the `datadog` receiver.
