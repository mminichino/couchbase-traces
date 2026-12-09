---
title: Chart explorer
description:
  Build time series, tables, pies, bars, numbers, heatmaps and more from logs,
  traces, metrics and sessions, and choose from every aggregation.
sidebar_position: 6
---

# Chart explorer

The chart explorer is a query builder for charts. You pick a data source, choose
one or more aggregations, optionally group the result, and Couchbase Traces runs
a SQL++ query against Couchbase and draws the result. Open it from the **Chart
Explorer** entry in the left navigation (the page lives at `/chart`).

![The chart explorer showing a time series chart and the series editor](/img/screenshots/charts/explorer.png)

The explorer uses the same editor as the tile editor on
[dashboards](./dashboards.md), so anything you learn here applies there too.

## Build a chart

1. Choose a **Data source**. Log, trace, session and metric sources are offered.
   Heatmaps and the **Search** and **Patterns** types restrict the list, see
   [Chart types](#chart-types).
2. Choose a chart type tab: **Time Series**, **Table**, **Number**, **Bar**,
   **Pie**, **Search**, **Heatmap**, **Patterns** or **Markdown**.
3. Configure the series: an aggregation, the value to aggregate, and an optional
   **Where** filter.
4. Optionally add a **Group By**, and set the time range and granularity.
5. Select **Run**. The explorer also runs the default chart once when the page
   opens.

The default chart is a time series of **Count of Events** over **Past 1h**. The
whole chart definition is stored in the page URL (the `config` query parameter),
so you can bookmark or share the link to share the exact chart.

If an AI assistant is configured on the server (the `ANTHROPIC_API_KEY`
environment variable), press `a` to open the assistant box above the editor.
Describe the chart you want and it fills in the form for you.

## Chart types

| Tab             | What it draws                                | Notes                                                                                      |
| --------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Time Series** | One line per series or group over time.      | A display switcher in the preview toggles between line, stacked bar and stacked line.      |
| **Table**       | One row per group with a column per series.  | Supports **Having**, **ORDER BY** and per-column colors.                                   |
| **Number**      | A single value.                              | Up to two series (a ratio of the two), or exactly one formula.                             |
| **Bar**         | One bar per group.                           | One series. Supports **ORDER BY** and a **Series Limit**.                                  |
| **Pie**         | One slice per group.                         | One series. Supports **ORDER BY** and a **Series Limit**.                                  |
| **Search**      | A list of raw rows.                          | Uses a select list and a filter instead of aggregations. Not available for metric sources. |
| **Heatmap**     | A grid of cells colored by count or value.   | See [Heatmaps](#heatmaps).                                                                 |
| **Patterns**    | Clusters similar log messages into patterns. | See [event patterns](./event-patterns.md). Not available for metric sources.               |
| **Markdown**    | Rich text.                                   | Does not query data. Used for notes on dashboards.                                         |

Behind the tabs there are eleven stored display types: `line`, `stacked_bar`,
`stacked_line`, `table`, `pie`, `bar`, `number`, `search`, `heatmap`, `markdown`
and `event_patterns`. The three time series types share the **Time Series** tab.

### Heatmaps

A heatmap has two modes, chosen with a control in the editor:

- **Distribution** buckets each event by a value such as span duration. Color
  shows how many events fall in each bucket. Distribution heatmaps work on trace
  sources.
- **Series** draws one row per group. Color shows the aggregated value. Series
  heatmaps work on trace, log and metric sources.

Open **Display Settings** to switch the vertical scale between **Linear** and
**Log**.

## Series

Each series is one aggregation. Table and time series charts accept as many
series as you need with **Add Series**. Bar, pie and heatmap charts take a
single series, and a **Number** chart takes up to two unless it uses a formula.

A series has these parts:

| Field       | Meaning                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Aggregation | How to combine events in a bucket or group. See [Aggregations](#aggregations).                                                       |
| Value       | The column or SQL++ expression to aggregate, labeled **SQL Column**. Hidden for **Count of Events** and for metric sources.          |
| **Where**   | A filter applied to this series only. Choose Lucene or SQL syntax. See [Search](./search.md#writing-a-filter) for the filter syntax. |
| Alias       | An optional display name for the series.                                                                                             |
| **Delta**   | Metric sources, gauge metrics only. Charts the change between samples.                                                               |

With a metric source you pick a metric name and type instead of a value
expression. Use the **Browse metrics** button to search the available metrics.
See [metrics](./metrics.md) for the metric types.

### Group by, having and order by

- **Group By** is a comma-separated list of columns or expressions. It is
  offered when the chart has one series (and is not a **Number** chart). Time
  series charts draw one line per group, bar and pie charts one bar or slice per
  group, and tables one row per group. For metric sources the list of suggested
  columns is the set shared by every series.
- **Having** filters groups after aggregation, for example `count() > 100`. It
  is offered on **Table** charts with a single series.
- **ORDER BY** orders the groups of **Table**, **Bar** and **Pie** charts. When
  empty, the default order is by the group by value.
- **Series Limit** in **Display Settings** keeps the groups with the largest
  values. See [Display settings](#display-settings).

### Ratios

When a chart has exactly two series, turn on **As Ratio** to divide the first
series by the second. On metric sources with a Group By, the **Share of total**
switch changes the ratio from per-group to each group's share of the blended
rate.

### Formulas

On log, trace and metric sources, **Time Series**, **Table** and **Number**
charts offer **Add Formula**. A formula is arithmetic over the series, where `A`
is the first series, `B` is the second, and so on. Each series shows its letter
in a badge.

```text
A / (A + B) * 100
```

A formula supports numbers, series letters `A` to `Z`, parentheses, unary minus
and the operators `+`, `-`, `*` and `/`. It cannot contain functions or raw SQL,
and is limited to 1,024 characters. Formulas and **As Ratio** are mutually
exclusive. A **Number** chart takes exactly one formula. Turn off **Show input
series** to hide the underlying series and show only the formula result.

## Aggregations

The aggregation menu offers the options below. Percentiles are shown in the form
as one menu choice each and are stored as a `quantile` with a level.

| Menu label          | Stored as                | Meaning                                                                                                          |
| ------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Count of Events** | `count`                  | Number of events.                                                                                                |
| **Sum**             | `sum`                    | Sum of the value.                                                                                                |
| **99th Percentile** | `p99` (`quantile`, 0.99) | Value below which 99 percent of events fall.                                                                     |
| **95th Percentile** | `p95` (`quantile`, 0.95) | The 95th percentile.                                                                                             |
| **90th Percentile** | `p90` (`quantile`, 0.90) | The 90th percentile.                                                                                             |
| **Median**          | `p50` (`quantile`, 0.50) | The 50th percentile.                                                                                             |
| **Average**         | `avg`                    | Mean of the value.                                                                                               |
| **Maximum**         | `max`                    | Largest value.                                                                                                   |
| **Minimum**         | `min`                    | Smallest value.                                                                                                  |
| **Count Distinct**  | `count_distinct`         | Number of distinct values.                                                                                       |
| **Any**             | `any`                    | One value from the group. The result is not guaranteed to be the same between runs and is currently the minimum. |
| **Increase**        | `increase`               | Per-bucket increase of a counter. Offered only for Sum (counter) metrics.                                        |
| **Custom**          | `none`                   | Uses the value expression as written, with no aggregate. Not offered for metric sources.                         |

Two more aggregation functions exist in the chart schema but are not in the
menu: `last_value`, used by preset dashboards such as
[Kubernetes](./kubernetes.md), and `histogram`, used internally by preset
dashboards.

Metric sources restrict the menu by metric type: histogram and exponential
histogram metrics offer only **Count of Events** and the four percentile
choices, and **Increase** appears only for Sum metrics.

### SQL++ mapping

For log, trace and session sources, the aggregations render to the following
SQL++. `x` is the value expression, and `cond` is the series **Where** filter
compiled to SQL++. Values are always bound as named parameters. For the
functions used in generated queries, see the
[SQL++ function reference](../reference/sqlpp-functions.md).

| Aggregation                             | Without a series filter                                                                                                                                                                                                       | With a series filter                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `count`                                 | `COUNT(*)`                                                                                                                                                                                                                    | `COUNT(CASE WHEN cond THEN 1 END)`                       |
| `sum`                                   | `SUM(TONUMBER(x))`                                                                                                                                                                                                            | `IFNULL(SUM(CASE WHEN cond THEN TONUMBER(x) END), 0)`    |
| `avg`                                   | `AVG(TONUMBER(x))`                                                                                                                                                                                                            | `AVG(CASE WHEN cond THEN TONUMBER(x) END)`               |
| `min`                                   | `MIN(x)`                                                                                                                                                                                                                      | `MIN(CASE WHEN cond THEN x END)`                         |
| `max`                                   | `MAX(x)`                                                                                                                                                                                                                      | `MAX(CASE WHEN cond THEN x END)`                         |
| `count_distinct`                        | `COUNT(DISTINCT x)`                                                                                                                                                                                                           | `COUNT(DISTINCT CASE WHEN cond THEN x END)`              |
| `quantile` (`p50`, `p90`, `p95`, `p99`) | Sorted numeric array from `ARRAY_AGG`, with linear interpolation between neighbors at the level.                                                                                                                              | The same, with the condition applied inside `ARRAY_AGG`. |
| `any`                                   | `MIN(x)`                                                                                                                                                                                                                      | `MIN(x)`                                                 |
| `last_value`                            | `MAX([timestamp, x])[1]`                                                                                                                                                                                                      | `MAX([timestamp, x])[1]`                                 |
| `increase`                              | Sum metrics only. Sums the per-sample increase in each bucket: for delta temporality the sample value, for cumulative counters the difference from the previous sample, floored at zero so counter resets do not go negative. | The same, with the condition applied.                    |
| `none`                                  | `x`                                                                                                                                                                                                                           | `x`                                                      |

When a source has a sample weight expression, `count` becomes
`SUM(GREATEST(TONUMBER(weight), 1))` and `sum` multiplies each value by the
weight. Other aggregations do not support a sample weight. Metric sources are
rendered by per-type queries (gauge, sum, histogram, exponential histogram and
summary) rather than this table.

## Time bucketing and granularity

Time series charts group events into fixed buckets by timestamp. Bucketing uses
`MILLIS_TO_UTC(FLOOR(millis / bucketMs) * bucketMs, ...)`, with
`DATE_TRUNC_MILLIS` for week and month buckets, and all buckets are in UTC.

The granularity menu offers:

| Option                     | Bucket size                            |
| -------------------------- | -------------------------------------- |
| **Auto Granularity**       | Chosen from the time range, see below. |
| **30 Seconds Granularity** | 30 seconds                             |
| **1 Minute Granularity**   | 1 minute                               |
| **5 Minutes Granularity**  | 5 minutes                              |
| **10 Minutes Granularity** | 10 minutes                             |
| **15 Minutes Granularity** | 15 minutes                             |
| **30 Minutes Granularity** | 30 minutes                             |
| **1 Hour Granularity**     | 1 hour                                 |
| **12 Hours Granularity**   | 12 hours                               |
| **1 Day Granularity**      | 1 day                                  |
| **7 Day Granularity**      | 7 days                                 |

With **Auto Granularity** the explorer aims for at most 60 buckets and picks the
smallest standard size that fits: 15 seconds, 30 seconds, 1 minute, 5 minutes,
15 minutes, 30 minutes, 1 hour, 2 hours, 6 hours, 12 hours, 1 day, 2 days, 7
days or 30 days. Metric sources can set a minimum automatic granularity so
buckets are never smaller than the scrape interval.

The granularity menu appears for **Time Series** and **Heatmap** charts. The
time range picker works as it does in [search](./search.md#time-range-picker).

## Display settings

Select **Display Settings** to open the drawer. The options depend on the chart
type.

| Setting                              | Applies to               | Meaning                                                                                          |
| ------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------ |
| **Show Complete Intervals**          | Time charts              | Aligns the time range to bucket boundaries so the first and last bucket are full. On by default. |
| **Fill Missing Intervals with Zero** | Time charts              | Draws zero instead of a gap for empty buckets.                                                   |
| **Compare to Previous Period**       | Time charts              | Overlays the previous period of the same length.                                                 |
| **Fit Y-Axis to Data**               | Line charts              | Starts the y-axis at the minimum of the data instead of zero.                                    |
| **Line interpolation**               | Line charts              | **Smooth**, **Linear** or **Step**.                                                              |
| **Series Limit**                     | Time, bar and pie charts | Keeps the series with the largest values. The default is 250, and `0` means unlimited.           |
| **Display Group By Columns on Left** | Tables                   | Moves group columns to the left.                                                                 |
| **Alternate Row Background**         | Tables                   | Shades alternate rows.                                                                           |
| Heatmap scale                        | Heatmaps                 | **Linear** or **Log**.                                                                           |

## Builder and SQL modes

For **Table**, **Time Series**, **Number**, **Bar** and **Pie** charts, a toggle
at the top of the editor switches between **Builder** and **SQL**. Switching to
**SQL** carries the builder chart over as a SQL++ template. In SQL mode you
write the statement yourself, with these macros expanded before the query runs:

| Macro                                                              | Expands to                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `$__sourceTable`                                                   | The keyspace of the selected source.                                                                                |
| `$__filters`                                                       | The chart's dashboard filters, or `TRUE` when there are none.                                                       |
| `$__timeFilter(col)`                                               | A predicate limiting `col` to the time range. The `_ms` form, `$__timeFilter_ms(col)`, keeps millisecond precision. |
| `$__dateFilter(col)`                                               | A predicate limiting the date part of `col` to the time range.                                                      |
| `$__dateTimeFilter(dateCol, timeCol)` or `$__dt(dateCol, timeCol)` | Both a date and a time predicate.                                                                                   |
| `$__timeInterval(col)`                                             | The bucket of `col` for the chart granularity. The `_ms` form is also available.                                    |
| `$__fromTime`, `$__toTime`                                         | Start and end of the range as ISO timestamps. The `_ms` forms keep milliseconds.                                    |
| `$__interval_s`                                                    | The bucket size in seconds.                                                                                         |

The named parameters `$startDateMilliseconds`, `$endDateMilliseconds` and
`$intervalSeconds` are also bound.

## Save and share

The explorer does not store charts on its own. To keep a chart:

- **Dashboard.** Select the three-dot menu next to **Run**, choose **Save to
  Dashboard**, and pick an existing dashboard or **Create New Dashboard**. The
  chart becomes a tile. See [dashboards](./dashboards.md).
- **Alert.** On chart types that support alerts, open the alert panel in the
  editor to set a threshold. In the explorer the button is labeled **Create
  alert**, and it saves an alert that carries the chart's query. See
  [alerts](./alerts.md).
- **Link.** Copy the page URL, which holds the entire chart configuration.
