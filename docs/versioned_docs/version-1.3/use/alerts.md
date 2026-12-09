---
title: Alerts
description:
  Create alerts from saved searches, dashboard charts and the chart explorer,
  set thresholds and schedules, send notifications to webhooks, and read alert
  states and history.
sidebar_position: 12
---

# Alerts

An alert runs a query on a schedule, compares the result with a threshold, and
sends a notification to one or more webhooks when the threshold is crossed. It
sends a second notification when the value returns to normal.

![The alerts page with a list of alerts and their recent history](/img/screenshots/alerts/list.png)

## Alert sources

Every alert watches one of three things. The alerts page shows this as the
alert's source.

| Source         | Created from                                                       | What it evaluates                                                                                                                     |
| -------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Saved search   | The **Alerts** button on the [search](./search.md) page            | The number of events that match the saved search in each window.                                                                      |
| Dashboard tile | **Add alert** in the tile editor of a [dashboard](./dashboards.md) | The value of the tile's chart in each window.                                                                                         |
| Chart          | **Add alert** in the [chart explorer](./chart-explorer.md)         | The value of the chart in each window. The alert keeps its own copy of the chart, so it is not tied to a dashboard or a saved search. |

Tile and chart alerts are available for line, stacked bar, stacked line, and
number charts, built with the chart builder or with raw SQL. They ignore
dashboard-level filters and variables, so an alert evaluates the chart as it is
saved. See [saved searches](./saved-searches.md) for how a search is stored.

## Create an alert from a saved search

1. Open the [search](./search.md) page and run a search.
2. Select **Alerts**. If the search is not saved yet, the dialog asks you to
   name it, and saving creates the search and the alert together. The alert
   takes the name and tags of the search.
3. Set the condition, for example **At least (≥)** `1` **lines appear within**
   `5 minute`. The **Threshold chart** at the bottom previews the condition
   against your data.
