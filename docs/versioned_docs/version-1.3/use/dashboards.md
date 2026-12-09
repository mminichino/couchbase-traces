---
title: Dashboards
description:
  Build dashboards from tiles and groups, add filters and variables, import and
  export dashboards, and use the Services preset.
sidebar_position: 7
---

# Dashboards

A dashboard is a saved collection of tiles. Each tile is a chart, table, number,
saved search view, or block of Markdown that queries one of your sources. A
dashboard has one time range, one set of filters, and one refresh control that
apply to every tile on it.

![The dashboards list showing saved dashboards and preset dashboards](/img/screenshots/dashboards/list.png)

## Open the dashboards list

Select **Dashboards** in the navigation. The list page has:

- **All**, **Favorites**, and **My dashboards** tabs.
- A search box and a tag filter.
- A sort control: **Last updated**, **Name A-Z**, or **Recently created**.
- A grid view and a list view.
- Cards for the preset dashboards: **Services**, **Cluster** (only when you have
  a Couchbase connection), **Kubernetes**, and **LLM**. See
  [Services preset](#services-preset) and [Kubernetes](./kubernetes.md).
- Buttons for **Import** and **New Dashboard**, and a **Browse dashboard
  templates** link.

## Create a dashboard

Select **New Dashboard**, then choose one of:

| Option                  | Behavior                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Saved Dashboard**     | Stored in Couchbase and visible to everyone on your team who has access to the dashboards feature.                         |
| **Temporary Dashboard** | Lives in your browser only. It is not stored on the server and cannot be deleted from the list, so use it for exploration. |

Name the dashboard by editing the name field at the top of the page.

## Add tiles and groups

Select **Add** at the bottom of the dashboard, then:

- **New Tile** opens the tile editor in a modal.
- **New Group** adds a container for organizing tiles.

### The grid

Tiles sit on a 24-column grid. A new tile is 8 columns wide (one third of the
width) and 10 rows high. Drag a tile to move it and drag its edges to resize it.
Layout changes are saved with the dashboard.

### Groups

A group is a titled container that holds tiles. You can:

- Collapse and expand a group, or use **Collapse all sections** and **Expand all
  sections** in the dashboard menu.
- Rename the group and add or rename tabs inside it with **Add Tab** in the
  group menu, so one group can hold several sets of tiles.
- Use the plus button on the group to add a tile directly into it.
- Use the group menu to turn collapse on or off (**Enable Collapse** or
  **Disable Collapse**), set the default state (**Collapse by Default** or
  **Expand by Default**), show or hide the border (**Show Border** or **Hide
  Border**), or choose **Delete Group**.
- Select several tiles and press `Cmd+G` (`Ctrl+G` on Windows and Linux) to
  group them.
- Move a tile into a group from the tile menu with **Move to Group**.

A table of contents panel, toggled from the dashboard menu, lists the groups so
you can jump between them.

## Tile types

The tile editor is the same editor as the [chart explorer](./chart-explorer.md),
so every aggregation, group by, series, and formula option described there is
available on a tile. The tile types are the chart explorer display types:

| Tile type      | Use it for                                                                  |
| -------------- | --------------------------------------------------------------------------- |
| Line           | Trends over time                                                            |
| Stacked bar    | Totals over time split by a group                                           |
| Stacked line   | Stacked trends over time                                                    |
| Bar            | Comparing values across groups                                              |
| Pie            | Share of a total                                                            |
| Number         | A single current value                                                      |
| Table          | Rows of grouped values                                                      |
| Heatmap        | Distribution of a value over time                                           |
| Search         | A results table of matching events from a source                            |
| Markdown       | Notes, links, and headings                                                  |
| Event patterns | Clustered log message patterns, as in [event patterns](./event-patterns.md) |

Raw SQL tiles are supported. Use the `$__filters` macro in the SQL so dashboard
filters apply to the query. A tile that has filters but no `$__filters` macro
shows a warning that filters may not be applied correctly.

## Edit a tile

Open the tile menu (the three dots on the tile) and choose **Edit**. The editor
opens with a live preview. Closing it with unsaved changes asks whether to
discard them.

The tile menu also contains:

| Action                       | What it does                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| **Replay search**            | Opens the Search page in a new tab with the tile's query.                                         |
| Alert button                 | Creates or opens the tile's alert. See [Tile alerts](#tile-alerts).                               |
| **Fullscreen**               | Opens the tile in fullscreen. With a tile focused, press `f` to toggle it.                        |
| **Duplicate**                | Adds a copy of the tile after confirmation. The alert is not copied.                              |
| **Move to Group**            | Moves the tile into a group or tab.                                                               |
| Export CSV and Export NDJSON | Exports the tile data. Requires the dashboard export permission. See [reporting](./reporting.md). |
| **Delete**                   | Removes the tile after confirmation.                                                              |

## Time range, refresh, and auto-refresh

The toolbar has a time picker and a granularity picker, then:

- **Live**: turns on auto-refresh. The dashboard refreshes at an interval that
  matches the granularity of the selected range, and the tooltip shows the
  interval in use. Auto-refresh pauses while the browser tab is hidden.
- **Refresh dashboard**: refreshes once.
- **Edit filters and variables**: opens the filter editor.
- **Run**: applies the search box and filter values.

The toolbar also has a search box that accepts Lucene or SQL conditions. Its
value is applied to every tile that queries a source (see [search](./search.md)
for syntax).

## Filters and variables

Select **Edit filters and variables** to define dashboard filters. Each filter
appears as a dropdown on the dashboard.

### Filter types

| Type                       | Values come from                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Queried values**         | The distinct values of a SQL expression on a source, with an optional condition to narrow the list.                           |
| **Static values**          | A comma-separated list you type.                                                                                              |
| **Ad hoc keys and values** | Key and value pairs discovered on the sources you select. Available only when ad hoc filters are enabled for your deployment. |

### Broadcast filters and variables

Each filter either broadcasts a condition or defines a variable.

- A **broadcast** filter applies its selection as a condition to every
  query-builder tile, and to raw SQL tiles that use `$__filters`. You can limit
  it to specific sources.
- A **variable** exposes the selection as `$variable_name` or
  `${variable_name:format}` for use in tile expressions and raw SQL. Supported
  formats are `sqlstring`, `regex`, `csv`, `lucene`, and `markdown`.

Macros for raw SQL:

| Macro                           | Meaning                                                  |
| ------------------------------- | -------------------------------------------------------- |
| `$__filter($var)`               | Applies the filter bound to the variable.                |
| `$__filter(col, $var)`          | Applies the variable to the named column.                |
| `$__conditionalAll(cond, $var)` | Applies `cond` unless the variable is set to all values. |

### Filter options

- **Single select** limits a filter to at most one selection.
- **Required** keeps tiles from loading until the filter has a value. A required
  filter can block every tile or only the tiles that depend on it.

### Saved defaults

Open the dashboard menu and choose **Save Query & Filters as Default** to store
the current search box and filter values. Opening the dashboard without
parameters then starts from those values. The same menu offers **Update Default
Query & Filters** and **Remove Default Query & Filters**.

## Alert and release annotations

The dashboard menu has toggles to show or hide alert annotations and release
markers on time series tiles.

## Tile alerts

Time series and number tiles can have an alert. Open the tile menu and choose
the alert action. The alert evaluates the tile's query against a threshold:

- Conditions: is at least, falls below, is above, is at most, equals, does not
  equal, is between, and is outside.
- Evaluation interval: 5m, 15m, 30m, 1h, 6h, 12h, or 1d.

A bell on the tile shows the state: alerting, OK, or a bell with a plus when no
alert exists. See [alerts](./alerts.md) for notification channels and history.

## Kiosk mode

Choose **Enter kiosk mode** in the dashboard menu to show the dashboard
read-only, with navigation and editing controls hidden. Kiosk mode turns on the
`kiosk=true` URL parameter and shows a header with the dashboard name and a live
indicator. Press `Esc` or select **Exit kiosk mode** to leave.

## Share a dashboard

- A saved dashboard is visible to your team. Send its URL.
- The URL carries the time range, search box, and tab, so the link opens the
  same view.
- A temporary dashboard lives in your browser, so a link to it will not work for
  others. Save it first.

Access is controlled by the `dashboards` feature privilege and by read access to
each source the tiles use. See [roles and permissions](../administer/rbac.md).

## Export and import

### Export a dashboard

In the dashboard menu:

| Action                                                     | Output                                                                                                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Export PDF or PNG**                                      | A rendered document. Options are format (PDF or PNG), layout (print or preserve), page size (A4 or Letter), orientation, and theme (dark or light). |
| **Export data (CSV ZIP)** and **Export data (NDJSON ZIP)** | One file per tile in a ZIP archive.                                                                                                                 |
| **Export Dashboard**                                       | A JSON template of the dashboard that you can import elsewhere.                                                                                     |

PDF, PNG, and ZIP exports require the dashboard export sub-features; see
[reporting](./reporting.md).

### Import a dashboard

Select **Import** on the list page, or **Import Dashboard** in the dashboard
menu. Upload a JSON file (up to 5 MB) or start from a template. The second step
maps the template's sources and connections to ones in your team, and sets the
dashboard name and tags.

### Dashboard templates

**Browse dashboard templates** lists built-in templates:

| Template                | Covers                                                      |
| ----------------------- | ----------------------------------------------------------- |
| Browser RUM             | Core Web Vitals, page-load percentiles, traffic, and errors |
| .NET Runtime Metrics    | GC, heap fragmentation, exceptions, thread pool, CPU        |
| Go Runtime Metrics      | Memory, allocations, GC targets, CPU, goroutines            |
| JVM Runtime Metrics     | Heap, CPU, threads, GC                                      |
| Node.js Runtime Metrics | Event loop delay, heap, CPU, V8 memory                      |
| Python Runtime Metrics  | CPU, memory, GC collections, thread count                   |

## Delete a dashboard

Choose **Delete Dashboard** in the dashboard menu and confirm.

## Services preset

The Services dashboard is a ready-made view for trace data. Open it from the
**Services** card on the dashboards list. It requires a trace source.

![The Services dashboard showing request latency, error rate, and throughput](/img/screenshots/dashboards/services.png)

The page has a service dropdown (**All Services** or one service), a search box,
a time picker, and auto-refresh. It has three tabs:

| Tab              | Tiles                                                                                                                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HTTP Service** | Request latency (line or histogram), request error rate (overall or by endpoint), request throughput, and the top 20 most time-consuming endpoints, sortable by time or errors. Selecting an endpoint opens a side panel with its performance and traces. |
| **Database**     | Total time consumed per query, throughput per query, and the top 20 most time-consuming queries. Selecting a query opens an analysis panel.                                                                                                               |
| **Errors**       | Error events per service and error breakdown tables.                                                                                                                                                                                                      |

For trace exploration, see [traces](./traces.md).
