# Self-telemetry behavior spec

What the product's own telemetry does, stated as inputs and outputs. The Node
package `@couchbase-traces/otel-node` and the browser module
`packages/app/src/telemetry` are written from this document and the public
OpenTelemetry APIs. Tests in `packages/otel-node/src/__tests__` and
`packages/app/src/telemetry/__tests__` check it.

## Node (`@couchbase-traces/otel-node`)

Public API, used by the API, the reporter and the Next.js server:

```ts
export type OtelNodeOptions = {
  serviceName?: string;
  endpoint?: string;
  environment?: string;
  apiKey?: string;
  httpBodyCapture?: boolean;
  instrumentations?: InstrumentationConfigMap;
  additionalInstrumentations?: Instrumentation[];
};
export function init(options?: OtelNodeOptions): void;
export function flush(timeoutMillis?: number): Promise<void>;
export function shutdown(timeoutMillis?: number): Promise<void>;
```

### `init`

- Never throws. A failure logs one error and leaves the app uninstrumented.
- Does nothing, and writes nothing to `process.env`, when
  `OTEL_SDK_DISABLED=true`, on an internal worker thread, or when an SDK is
  already running (a second call logs a warning).
- Options become environment variables only where the variable is unset or
  blank, so the operator wins:
  `serviceName` → `OTEL_SERVICE_NAME` (skipped when `OTEL_RESOURCE_ATTRIBUTES`
  already holds `service.name`), `endpoint` → `OTEL_EXPORTER_OTLP_ENDPOINT`,
  `httpBodyCapture` → `CBT_CAPTURE_HTTP_BODY`, a non-blank `apiKey` →
  `OTEL_EXPORTER_OTLP_HEADERS=authorization=<url-encoded key>`. When the headers
  variable already holds something else the key is ignored with one warning. A
  key with no OTLP endpoint anywhere warns once.
- Traces, metrics and logs go out over OTLP, configured by the standard
  `OTEL_*` variables. Metrics and logs follow `OTEL_METRICS_EXPORTER` and
  `OTEL_LOGS_EXPORTER`.
- Resource: the default resource plus `deployment.environment.name` (when
  `environment` is set), `telemetry.distro.name=couchbase-traces-otel-node` and
  `telemetry.distro.version=<package version>`. Resource detectors default to
  `container,host,os,process,serviceinstance,env`; `OTEL_NODE_RESOURCE_DETECTORS`
  overrides.
- Instrumentations: the Node auto-instrumentation bundle, honoring
  `OTEL_NODE_ENABLED_INSTRUMENTATIONS` and `OTEL_NODE_DISABLED_INSTRUMENTATIONS`.
  The router instrumentation is off unless named in the enabled list. Caller
  `instrumentations` entries are kept; `additionalInstrumentations` are added.
- Header capture: `OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_{SERVER,CLIENT}_{REQUEST,RESPONSE}`
  lists are lower-cased and merged with the caller's lists. Names on
  `OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_SANITIZE_FIELDS` (default
  `authorization,cookie,set-cookie,proxy-authorization,x-api-key`) are dropped,
  each with one warning.
- Console capture: `console.*` becomes log records. It is off, with one
  warning, when a signal's exporter list contains `console` (the exporter's
  output would feed itself), and when `console` is not an enabled
  instrumentation.
- Uncaught exceptions become log records carrying `exception.*`. A thrown
  non-error is recorded as JSON text in `exception.message`. An error with a
  `cause` chain gets up to five `Caused by:` sections appended to
  `exception.stacktrace`; cycles stop the chain.
- ES modules loaded after `init` are instrumented (a loader hook is registered;
  failure to register warns once and CommonJS instrumentation still works).

### HTTP body capture (`CBT_CAPTURE_HTTP_BODY=true`)

- On `node:http` client and server spans, and on `fetch` spans from Node.js
  24.4 (older Node warns once and skips `fetch`).
- Per body and direction the first 8192 bytes are kept and every byte is
  counted. Attributes: `http.{request,response}.body.size` (the declared
  `content-length` when the body was read to its end, else the bytes seen) and
  `http.{request,response}.body.content`.
- No attributes for an empty body, or a response that carries none (HEAD, 1xx,
  204, 304). Content is recorded only for uncompressed bodies whose content type
  is UTF-8 text: `text/*`, `*/json`, `*+json`, `*/xml`, `*+xml`, `*/yaml`,
  `*+yaml` and `application/x-www-form-urlencoded`, with no non-UTF-8 charset.
  `multipart/*`, binary and compressed bodies get the size only.
- A cut never splits a UTF-8 character.
- Redaction: values of keys containing, case-insensitively, `password`,
  `passwd`, `secret`, `token`, `api_key`, `apikey`, `api-key`, `authorization`,
  `cookie` or `session` become `[REDACTED]`, whole (an object value is replaced
  entirely). Keys match after JSON unescaping and form decoding. JSON inside a
  string value is redacted one level deep. A body the cap cut is redacted by
  scanning, so a secret in the last, cut value is still hidden.
- Observing a body never changes what the app sees: no extra listeners that
  switch a stream to flowing mode, no altered chunks, and a failure in capture
  code warns once and is otherwise ignored.