4. Choose where to **Send to**. See
   [notification channels](#notification-channels).
5. Optionally set **grouped by** to a SQL expression, so that each distinct
   value is evaluated and notified separately.
6. Select **Create alert**.

A saved search can have several alerts. They appear as tabs in the dialog, with
a **New alert** tab to add another.

## Create an alert from a chart

In the tile editor of a dashboard, or in the chart explorer, select **Add
alert** (the button reads **Edit alert** once the chart has one). The alert
panel reads **Trigger when the value** followed by a condition, a threshold, and
an interval, for example **is above (>)** `100` **over** `5 minute`. A chart
with a group-by evaluates each group separately.

- In a dashboard tile, select **Add alert** in the panel (**Update alert** for
  an existing alert), then save the tile. The alert is saved with the tile.
- In the chart explorer, select **Create alert**. The alert is saved straight
  away, without a dashboard.

The trash icon in the panel header, **Remove alert**, removes the alert from a
tile, and the **x** discards the panel.

## Conditions and thresholds

An alert compares the value of each evaluation window with a threshold.

| Condition        | Fires when                                   |
| ---------------- | -------------------------------------------- |
| At least (≥)     | value ≥ threshold                            |
| Above (>)        | value > threshold                            |
| Below (<)        | value < threshold                            |
| At most (≤)      | value ≤ threshold                            |
| Equal to (=)     | value = threshold                            |
| Not equal to (≠) | value ≠ threshold                            |
| Between (≤ x ≤)  | threshold ≤ value ≤ upper threshold          |
| Outside (< or >) | value < threshold or value > upper threshold |

**Between** and **Outside** take a second number. Equality comparisons do not
round floating-point values, so use them on counts and other whole numbers.

Alerts with **Below**, **At most**, **Equal to**, or **Not equal to** and a
group-by do not fire for a period in which a group has no data at all.

## Schedule

### Interval

The interval is the length of one evaluation window. The choices are 5, 15, and
30 minutes, 1, 6, and 12 hours, and 1 day. A 1 minute interval is also offered
on saved search alerts, and in the tile and chart editors only in development
builds.

Windows are aligned to the clock, counted in UTC from the Unix epoch. A 15
minute alert evaluates at `:00`, `:15`, `:30`, and `:45`, and a 1 day alert at
midnight UTC. Each window is evaluated once.

### Advanced settings

Expand **Advanced Settings** for optional schedule controls.

| Setting                 | Effect                                                                                                                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Consecutive windows** | The number of consecutive windows that must breach the threshold before the alert fires. Until then the alert is **Pending**. The default is `1`. Use it to ignore short spikes.                           |
| **Start offset (min)**  | Delays the start of each window by this many minutes, for data that arrives late. Must be less than the interval. It is hidden when the interval is 1 minute and ignored when an anchor start time is set. |
| **Anchor start time**   | Pins windows to a fixed start, in your local time (stored as UTC). Windows repeat at the interval from this time, and the alert is not evaluated before it.                                                |

## Notification channels

An alert sends to a **webhook** channel. One alert can have up to 10 channels,
added with **Add another channel**. Each channel points at a webhook, and a
webhook can be used once per alert.

Webhooks belong to the team and are managed in **Team settings**, under
**Integrations**, with **Add Webhook**. You can also create one while editing an
alert with **Add New Incoming Webhook**. Each webhook has a service type:

| Service     | Delivers                                                                          |
| ----------- | --------------------------------------------------------------------------------- |
| Slack       | A message to a Slack incoming webhook URL. The URL must be on a slack.com domain. |
| incident.io | An alert event to an incident.io HTTP alert source URL.                           |
| Generic     | An HTTP request to any URL, with optional custom headers.                         |

Generic and incident.io webhooks accept a custom body written as a Handlebars
template, and an optional signing secret. Every outbound request is signed with
an `X-CBT-Signature` header when a secret is set. The webhook form's **Show
state emoji in notification titles** option adds a state emoji to titles. See
[alert webhook template variables](./alert-webhook-template-variables.md) for
the variables, signing scheme, and examples.

To limit which hosts alerts can reach, set `WEBHOOK_HOSTNAME_ALLOWLIST`. See
[security](../administer/security.md).

The **Note** field on an alert holds free text, such as a runbook link, up to
4096 characters. It is available to webhook templates as `{{note}}`.

## How alerts are evaluated

The API runs an alert task once a minute. With multiple replicas, one replica
holds a lease and runs the schedule. `CBT_ALERT_TICK_MS` and
`CBT_ALERT_SCHEDULER_LEASE` control this. See
[environment variables](../deploy/environment-variables.md).

On each run, for every alert whose window has not been evaluated yet:

1. The task runs the alert's query for the window or windows since the last
   evaluation. After an outage it catches up on missed windows, but it looks
   back at most 50 windows, and at most 6 hours for intervals under 15 minutes
   or 24 hours for longer intervals.
2. Each window's value is compared with the threshold. For a grouped alert each
   group is compared separately.
3. The result is saved as a history entry and the alert's state is updated.
4. Notifications are sent according to the state change.

An alert runs with the access of the user who last saved it. If that user loses
access to alerts in the team, or read access to the alert's source, the
evaluation stops and records an invalid configuration error instead of running
the query.

### Notifications

- While the value breaches the threshold, the alert is **Alert**. A notification
  is sent for each evaluation window that breaches, not only the first.
- When the value returns within the threshold after being **Alert** or
  **Pending**, a resolved notification is sent.
- With **Consecutive windows** greater than 1, a breach shows as **Pending**
  until enough windows have breached in a row, and no firing notification is
  sent while pending.
- If a group disappears from the data while alerting, and a value of 0 would not
  breach the threshold, the group is resolved.

### Acknowledge and silence

When an alert is in the **Alert** state, **Ack** appears next to it. Select a
duration (30 minutes, 1 hour, 6 hours, or 24 hours) to acknowledge the alert and
silence its notifications until then. The button changes to **Ack'd** and shows
who acknowledged the alert and when it resumes. Select **Resume alert** to end
the silence early, or **Unacknowledge** after it has expired.

Silencing stops notifications, including resolved notifications. The alert is
still evaluated and its history is still recorded. Silencing applies at the time
the evaluation sends, so an evaluation that was already queued when you silenced
the alert can still notify once.

## States

| State   | Meaning                                                                                   |
| ------- | ----------------------------------------------------------------------------------------- |
| Alert   | The latest evaluation breached the threshold.                                             |
| Pending | The threshold was breached, but not yet for the configured number of consecutive windows. |
| Ok      | The latest evaluation was within the threshold.                                           |
| Error   | An evaluation failed. This appears on history entries, not on the alert.                  |

The model also defines **Disabled** and **No data** states, but the scheduler
does not currently assign them, so the alerts page does not offer them as
filters.

## Alerts page and history

Open **Alerts** in the navigation to see every alert in the team. Each row shows
a state badge, the alert's name, its source, who created it, its tags and note,
and a strip of recent evaluations (up to 18). Each square in the strip is one
evaluation window, colored by state. Hover over a square for the number of
breaches and when the window ran. A red square is a failed evaluation: select it
to see the errors. A red icon next to the strip lists the errors from the latest
evaluation.

Filter the list with **Search by name**, **Filter by state** (Alert, Pending, or
Ok), **Filter by source** (Dashboard tile, Saved search, or Chart), **Filter by
tag**, and **All alerts** or **Created by me**. Select an alert's name to open
it. The row menu has **Edit alert** and **Delete alert**, and **Ack** is
available on alerts that are firing.

Evaluation errors have one of these types:

| Type                  | Cause                                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Query Error           | The alert's query failed.                                                                                                                          |
| Query Timeout         | The query did not finish within the evaluation timeout. It is retried on every check, and the alert does not fire until a query completes in time. |
| Webhook Error         | A notification could not be delivered.                                                                                                             |
| Invalid Configuration | The alert's configuration, or its run-as user's access, is no longer valid.                                                                        |
| Unknown Error         | Any other failure.                                                                                                                                 |

History entries expire 30 days after their window.

## Related pages

- [Alert webhook template variables](./alert-webhook-template-variables.md)
  covers webhook bodies and request signing.
- [Saved searches](./saved-searches.md) and [dashboards](./dashboards.md) are
  where alerts are created.
