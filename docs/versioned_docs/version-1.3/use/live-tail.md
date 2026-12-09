---
title: Live tail
description:
  Stream new log and span events into the search results table as they arrive,
  and control the look-back window and refresh rate.
sidebar_position: 2
---

# Live tail

Live tail keeps the [search](./search.md) results table current. While it is on,
the page re-runs your search every few seconds over a sliding window that ends
now, so new events appear at the top of the table without you pressing
**Search**.

Live tail is on by default. When you open the search page without a time range
in the URL, it starts in live tail with the time input showing **Live Tail**.

## Open live tail

1. Open the time picker (select the time input, or press `d`).
2. Select **Live Tail** at the top of the list of ranges.

Live tail is available only on the **Results Table** analysis tab. It is not
offered on **Event Deltas** or **Event Patterns**, and opening either of those
tabs turns live tail off.

While live tail is on, the time input shows a lightning bolt icon, and a small
select next to it sets the refresh rate.

## Controls

| Control                                        | What it does                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Live Tail** option in the time picker        | Starts live tail with a 15 minute look-back window.                                                                                                                                                                                                                  |
| **Live tail ranges** switch in the time picker | Switches the picker to relative mode, where you choose how far back live tail begins. The ranges available are Last 1 minute, 5 minutes, 15 minutes, 30 minutes, 45 minutes, 1 hour, 3 hours, and 6 hours. Longer ranges are marked **Not available for Live Tail**. |
| **Live tail refresh interval** select          | How often the search re-runs. Choose 1s, 2s, 4s, 10s, or 30s. The default is 10s.                                                                                                                                                                                    |
| **Resume Live Tail** button                    | Appears next to the row count once live tail has stopped. Select it to start again. It also collapses any rows you expanded.                                                                                                                                         |

The look-back window and the refresh rate are kept in the URL (`liveInterval`
and `refreshFrequency`), so a shared link opens with the same settings.

## What turns live tail off

Live tail stops so the table does not change under you. It turns off when you:

- scroll the results table down a little from the top,
- expand a row inline, open a row in the side panel, or select rows,
- pick a fixed time range, drag across the histogram to zoom, or change the sort
  order,
- turn on **Denoise Results**,
- switch to **Event Deltas** or **Event Patterns**, or
- run into a query error in the results table.

Select **Resume Live Tail** to go back to the live window.

## Limits and behavior

- The refresh pauses while a query is still running, so slow searches do not
  pile up. It also pauses while the **Save Search** window is open.
- The refresh pauses while the browser tab is hidden. When you return to the
  tab, the table refreshes immediately.
- Live tail is a polling loop, not a push stream. Each refresh is a normal
  search.

## How it works

Each refresh calls the same time-range update that the time picker uses, with a
start of "now minus the look-back window" and an end of "now". The results
query, the histogram, and the total count all re-run against that range. Because
it is an ordinary query, anything you can do in a search, such as Lucene or SQL
filters and field sidebar filters, works with live tail.

## Related pages

- [Search](./search.md)
- [Saved searches](./saved-searches.md)
- [Alerts](./alerts.md) run a saved search on a schedule, which suits conditions
  you want to be told about rather than watch.
