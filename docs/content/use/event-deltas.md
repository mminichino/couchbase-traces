---
title: Event deltas
description:
  Compare a selected group of spans against the rest to find which attributes
  explain slow or unusual requests.
sidebar_position: 5
---

# Event deltas

Event deltas answers the question "what is different about these spans?". You
draw a rectangle around the spans you care about on a duration heatmap, for
example the slowest requests. Couchbase Traces then compares the attributes of
the selected spans with all the others and ranks the attributes that differ the
most.

## Open event deltas

Event deltas is available on trace sources that have a duration expression
configured.

1. Open the [search page](./search.md) and choose a trace source.
2. Set the time range and, optionally, a filter.
3. In the left sidebar, select the **Event Deltas** tab.

If you do not see the tab, the selected source is not a trace source, or it has
no duration expression. Opening the tab turns [live tail](./live-tail.md) off.

## Read the heatmap

The heatmap at the top plots spans by time on the horizontal axis and duration
on the vertical axis. Color shows how many spans fall in each cell. The vertical
axis is a log scale by default.

Hover a cell to see its details. To compare a group of spans:

1. Drag across the heatmap to draw a rectangle around the spans of interest.
2. Click the heatmap again to clear the selection.

The selection is kept in the URL. It is cleared when you change the time range,
apply a filter from the chart, or change the heatmap settings.

### Heatmap settings

Select the gear icon (**Display settings**) at the top right of the heatmap to
open the settings drawer.

| Setting   | Meaning                                      | Default                            |
| --------- | -------------------------------------------- | ---------------------------------- |
| Scale     | **Linear** or **Log** vertical axis.         | Log                                |
| **Value** | A SQL++ expression for the vertical axis.    | The span duration in milliseconds. |
| **Count** | An expression that sets the color intensity. | `count()`                          |

Select **Apply** to redraw the heatmap. Changing the settings clears any
selection.

## Read the comparison

Below the heatmap is a grid of bar charts, one for each attribute, sorted from
the attribute that differs most to the one that differs least.

- With no selection, each chart shows the distribution of values across **All
  spans**.
- With a selection, each chart compares two groups: **Selection** (the spans
  inside your rectangle) and **Background** (the rest). Each bar shows the
  percentage of spans in each group that have that value.
- Each chart shows up to 6 values. Rarer values are combined into an **Other**
  bar. If an attribute has 8 or fewer distinct values, all of them are shown.
- Attributes that are unlikely to be useful, such as IDs, timestamp arrays, and
  attributes with very many distinct values, are moved below a **Lower-priority
  fields** divider.
- Use the pagination at the bottom to move through the charts.

Select a bar to see the exact percentages for both groups. The popover has three
actions: **Filter for this value**, **Exclude this value**, and **Copy value**.
The filter actions add a filter to the search, clear the selection, and return
you to a narrowed search. This is the usual way to go from "slow spans have
`db.system = cache-miss`" to the list of those spans.

## How it works

Event deltas works on a sample, not on every span. For the selection and for the
background, it runs a query for up to 1,000 spans. The spans are ordered by a
hash of the span ID, so the same spans are chosen each time you run it. The
selection query adds the heatmap bounds as time and duration filters, and the
background query excludes them. The attributes of every sampled span are
flattened into dotted keys. For each key, the percentage of each value in each
group is computed. Keys are then ranked by the largest difference between the
two groups after each group is normalized to 100 percent, with a small boost for
well-known OpenTelemetry attributes such as `service.name`, the HTTP method and
status code, `error`, `db.system`, and `rpc.method`.

Because it is based on a sample, percentages are approximate, and a rare value
may not appear at all.

## Related pages

- [Search](./search.md)
- [Traces](./traces.md) for the waterfall and service map of a single trace.
- [Event patterns](./event-patterns.md) for grouping log messages.
