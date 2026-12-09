---
title: Traces
description:
  Search spans, read a trace in the waterfall, explore the service map, and
  correlate logs with traces in Couchbase Traces.
sidebar_position: 9
---

# Traces

Couchbase Traces stores OpenTelemetry spans in a trace source. You can search
spans on the search page, open any span to see its whole trace as a waterfall,
and view how services call each other on the service map. When a trace source is
linked to a log source, the waterfall also shows the logs that were written
during the trace.

This page assumes you have a trace source and data flowing into it. To send
spans, see the pages under [Ingest](../ingest/opentelemetry-collector.md). For
the span document shape, see the
[data model reference](../reference/data-model.md). For general search syntax,
see [Search](./search.md).

## Search spans

1. Open **Search** and select your trace source in the source picker.
2. Enter a Lucene or SQL filter, choose a time range, and run the search. The
   query bar works the same way as it does for logs.
3. Use the filter sidebar to narrow results by field values.

![The search page showing a list of spans from a trace source](/img/screenshots/traces/span-search.png)

### Show only root spans

When the trace source has a **Parent Span Id Expression** configured, the filter
sidebar shows a **Root Spans Only** checkbox. Hover over it to read the tooltip:
"Only show root spans (spans with no parent span)." Selecting it adds a filter
that keeps only spans with an empty parent span ID, which gives you one row per
trace. Clear the checkbox to see every span.

