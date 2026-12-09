---
title: Session replay
description:
  Record browser sessions, find them in the client sessions list, and replay
  them with correlated events, errors, and traces.
sidebar_position: 11
---

# Session replay

Session replay lets you watch what a user saw in the browser, next to the spans,
logs, and errors from the same session. A replay is rebuilt from DOM recordings
stored in a session source, and the events beside the player come from a
correlated trace source.

You open replays from **Client sessions** in the left navigation, or from the
**Session Replay** tab in the row detail panel of a span or log that carries a
session ID.

![The client sessions list showing one card per session](/img/screenshots/sessions/list.png)

## How recording reaches Couchbase Traces

Recording works like any other telemetry:

1. The browser records the page with rrweb and sends each recording event as an
   OpenTelemetry log record. Spans and other logs from the same page carry the
   same session ID.
2. The OpenTelemetry collector receives them. Log records that have the
   attribute `rr-web.event` are routed to a separate pipeline and forwarded to
   the ingest service, which writes them to the `otel_sessions` collection.
   Everything else follows the normal log and trace paths. See
   [OpenTelemetry collector](../ingest/opentelemetry-collector.md).
3. The client sessions page joins the replay data in `otel_sessions` with the
   spans of the correlated trace source.

The browser must send to the collector with a team ingestion API key, the same
as any other client. See the [architecture overview](../architecture.md) for the
data flow.

### Browser instrumentation

The Couchbase Traces web app records its own sessions with a built-in browser
module. This repository does not publish that module as a standalone package or
script, so there is no `npm install` or script tag to add to your own site from
the documentation. To record sessions from your own application, your browser
code has to produce data in the shape that the collector and the sessions page
read:

- **Replay records.** One OTLP log record per chunk of an rrweb event, in the
  instrumentation scope `rum.rr-web`. The log body is the chunk text. The
  attributes are:

  | Attribute             | Meaning                                                                                               |
  | --------------------- | ----------------------------------------------------------------------------------------------------- |
  | `session.id`          | The session ID.                                                                                       |
  | `rr-web.event`        | A counter that identifies the rrweb event. Its presence is what routes the record to `otel_sessions`. |
  | `rr-web.chunk`        | The 1-based chunk number within the event.                                                            |
  | `rr-web.total-chunks` | How many chunks the event was split into.                                                             |
  | `rr-web.offset`       | A strictly increasing number that orders records.                                                     |

  Each rrweb event is serialized to JSON and split into chunks of at most
  972,800 bytes.

- **Session ID on spans and logs.** Every span and log record from the page
  carries the same `session.id` so the sessions page can correlate them. Older
  instrumentation that sets only the `rum.sessionId` resource attribute is also
  read: the collector copies it to `session.id` when `session.id` is not set,
  and the sessions page understands both keys.
- **Optional user fields.** The session card title shows the `user.email`
  attribute when present. Otherwise it shows `Anonymous Session` followed by the
  session ID.

The built-in module is a useful reference for the behavior to match. Its options
are:

| Option                           | Default  | What it does                                                                                                      |
| -------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| `endpoint`                       | none     | Base collector URL. Traces go to `<endpoint>/v1/traces` and logs to `<endpoint>/v1/logs`.                         |
| `tracesEndpoint`, `logsEndpoint` | none     | Full URLs that override the ones built from `endpoint`.                                                           |
| `apiKey`                         | none     | Sent as the authorization header.                                                                                 |
| `serviceName`                    | required | The `service.name` resource attribute. Initialization stops with an error without it.                             |
| `serviceVersion`                 | none     | The `service.version` resource attribute.                                                                         |
| `resourceAttributes`             | none     | Extra resource attributes.                                                                                        |
| `console`                        | `error`  | Lowest console level sent as log records: `error`, `warn`, `info`, or `debug`. `false` turns console capture off. |
| `replay`                         | on       | Set to `false` to turn session recording off.                                                                     |
| `maskAllText`                    | `true`   | Mask all text content in recordings.                                                                              |
| `maskAllInputs`                  | `true`   | Mask the values of all input fields in recordings.                                                                |

