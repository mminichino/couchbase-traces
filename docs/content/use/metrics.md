---
title: Metrics
description:
  How Couchbase Traces stores OpenTelemetry metrics and how to chart gauges,
  sums, histograms, and exponential histograms.
sidebar_position: 10
---

# Metrics

Couchbase Traces ingests all five OpenTelemetry metric kinds. Each kind is
stored in its own collection, and you chart them from a metric source in the
[chart explorer](./chart-explorer.md) or on a [dashboard](./dashboards.md).
There is no separate metrics page: you pick a metric inside the chart editor.

This page explains how each kind is stored, which aggregations are valid for it,
and how temporality affects the numbers. For the full field list of each
collection, see the [data model reference](../reference/data-model.md). To send
metrics, see [OpenTelemetry collector](../ingest/opentelemetry-collector.md).

## How metrics are stored

Ingestion writes one document per OpenTelemetry data point. The kind of the
metric decides the collection:

| OpenTelemetry kind    | Collection                           | Value fields                                                                                                                                                     |
| --------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gauge                 | `otel_metrics_gauge`                 | `Value`                                                                                                                                                          |
| Sum                   | `otel_metrics_sum`                   | `Value`, `AggregationTemporality`, `IsMonotonic`                                                                                                                 |
| Histogram             | `otel_metrics_histogram`             | `Count`, `Sum`, `Min`, `Max`, `BucketCounts`, `ExplicitBounds`, `AggregationTemporality`                                                                         |
| Exponential histogram | `otel_metrics_exponential_histogram` | `Count`, `Sum`, `Min`, `Max`, `Scale`, `ZeroCount`, `PositiveOffset`, `PositiveBucketCounts`, `NegativeOffset`, `NegativeBucketCounts`, `AggregationTemporality` |
| Summary               | `otel_metrics_summary`               | `Count`, `Sum`, `ValueAtQuantiles` (a list of `Quantile` and `Value` pairs)                                                                                      |

Every document also carries `MetricName`, `MetricDescription`, `MetricUnit`,
`Attributes` (the data point attributes), `ResourceAttributes`, the scope
fields, `ServiceName`, `StartTimeUnix`, `TimeUnix`, and `Flags`. Gauge, sum,
histogram, and exponential histogram documents also carry `Exemplars`.

Notes on stored values:

- `Value` is taken from the data point's double value when present, otherwise
  from its integer value.
- `AggregationTemporality` is stored as the OpenTelemetry number: `1` is delta,
  `2` is cumulative, and `0` means the sender did not set it.
- Non-finite numbers (`NaN`, infinity) are stored as `null` in `Value` and in
  histogram bounds, and as `0` in `Sum`, `Min`, and `Max`.
- Retention is set by the `CBT_METRICS_TTL` environment variable. See the
  [data model reference](../reference/data-model.md).

A metric with no data kind (no gauge, sum, histogram, exponential histogram, or
summary payload) is rejected at ingestion with the reason `metric_without_data`.

## Set up a metric source

A metric source maps each kind to a collection. In the source form, the **Gauge
Table**, **Sum Table**, **Histogram Table**, **Exponential Histogram Table**,
and **Summary Table** fields each take the collection for that kind. A kind with
no table cannot be charted. The form notes that exponential histogram and
summary data are not yet fully supported.

## Chart a metric

1. Open the [chart explorer](./chart-explorer.md), or add a tile to a
   [dashboard](./dashboards.md).
2. Select your metric source.
3. In the series editor, choose the aggregation and then the metric. The metric
   field is a searchable select labeled **Search metrics...** whose entries show
   the kind in parentheses, for example `http.server.duration (Histogram)`.
4. Optionally add a filter and a group by, then run the chart.

The metric you pick determines the kind, so the aggregation list changes with
it.

### Browse metrics

Next to the metric select, the **Browse metrics** button opens a metric
explorer. The explorer lists the metric names it finds, either as a **Tree**
(grouped by the dots in the name) or a flat **List**, with a **Search
metrics...** box. Select a metric to see its kind, description, unit, and the
services that report it, plus its **Tags** (the data point attributes). Open a
tag to see its values and add a filter or a group by from it. Staged clauses are
shown under **Applying with** before you click **Use this metric**, which fills
in the metric, kind, filter, and group by in the series editor.

