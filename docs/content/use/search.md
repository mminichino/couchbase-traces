---
title: Search
description:
  Search logs and spans with Lucene or SQL filters, narrow results with the
  field sidebar, and inspect events in the row detail panel.
sidebar_position: 1
---

# Search

The search page is where you look at raw events: logs and spans stored in a
source. You choose a source, set a time range, write a filter, and read the
matching rows. From the same page you can follow a live stream of new events,
group the histogram, mine event patterns, compare slow spans with fast ones, and
save the whole view for later.

![Search results with the histogram, field sidebar, and results table](/img/screenshots/search/results.png)

This page assumes you already have a source with data. To get data in, see the
pages under [Ingest](../ingest/opentelemetry-collector.md). For how sources and
events are modeled, see [Concepts](../getting-started/concepts.md).

## The search bar

The top of the page has these controls:

- **Source**: the log or trace source to search.
- **SELECT**: the columns to show in the results table.
- **WHERE**: the filter, written in Lucene or SQL. A language switch on the
  input toggles between the two.
- **ORDER BY**: the sort order. You can also sort by selecting a column header
  in the results table.
- **Time range**: the time picker. See [Time range picker](#time-range-picker).
- **Search**: runs the query. The button is highlighted when you have edited the
  form since the last run.

The page keeps its state in the URL, including the source, filter, language,
columns, sort order, time range, histogram group by, and analysis mode. You can
share a link to a search or reload without losing your place.

### Keyboard shortcuts

| Key                  | Where            | Action                                                                                                             |
| -------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `/` or `s`           | Search page      | Focuses the WHERE input.                                                                                           |
| `d`                  | Search page      | Opens or closes the time picker.                                                                                   |
| `Enter`              | Time picker      | Applies a custom time range.                                                                                       |
| `Cmd+F` or `Ctrl+F`  | Results table    | Opens find-in-table. `Enter` jumps to the next match, `Shift+Enter` to the previous one, and `Esc` closes the bar. |
| `j`, `Down`, `Right` | Results table    | Moves to the next row.                                                                                             |
| `k`, `Up`, `Left`    | Results table    | Moves to the previous row.                                                                                         |
| `Esc`                | Row detail panel | Steps back to the previous panel level, or closes the panel.                                                       |

The single-key shortcuts are ignored while you type in an input.

## Writing a filter

The WHERE input accepts one of two languages. Both are compiled into SQL++
conditions with named parameters, so values you type are never concatenated into
the query text.

- **Lucene** is a compact `field:value` syntax.
- **SQL** is a SQL++ boolean expression, as you would write after `WHERE`.

Open the **Search Syntax Reference** from the WHERE input for a searchable list
of examples in the selected language.

### Lucene syntax

| Goal                         | Example                                                                  | Notes                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Exact match on a field       | `ServiceName:"api"`                                                      | A quoted value on a named field is an equality test.                                                                             |
| Substring match on a field   | `ServiceName:api`                                                        | An unquoted value on a string field is a case-insensitive substring match. On a numeric or boolean field it is an equality test. |
| Phrase on the default column | `"connection refused"`                                                   | With no field, the search runs against the source's default body column.                                                         |
| Term on the default column   | `timeout`                                                                | When the default column is covered by a full-text index, a bare term uses it. Otherwise it is a substring match.                 |
| Prefix                       | `auth-*`                                                                 | Values that start with `auth-`.                                                                                                  |
| Suffix                       | `*-auth`                                                                 | Values that end with `-auth`.                                                                                                    |
| Contains                     | `*checkout*`                                                             | Values that contain `checkout`.                                                                                                  |
| Inclusive range              | `Duration:[100 TO 500]`                                                  | `>= 100 AND <= 500`.                                                                                                             |
| Exclusive range              | `Duration:{100 TO 500}`                                                  | `> 100 AND < 500`.                                                                                                               |
| Open-ended range             | `Duration:[100 TO *]` or `Duration:[* TO 500]`                           | Use `*` for an unbounded end.                                                                                                    |
| Date or string range         | `Timestamp:[2024-01-01 TO 2024-06-01]`                                   |                                                                                                                                  |
| Comparison                   | `Duration:>1000000`, `Duration:>=100`, `Duration:<500`, `Duration:<=500` |                                                                                                                                  |
| AND, OR                      | `ServiceName:api AND SpanName:checkout`                                  | Operators are uppercase.                                                                                                         |
| NOT                          | `NOT ServiceName:healthcheck` or `-ServiceName:healthcheck`              | `-` is shorthand for `NOT`.                                                                                                      |
| Several values for one field | `ServiceName:(api OR worker)`                                            |                                                                                                                                  |
| Grouping                     | `(ServiceName:api OR ServiceName:worker) AND StatusCode:500`             |                                                                                                                                  |
| Field exists                 | `StatusCode:*`                                                           | The field is present and not empty.                                                                                              |
| Field is absent              | `-Body:*`                                                                | The field is missing, null, or empty.                                                                                            |
| Map or attribute key         | `LogAttributes.http.method:POST`                                         | Dotted path into a map or JSON column. An unquoted value without wildcards is an exact match.                                    |
| Array element                | `Events.Name:"exception"`                                                | True when any element of the array matches.                                                                                      |

### SQL syntax

| Goal                                  | Example                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| Exact match                           | `ServiceName = 'api'`                                                           |
| Exact phrase                          | `Body = 'connection refused'`                                                   |
| Substring, case-insensitive           | `Body ILIKE '%timeout%'`                                                        |
| Substring, case-sensitive             | `Body LIKE '%timeout%'`                                                         |
| Prefix                                | `ServiceName LIKE 'auth-%'`                                                     |
| Full-text search (needs a text index) | `hasAllTokens(Body, 'connection timeout')`                                      |
| Regular expression                    | `match(SpanName, '^/api/(checkout\|payment)/.*')`                               |
| AND, OR                               | `ServiceName = 'api' AND SpanName = 'checkout'`                                 |
| One of several values                 | `ServiceName IN ('api', 'worker')`                                              |
| Exclude a value                       | `ServiceName != 'healthcheck'`                                                  |
| Nested logic                          | `(StatusCode = 500 OR StatusCode = 503) AND ServiceName = 'api'`                |
| Numeric comparison                    | `Duration > 1000000`                                                            |
| Range, inclusive                      | `Duration BETWEEN 100 AND 1000`                                                 |
| Math in a condition                   | `Duration / 1e6 > 100`                                                          |
| Field exists                          | `notEmpty(StatusCode)`                                                          |
| Field is absent                       | `empty(Body)`                                                                   |
| Map key                               | `LogAttributes['http.method'] = 'POST'` or `LogAttributes.http.method = 'POST'` |
| Array contains                        | `has(Events.Name, 'exception')`                                                 |

The helpers `hasAllTokens`, `match`, `has`, `empty`, and `notEmpty` are
translated to SQL++. See the
[SQL++ functions reference](../reference/sqlpp-functions.md) for the functions
you can use in expressions.

### How SQL filters differ from Lucene

- Lucene is field-oriented. Bare terms, wildcards, and ranges are expanded into
  the right comparison, `LIKE`, or full-text predicate for you, and a term with
  no field searches the source's default body column.
- SQL is the expression itself, so you control the operators and can use
  arithmetic and functions. Nothing is searched implicitly: every condition
  names a column.
- A SQL filter is validated as a single expression before it runs. Statements,
  subqueries, set operations, and references to other keyspaces are rejected.
- Switching language does not translate your text. Rewrite the filter after you
  switch.

## Time range picker

Select the time input at the top of the page, or press `d`, to open the picker.

- **Relative ranges**: Last 1 minute, 5 minutes, 15 minutes, 30 minutes, 45
  minutes, 1 hour, 3 hours, 6 hours, 12 hours, 1 day, 2 days, 7 days, 14 days,
  and 30 days.
- **Time range**: enter an absolute start time and end time.
- **Around a time**: enter a time and a window of 30 seconds, 1 minute, 5
  minutes, 15 minutes, 30 minutes, 1 hour, 3 hours, 6 hours, or 12 hours.

The **Live tail ranges** switch is described in [Live tail](./live-tail.md).

## Histogram

Above the results table, the histogram shows how many events matched over time.

- **Group by** splits the bars by a field. For log sources the default is the
  source's severity expression, and for trace sources it is the status code
  expression. The picker has a **Fields** mode, where you choose fields from a
  list, and a **SQL** mode, where you type a SQL++ expression. **Reset to
  default** restores the source default.
- Drag across the histogram to zoom the search to that time window. A **Reset
  zoom** control restores the earlier range.

## Results table

![Results table with selected columns and a highlighted row](/img/screenshots/search/results-table.png)

The results table is virtualized, so it stays fast with many rows.

- **Columns**: edit **SELECT** to choose columns. Drag a column edge to resize
  it.
- **Sort**: select a column header to sort by it. The sort is written to **ORDER
  BY**.
- **Wrap lines**: the **Enable Wrap Lines** toggle shows long values over
  multiple lines.
- **Find in table**: `Cmd+F` or `Ctrl+F` searches the loaded rows.
- **Select rows**: tick the row checkboxes. A menu appears with **Download
  CSV**, **Copy as CSV**, and **Copy as JSON**. These cover the first 4,000
  selected rows.
- **Row click**: by default, selecting a row opens the row detail panel. The
  chevron on a row always expands it inline. In user preferences, the **Row
  click** setting can switch the default between **Open side panel** and
  **Expand inline**.

## Row detail panel

![Row detail side panel showing the Overview tab](/img/screenshots/search/row-detail.png)

Selecting a row opens a side panel. The tabs shown depend on the source and on
the data in the row.

| Tab                     | What it shows                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Overview**            | The main fields and the body. Log sources only.                                                                           |
| **Column Values**       | Every column of the row. Log sources only.                                                                                |
| **Trace**               | The trace waterfall. Trace sources only. See [Traces](./traces.md).                                                       |
| **Trace Logs**          | Logs that belong to the same trace. Shown when the event has a trace ID and a log source is linked for trace correlation. |
| **Service Map**         | The service map for the event's trace. Shown when the event has a trace ID and a trace source is known.                   |
| **Surrounding Context** | Events around the selected one.                                                                                           |
| **Session Replay**      | The recorded browser session, when the event carries a session ID. See [Session replay](./session-replay.md).             |
| **Infrastructure**      | Host and pod details, when the event carries Kubernetes attributes. See [Kubernetes](./kubernetes.md).                    |

## Field sidebar and filters

The sidebar on the left lists the fields in your results and their common
values.

- Select a value to filter to it. Each value also has **Only** and **Exclude**
  actions.
- The pin menu on a field or value offers **Pin for me**, which keeps it at the
  top of your own sidebar, and **Share with team**, which shows it in the
  **Shared Filters** section for everyone on the team. **Remove from Shared**
  undoes a shared pin.
- The **Filter settings** popover has the toggles **Show Shared Filters**,
  **Show Filter Counts**, and **Show All Values**, and the actions **Reset My
  Pins** and **Reset Shared Filters**.
- **Root Spans Only** limits a trace search to spans with no parent. It appears
  on trace sources that have a parent span expression.
- **Denoise Results** hides repetitive rows. It samples up to 10,000 rows,
  groups their bodies into patterns, and hides rows that fit a pattern making up
  more than 5 percent of the sample. Patterns that include any error or warning
  are never hidden. Turning it on stops live tail. It needs the body column in
  SELECT.

The sidebar also holds the analysis tabs: **Results Table**, **Event Deltas**,
and **Event Patterns**. See [Event patterns](./event-patterns.md) and
[Event deltas](./event-deltas.md).

## Export and related pages

- The **Export** menu on the search toolbar offers **Export CSV** and **Export
  NDJSON**. It appears for roles that have the search export privilege. See
  [Reporting and data export](./reporting.md).
- [Live tail](./live-tail.md) streams new events as they arrive.
- [Saved searches](./saved-searches.md) stores a search, and can attach alerts
  to it.
- [Alerts](./alerts.md) explains how alerts evaluate a search.