Replay needs a logs endpoint. If the module has no usable logs URL, it does not
record.

## Privacy and masking

The built-in module masks by default. With the defaults, every piece of text on
the page and the value of every input are masked in the recording, so the replay
shows page structure and layout without the content. You can turn each off
independently with `maskAllText: false` and `maskAllInputs: false`, but doing so
records what users type and see. Review your own privacy obligations before you
do.

Other behavior of the built-in module that limits what is recorded:

- Recording starts for a session only after the tab is visible and the user has
  interacted with the page (moved the pointer, scrolled, touched, dragged,
  clicked, or typed). Nothing is recorded for a session that never gets input.
- A session ends after four hours, or after 15 minutes without activity. The
  session ID is kept in the browser's `localStorage`, so tabs of the same site
  share a session. Recording stops once a session is four hours old.
- A burst of attribute changes on one element is limited, to protect against
  runaway pages.

## Set up the sources

The sessions page needs two sources. The default `couchbase` sources preset
seeds a Traces source and a Sessions source for a team's first Couchbase
connection. See [Concepts](../getting-started/concepts.md) for the default
sources.

1. A **trace** source for the spans of your browser app. On it, **Correlated
   Session Source** can point to the session source so row detail panels can
   open the replay.
2. A **session** source on the `otel_sessions` collection. Its **Correlated
   Trace Source** is required. The form also asks for the **Timestamp Column**
   and **Resource Attributes Expression**.

If the sessions page has no session data, it shows **Set up session replays**
with these same steps: create a source of type session, choose `otel_sessions`,
select the trace source, and start recording sessions.

## The sessions list

Open **Client sessions**. Choose a session source in the source picker, set the
time range (the default is the past hour), and select **Run**.

Each card is one session and shows:

- The user's email or `Anonymous Session <ID>`.
- The number of events and, in red, the number of errors.
- The duration.
- When it was last active, and when it started.

The list shows the 500 most recently active sessions in the range. The search
box filters the sessions with a Lucene or SQL expression, evaluated against the
**trace source** attributes, for example by user or service. Without a filter,
the list hides sessions that have no replay data, no user interaction, and no
recording start.

Click a card to open the session player in a side panel.

## The player

The side panel header shows when the session was last active, the error count,
and the event count. The player is a DOM replay that rebuilds the page from the
stored recording; it is not a video.

Controls under the player:

- **Play and pause.** Use the play button or the timeline.
- **Back and forward 15 seconds.** The **Go 15 seconds back** and **Skip 15
  seconds** buttons.
- **Speed.** The speed button cycles through 1x, 2x, 4x, and 8x, then back to
  1x. Your choice is remembered.
- **Skip Idle.** On by default. It fast-forwards through stretches with no
  activity.
- **Toggle relative time.** Switches timestamps between clock time and time
  since the start of the session.
- **Full width.** Expands the player over the event list.

The event list beside the player has two views:

- **Highlighted** shows the events most likely to matter: HTTP responses with a
  status above 299, spans with an error type or an error component, route
  changes, document loads, and custom actions.
- **All Events** shows requests with an HTTP status or URL, console output,
  errors, route changes, document loads, and custom actions.

Click an event's time to jump the player to that moment. **Sync with player
position** keeps the list scrolled to the current playback time. The filter box
above the list narrows events with a Lucene or SQL expression.

Selecting an event opens its detail so you can move from what the user saw to
what the backend did. For how traces and logs link, see [Traces](./traces.md).

## Retention and limits

- Replay documents expire after the period set by `CBT_SESSIONS_TTL`. It
  defaults to `720h` (30 days). See
  [Environment variables](../deploy/environment-variables.md).
- Each rrweb event is stored in chunks of at most 972,800 bytes.
- The sessions list shows at most 500 sessions per query.

## Related pages

- [Traces](./traces.md) for span search and the waterfall.
- [Search](./search.md) for the query syntax used in the filter boxes.
- [Concepts](../getting-started/concepts.md) for sources and collections.