If you do not see the checkbox, edit the trace source and set the parent span ID
expression. See [Link a trace source to logs](#link-a-trace-source-to-logs) for
where to edit sources.

## Open a trace

Click a span row to open the row detail panel. For a span, the panel has a
**Trace** tab, which is the waterfall. Other tabs that can appear are:

| Tab                     | When it appears                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Trace**               | The row belongs to a trace source.                                                                                                |
| **Trace Logs**          | The row has a trace ID and a log source is linked to the trace (see [Link a trace source to logs](#link-a-trace-source-to-logs)). |
| **Service Map**         | The row has a trace ID and a trace source. It shows the map for this one trace.                                                   |
| **Surrounding Context** | Always. Shows rows near the selected row in time.                                                                                 |
| **Session Replay**      | The row carries a session ID. See [Session replay](./session-replay.md).                                                          |
| **Infrastructure**      | The row has Kubernetes context. See [Kubernetes](./kubernetes.md).                                                                |

## Read the waterfall

The waterfall shows every span in the trace on a shared timeline. Each row is
one span, indented under its parent. The bar shows when the span started and how
long it ran.

![The trace waterfall showing nested spans on a timeline](/img/screenshots/traces/waterfall.png)

At the top of the waterfall you see the number of items, the number of errors,
and the total duration of the trace. Below that:

- **Show:** chips turn row types on and off. **Spans** is always available.
  **Logs** appears only when a log source is linked to the trace source. **Span
  events** shows or hides the events recorded on spans.
- **Show Filters** and **Hide Filters** toggle the **Spans filter** and, when
  logs are shown, the **Logs filter**. Use them to narrow the rows inside the
  waterfall without leaving the trace.
- The expand and collapse buttons are labeled **Expand +1 level**, **Collapse +1
  level**, **Expand all**, and **Collapse all**. Use them to open or close
  parent spans by tree level.
- A minimap above the timeline shows the whole trace so you can move around a
  long one.

Bar colors:

- Error spans and error logs are red. A span is an error when its status code is
  an error code.
- Logs correlated with the trace are green unless they are errors.
- All other spans take a color per service.

Click a row in the waterfall to open that span (or log) in the row detail panel,
with all of its fields and attributes.

### Waterfall limits

The waterfall loads at most 50,000 span rows on each side of the span you opened
(50,000 earlier in time and 50,000 later). If either side has more, the view is
truncated and the total duration is shown with a trailing `+` to mark it as a
lower bound. Narrow the time range, or use the filters, to see a specific part
of a very large trace.

## Correlate logs and traces

Correlation is bidirectional. It relies on the trace ID being present on both
the span and the log record. In the OpenTelemetry model, a log record that was
emitted inside an active span carries that span's trace ID and span ID.

**From a log to its trace.** Open a log row. When the log has a trace ID and a
trace source is linked to the log source, a **View Trace** button appears in the
row detail header. The first time it appears, a one-time callout points it out;
choose **Got it** to dismiss the callout. Click it to open the trace waterfall
for that trace ID.

**From a trace to its logs.** With a log source linked to the trace source:

- The waterfall shows a **Logs** chip, and logs from the same trace appear
  inline between spans, ordered by time.
- The row detail panel for a span shows a **Trace Logs** tab with the logs of
  the trace.

If the log source and trace source are not linked, neither feature appears, even
when the data contains trace IDs.

## Link a trace source to logs

Correlation settings are source settings, so you configure them where you manage
sources. You need permission to edit sources for your team.

1. Open team settings and select the **Data** tab. The **Sources** section lists
   your sources. You need read access to sources to see the tab and edit access
   to change them. See [Role-based access control](../administer/rbac.md).
2. Edit your trace source.
3. Set **Correlated Log Source** to the log source that holds the logs for the
   same services. This field is optional.
4. Optionally set **Correlated Session Source** (to open session replay from a
   trace) and **Correlated Metric Source**.
5. Save the source.

Then edit the log source and set **Correlated Trace Source** to the trace
source. This second link is what enables the **View Trace** button on log rows.

The trace source form also has a **Trace Id Expression** setting that tells
Couchbase Traces which field holds the trace ID. Leave it at its default unless
your data stores the trace ID in a different field.

## Service map

The service map draws services as nodes and the calls between them as edges.
Open **Service map** in the left navigation. The navigation item carries a
**Beta** badge, so layout and metrics can change between releases.

![The service map showing services and the calls between them](/img/screenshots/traces/service-map.png)

### How edges are built

The map is computed from spans in the selected time range. A call between two
services is found by joining spans on trace ID:

- A **Server** or **Consumer** span in one service.
- Whose parent span is a **Client** or **Producer** span in another service.

The span kind and service name come from the source's **Span Kind Expression**
and **Service Name Expression** settings. Spans with no matching client and
server pair do not produce an edge, so a map needs spans that set the span kind
correctly.

### Controls

- **Source** picker: choose the trace source.
- **Service filter**: a multi-select that defaults to **All Services**. Pick
  services to restrict the map.
- **Where filter**: a Lucene or SQL filter on spans, for example
  `http.method:GET`.
- **Sampling**: the slider offers 1%, 5%, 10%, 50%, and 100%. The default is
  10%. Sampling keeps only the traces whose trace ID hash falls in the sample,
  so each sampled trace is complete. Request and error counts are multiplied
  back up by the sampling factor, so they are estimates unless the slider is at
  100%. The last value you choose is remembered in your browser.
- **Time range**: the default is the past hour.

The metric toggle at the top right of the map colors the nodes and edges by one
metric at a time:

| Metric         | What it shows                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Error rate** | The share of incoming requests that errored. The color scale uses fixed thresholds (1% and 5%), so a color means the same thing on every map. |
| **Latency**    | The p95 duration of incoming requests. Disabled when the source has no duration data.                                                         |
| **Throughput** | Requests per second over the time range.                                                                                                      |

Hover over a node to see its incoming request count, error percentage, latency
percentiles (p50, p95, and p99), and throughput. From the hover card you can
jump to span search filtered to that service's server and consumer spans, or
scope the map to that service and its immediate dependencies.

### Service map for one trace

The **Service Map** tab in the row detail panel draws the same kind of map for a
single trace. Request counts are exact for a single trace, and throughput is not
shown because a rate has no meaning for one trace.

## Related pages

- [Search](./search.md) for the query bar and filter sidebar.
- [Live tail](./live-tail.md) to follow logs as they arrive.
- [Session replay](./session-replay.md) to see what a user did during a slow or
  failed trace.
- [Concepts](../getting-started/concepts.md) for sources, teams, and the data
  model overview.