### `flush` and `shutdown`

- `flush` exports what the tracer, meter and logger providers hold, without
  stopping the SDK. Before `init` it resolves at once. After `shutdown` it waits
  for the shutdown. Never rejects. Default bound 5000 ms.
- `shutdown` flushes and stops the SDK. Later calls share the first call's work.
  Never rejects. Default bound 5000 ms.
- The same shutdown runs on `beforeExit`, `SIGTERM`, `SIGINT` and on an
  uncaught exception (main thread only, except `beforeExit`).
  - A signal with no other listener: shut down, then exit with `128 + signal`.
    A second signal after one second exits at once.
  - A signal the app also handles: flush and leave the exit to the app.
  - An uncaught exception with no other handler: print it to stderr, shut down,
    exit with code 1. With another handler present, do nothing.

## Browser (`packages/app/src/telemetry`)

Public API (the app's code only imports these):

```ts
export function init(options: BrowserTelemetryOptions): void;
export function setUser(user: TelemetryUser | null): void;
export function setAttributes(attributes: Attributes | null): void;
export function getSessionId(): string | null;
export function startNewSession(): void;
```

### Start-up

- Does nothing without a `document`. Only the first call on a page counts;
  later ones warn.
- URLs: `endpoint` is a base URL (relative values resolve against the page,
  only http and https are accepted, the fragment is dropped) and signals are
  posted to `<endpoint>/v1/traces` and `<endpoint>/v1/logs`, after removing a
  `/v1/traces` or `/v1/logs` suffix the endpoint already has. `tracesEndpoint`
  and `logsEndpoint` are used as given and win. With no usable URLs or no
  `serviceName`, init logs one error and stops.
- Resource attributes: browser detector output, the caller's attributes,
  `telemetry.distro.name=couchbase-traces-browser`,
  `telemetry.distro.version`, `service.name`, and `service.version` when given
  (it wins over the caller's attributes).
- The exporters' own URLs are excluded from fetch and XHR instrumentation.

### Sessions

- A session id lives in `localStorage`, is shared by tabs, ends after four
  hours or 15 minutes without activity, and a new one starts on the next read.
- Every span, log record and replay record carries `session.id`. Reading the id
  through `getSessionId` does not count as activity; user input does.
- `startNewSession` ends the current session and starts one with a new id, and
  keeps the user and attributes.

### Spans and logs

- Spans: document load and navigation timing, fetch and XHR calls, user
  interactions, resource timing, long tasks, web vitals.
- Logs: uncaught errors and unhandled rejections as `exception` events with
  `exception.type`, `exception.message` and `exception.stacktrace` (cause chain
  up to five levels, cycles stop it); failed loads of images, scripts,
  stylesheets and media as `ResourceLoadError` exceptions with the URL;
  `console` output as `browser.console` events, the level set by option
  (`error` default, or `warn`, `info`, `debug`, or off).
- Console arguments render as the browser console shows them: `%s %o %O %d %i
%f %c %%` consume arguments, errors render as message and stack, objects as
  JSON. A console call that carried an error adds `exception.*` to its record.
- `setUser` sets `user.id`, `user.email`, `user.name`, `user.full_name` and
  `user.roles` on everything emitted afterwards; empty fields are omitted and
  `null` clears them. It works before init.
- `setAttributes` sets extra attributes on everything emitted afterwards,
  replacing the previous set; attributes the SDK or `setUser` already set win.
- Batches of 64, flushed every 5 s. Bodies are gzip-compressed JSON where the
  browser can, sent with `fetch` outside any trace. `keepalive` is used only
  while the page is hidden, within the browser's 64 KiB and nine-request page
  budget; a hidden-page batch over 16 KiB compressed is sent in halves. A failed
  export is not retried, warns once per exporter and never surfaces in the app.

### Session replay (`replay !== false`)

- rrweb records the page. `maskAllText` and `maskAllInputs` default to true.
- Recording of a session starts only when the tab is visible and the user has
  interacted (move, scroll, touch, drag, a click that is not focus/blur, or an
  input the user caused). Then a full snapshot opens the session. After a
  session change nothing is recorded until the same condition holds again.
- Recording stops for a session once it is four hours old.
- Events from frames rrweb blocked are dropped.
- Attribute mutations of one node (nodes inside an `svg` share their svg's
  budget) are limited to a burst of 100 and then 10 a second; the rest of an
  event whose attribute changes were dropped is kept, and a full snapshot is
  requested one second after a drop.
- Each rrweb event is serialized to JSON and split into chunks of at most
  972,800 UTF-8 bytes, cut between code points. Each chunk becomes one OTLP log
  record in scope `rum.rr-web`, with the chunk as the body and the attributes
  `session.id`, `rr-web.event` (a per-session counter starting at a random
  offset), `rr-web.chunk` (1-based), `rr-web.total-chunks` and `rr-web.offset`
  (strictly increasing). The Sessions page in `src/sessions.ts` reads this
  layout; it must not change.
- Replay records go to the logs endpoint with the RUM resource attributes, in
  requests of at most about 4 MiB of body text; hidden-page requests are halved
  until each part is at most 32 KiB compressed.
