---
title: Event patterns
description:
  Group similar log messages into patterns to see which kinds of events dominate
  a time range and how each pattern trends.
sidebar_position: 4
---

# Event patterns

Event patterns groups the events from a search into templates. Messages that
differ only in variable parts, such as IDs, durations, or addresses, collapse
into one row. This turns thousands of near-identical lines into a short, ranked
list so you can see what your system is mostly saying and spot unusual messages.

![Event patterns list with count, level, and trend for each pattern](/img/screenshots/search/event-patterns.png)

## Open event patterns

1. Open the [search page](./search.md) and choose a source.
2. Set the time range and, optionally, a filter. Patterns are built from the
   events your search matches.
3. In the left sidebar, select the **Event Patterns** tab.

Opening the tab turns [live tail](./live-tail.md) off. Select **Results Table**
to go back.

## The pattern list

Each row is one pattern. The list is sorted by count, highest first.

| Column      | Meaning                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Trend**   | A small chart of how many events matched the pattern over the time range.                                                      |
| **Count**   | The estimated number of events in the time range that match the pattern, shown with a leading `~`.                             |
| **Level**   | The severity for a log source, or the status code for a trace source, taken from the most recent sampled event in the pattern. |
| **Pattern** | The template. Variable parts are shown as placeholders.                                                                        |

Select a row to open the **Pattern** side panel. It shows the template and a
table of sample events that matched it, showing the first 100 with a **Show
all** button for the rest. Select a sample to open the full
[row detail panel](./search.md#row-detail-panel).

## Choose what to group

By default, patterns are built from the source's body expression, which is the
log body for a log source. To group on something else, enter a column name or
SQL++ expression in the **Pattern Expression** box above the list, then press
`Enter` or run the search. The expression is converted to a string before
grouping. Clear the box to return to the default.

## Limits and accuracy

- Patterns are built from a random sample of up to 10,000 events from your
  search, not from every event.
- The counts and the trend are estimates. Couchbase Traces scales the sample
  counts up by the ratio of the total matching events to the sample size, which
  is why counts show a `~`. A pattern's count is never shown as less than 1.
- The trend chart divides the time range into at most 24 buckets.
- Messages with different token counts, or different first tokens, land in
  different patterns, so one logical message can appear as several rows.

## How it works

Couchbase Traces first runs a query that picks the random sample of the body
expression, together with the timestamp, the level, and the service name. It
then clusters the sampled text in your browser with the Drain log-parsing
algorithm, running the `drain3` library in WebAssembly through Pyodide. Both are
served by Couchbase Traces itself, so the browser does not need internet access.
Each cluster produces a template, and the sampled events are grouped by cluster
to give the counts and trend. The clustering happens client-side, so a very
large sample on a slow machine can take a moment.

The **Denoise Results** option on the results table reuses the same clustering
to hide very common patterns. See
[Search](./search.md#field-sidebar-and-filters).

## Related pages

- [Search](./search.md)
- [Event deltas](./event-deltas.md) compare slow and fast spans.
