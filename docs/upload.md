# File upload

Couchbase Traces lets authorized users upload structured and semi-structured files directly into an existing or newly provisioned Couchbase source, with server-side content sniffing, field and timestamp analysis, interactive mapping overrides, and background streaming ingestion.

## Entry points

Users with the `fileUpload` feature privilege can open the upload wizard (`/upload`) from three places:

1. **Navigation sidebar** — **Upload file** link (shown when `fileUpload` is `read` or `all`).
2. **Team settings → Data → Sources** — **Upload file** button next to **Add source** (shown when `fileUpload` is `all`).
3. **Empty search page** — **Upload file** action inside the empty-state callout when no source query is active.

## Supported formats and content validation

Accepted file formats (plain UTF-8 or `.gz` gzip-compressed):

- **CSV / TSV** (`.csv`, `.tsv`): automatic delimiter detection (`,`, `\t`, `;`, `|`), quote character handling, escaped quotes, embedded newlines inside quoted values, and header row sanitization.
- **NDJSON / JSONL** (`.ndjson`, `.jsonl`): one JSON object per line, nested object preservation, and sample-based type inference.
- **JSON array** (`.json`): top-level array of JSON objects streamed incrementally without buffering the full array in memory.
- **Log files** (`.log`, `.txt`): automatic line-structure matching against built-in patterns plus custom named-capture regular expressions and multiline stack-trace grouping.

### Content sniffing and limits

Uploads are validated by inspecting file content, not file extension alone:

- Magic-byte signatures for binary formats (PDF, PNG, JPEG, GIF, ZIP/JAR/XLSX/Parquet, ELF, Mach-O, PE, WebAssembly, SQLite) are rejected with `415 Unsupported Media Type`.
- UTF-16 byte-order marks, NUL bytes, and high control-character ratios are rejected before parsing.
- Maximum upload size is controlled by `CBT_UPLOAD_MAX_BYTES` (default `104857600` / 100 MB, hard cap `1073741824` / 1 GB).
- Files upload in 2 MB binary chunks (`POST /uploads/sessions/:id/chunks`) into `CBT_UPLOAD_TEMP_DIR`. Abandoned upload sessions older than `CBT_UPLOAD_ABANDONED_TTL_MS` (default 24 hours) are swept automatically.

## Analysis, preview, and overrides

The analyzer inspects up to the first **1,000 rows** or **1 MB** (decompressed) and returns:

- **Detected fields and inferred types** (`string`, `number`, `boolean`, `json`), with sample values.
- **Built-in log pattern detection**:
  - `rfc5424_syslog` — RFC 5424 structured syslog
  - `rfc3164_syslog` — RFC 3164 BSD syslog (with or without year)
  - `clf_combined` — Common and Combined web access logs
  - `iso_level_log` — ISO 8601 timestamp + severity + thread/logger
  - `plain_timestamp_prefix` — leading timestamp + message
  - `json_line` — JSON object per log line
  - `raw_line` — fallback raw message per line
  - `custom` — user-supplied regular expression with named capture groups (for example `^(?<timestamp>\S+)\s+(?<severity>\w+)\s+(?<message>.*)$`), guarded against nested-quantifier ReDoS patterns.
- **Multiline log grouping**: continuation lines (such as Java, Python, or Node.js stack traces) that do not match `multilineStartPattern` are appended to the preceding log event.
- **Timestamp detection**: scores candidate timestamp fields across ISO 8601, RFC 2822, CLF, BSD syslog, and Unix epochs (`epoch_s`, `epoch_ms`, `epoch_us`, `epoch_ns`) with configurable IANA timezone override (for naive timestamps without explicit offsets).

Before starting the import, users can:

- Rename target fields or drop unwanted columns.
- Override field types (`string`, `number`, `boolean`, `json`).
- Override file format, CSV dialect, log pattern, multiline regex, timestamp field, timestamp format, and timezone, then refresh the 100-row preview.

## Target sources and OpenTelemetry mapping

Users can import into either:

1. **An existing source**:
   - Verifies the user holds `createDoc` or `write` on the source and that the backing Couchbase collection exists.
   - When targeting an OpenTelemetry log source (or when **Map rows to OpenTelemetry log format** is enabled), rows are shaped into `Timestamp`, `ObservedTimestamp`, `Body`, `SeverityText`, `SeverityNumber`, `ServiceName`, `TraceId`, `SpanId`, `ResourceAttributes`, and `LogAttributes` so full-text search, severity facets, and trace correlation work seamlessly.
2. **A new source**:
   - Requires `sources: all` and `manage` privilege matching the new source alias/name pattern.
   - Provisions a dedicated Couchbase collection (`u_<teamPrefix>_<alias>`) with optional collection `maxExpiry` TTL and creates GSI indexes (`CREATE PRIMARY INDEX` and `ix_upload_ts` on the timestamp field).

## Background import jobs, cancellation, and recovery

Imports run asynchronously via `upload_jobs` metadata documents in `cbt_meta.app` (7-day TTL):

- Streams decompressed bytes from temporary storage through incremental parsers and the A5 Couchbase KV batch writer (`mutateIn` with `cbt.v` version xattr and per-document TTL).
- Tracks `bytesProcessed`, `rowsRead`, `rowsWritten`, `rowsFailed`, and `errorSample` in real time.
- **Per-row error report**: rows failing type coercion, timestamp parsing, or KV validation do not abort the job; they are recorded to a downloadable CSV report (`GET /uploads/jobs/:id/errors.csv`).
- **Cancellation**: active jobs can be cancelled mid-import (`POST /uploads/jobs/:id/cancel`).
- **Crash recovery**: on API startup, incomplete jobs (`pending` or `running`) resume from their checkpointed `rowsRead` offset using deterministic document keys (`u_<jobId>_<rowNumber>`) so restarts never duplicate documents.

## Privileges summary

| Operation | Feature privilege | Source privilege |
|---|---|---|
| View upload wizard & job status, download error CSV | `fileUpload: read` | — |
| Upload chunks & run sample analysis | `fileUpload: all` | Checked if target specified |
| Import into existing source | `fileUpload: all` | `createDoc` or `write` on target source |
| Provision new source during import | `fileUpload: all` + `sources: all` | `manage` on new source pattern |

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `CBT_UPLOAD_MAX_BYTES` | `104857600` (100 MB) | Maximum upload size in bytes (capped at 1 GB). |
| `CBT_UPLOAD_TEMP_DIR` | `<os.tmpdir()>/cbt-uploads` | Temporary directory for chunk staging and error CSVs. |
| `CBT_UPLOAD_ABANDONED_TTL_MS` | `86400000` (24 hours) | Age threshold before uncommitted upload sessions are swept. |
| `CBT_UPLOAD_BATCH_SIZE` | `500` | Number of documents written per KV batch. |
| `CBT_UPLOAD_WRITER_CONCURRENCY` | `32` | Maximum concurrent Couchbase KV `mutateIn` operations per job. |
| `CBT_UPLOAD_KV_TIMEOUT_MS` | `10000` | Per-document Couchbase KV write timeout in milliseconds. |