To keep the catalog query cheap, the explorer looks at a window of one to three
days taken from the chart's time range (the last day when there is none), reads
up to 3,000 metric names per kind, and stops after 8 seconds. If a metric does
not appear in the browser, type its exact name in the **Search metrics...**
select; the select queries the collection for names that were not listed.

## Aggregations by kind

| Kind                  | Aggregations offered in the editor                                                                                                     | Default         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Gauge                 | Count of Events, Sum, 99th Percentile, 95th Percentile, 90th Percentile, Median, Average, Maximum, Minimum, Count Distinct, Any        | Average         |
| Sum                   | The gauge list, plus **Increase**                                                                                                      | Sum             |
| Histogram             | Count of Events, 99th Percentile, 95th Percentile, 90th Percentile, Median                                                             | 95th Percentile |
| Exponential histogram | Same as histogram                                                                                                                      | 95th Percentile |
| Summary               | Not available in the editor. Summary data is ingested and stored, but the metric catalog and chart editor do not list summary metrics. | Not applicable  |

The **Custom** aggregation is hidden for metric sources.

### Gauge

A gauge records a value at a point in time, such as memory in use or queue
depth. For each chart interval, Couchbase Traces first takes the latest `Value`
of each series (a series is a unique combination of resource, scope, and data
point attributes). It then applies your aggregation across series. For example,
**Average** with a group by on `service.name` shows the average of the latest
reading from each series in each service.

Gauge series also show a **Delta** checkbox. The setting is saved with the chart
and changes the default series name to `<aggregation>(delta(<metric>))`. In this
release it does not change the query that runs, so it does not change the
plotted values.

### Sum

A sum records a running total, usually a counter. The chart uses the rate of
change per interval rather than the raw running total:

- For **delta** temporality (`1`), each stored `Value` is already the increase
  since the last report, so it is used directly.
- For **cumulative** temporality (and any other value, including unset), the
  increase is the difference between a point and the previous point of the same
  series. If the value goes down, which happens when a counter resets after a
  restart, the increase for that point is `0` rather than a negative number. The
  first point of a series has no previous point and contributes nothing, so
  Couchbase Traces reads one interval before the chart's start to avoid a gap at
  the left edge.

Couchbase Traces adds up the increases of each series within the chart interval,
then applies your aggregation across series. **Increase** and **Sum** both add
them up, so the chart shows how much the counter grew in each interval. The
other aggregations, such as **Average** and **Maximum**, apply to the per-series
increase of each interval.

### Histogram

A histogram records how many measurements fell into each explicit bucket.
Couchbase Traces converts the bucket counts into the increase per interval, in
the same way as for sums, and handles delta and cumulative data. A cumulative
series that resets, or whose bucket bounds change, restarts from the new counts
rather than producing negative values.

- **Count of Events** is the number of measurements recorded in the interval.
- The percentile aggregations estimate the value below which that share of
  measurements fell, using the bucket bounds. The estimate is only as precise as
  the bucket layout, so choose bucket bounds that bracket the values you care
  about.

### Exponential histogram

An exponential histogram stores buckets whose widths grow by a fixed factor set
by `Scale`. When series in one chart use different scales, Couchbase Traces
rescales them to the coarsest scale before combining them. **Count of Events**
and the percentile aggregations behave as for explicit histograms, and
temporality is handled the same way. A cumulative series resets when its
`StartTimeUnix` changes or its count decreases.

### Summary

A summary stores precomputed quantiles (`ValueAtQuantiles`) with a `Count` and
`Sum`. Summaries are ingested and stored in `otel_metrics_summary`. They are not
offered in the metric picker or aggregation list. Use a histogram if you need to
chart percentiles over time.

## Temporality

OpenTelemetry sends sums and histograms with one of two temporalities:

| Temporality | Stored value | Meaning of each point                 |
| ----------- | ------------ | ------------------------------------- |
| Delta       | `1`          | The change since the previous report. |
| Cumulative  | `2`          | The total since `StartTimeUnix`.      |

You do not choose the temporality when charting. Couchbase Traces reads
`AggregationTemporality` on each document and computes the increase accordingly,
so one chart can combine delta and cumulative series for the same metric name.

Gauges and summaries have no temporality.

## Related pages

- [Chart explorer](./chart-explorer.md) to build and save charts.
- [Dashboards](./dashboards.md) to place metric charts on a dashboard.
- [Alerts](./alerts.md) to alert when a metric chart crosses a threshold.
- [Kubernetes](./kubernetes.md) for the preset views built on metrics.
