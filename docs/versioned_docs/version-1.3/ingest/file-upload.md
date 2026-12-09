---
title: 'File upload'
description: 'Import CSV, NDJSON, and unstructured log files from the browser.'
sidebar_position: 4
---

# File upload

Couchbase Traces lets authorized users upload structured and semi-structured
files directly into an existing or newly provisioned Couchbase source, with
server-side content sniffing, field and timestamp analysis, interactive mapping
overrides, and background streaming ingestion. To load data from a script or log
shipper instead, use the [Data API](./data-api.md).

## Entry points

Users with the `fileUpload` feature privilege can open the upload wizard
(`/upload`) from three places:

1. **Navigation sidebar** — **Upload file** link (shown when `fileUpload` is
   `read` or `all`).
2. **Team settings → Data → Sources** — **Upload file** button next to **Add
   source** (shown when `fileUpload` is `all`).
3. **Empty search page** — **Upload file** action inside the empty-state callout
   when no source query is active.

## Supported formats and content validation

Accepted file formats (plain UTF-8 or `.gz` gzip-compressed):

- **CSV / TSV** (`.csv`, `.tsv`): automatic delimiter detection (`,`, `\t`, `;`,
  `|`), quote character handling, escaped quotes, embedded newlines inside
  quoted values, and header row sanitization.
- **NDJSON / JSONL** (`.ndjson`, `.jsonl`): one JSON object per line, nested
  object preservation, and sample-based type inference. Parsing is linear in the
  file size, and an import fails as soon as one line exceeds
  `CBT_DATA_API_MAX_DOC_BYTES` (default 20 MB), so a file with no newlines
  cannot exhaust memory.
- **Large integers:** integers above 2^53 - 1 (for example `9007199254740993`)
  are inferred as `string` in CSV and NDJSON so the stored value matches the
  file exactly. Forcing such a column to `number` records a per-row error
  instead of rounding.
- **JSON array** (`.json`): top-level array of JSON objects streamed
  incrementally without buffering the full array in memory.
- **Log files** (`.log`, `.txt`): automatic line-structure matching against
  built-in patterns plus custom named-capture regular expressions and multiline
  stack-trace grouping.

### Content sniffing and limits

Uploads are validated by inspecting file content, not file extension alone:

- Magic-byte signatures for binary formats (PDF, PNG, JPEG, GIF,
  ZIP/JAR/XLSX/Parquet, ELF, Mach-O, PE, WebAssembly, SQLite) are rejected with
  `415 Unsupported Media Type`.
- UTF-16 byte-order marks, NUL bytes, and high control-character ratios are
  rejected before parsing.
- Maximum upload size is controlled by `CBT_UPLOAD_MAX_BYTES` (default
  `104857600` / 100 MB, hard cap `1073741824` / 1 GB).
- Files upload in binary chunks (`POST /uploads/sessions/:id/chunks`); the
  client reads the chunk size limit (`CBT_UPLOAD_CHUNK_MAX_BYTES`, default 8
  MiB) from `GET /uploads/config`. Abandoned upload sessions older than
  `CBT_UPLOAD_ABANDONED_TTL_MS` (default 24 hours) are swept automatically.
- **Staging is shared by default.** With `CBT_UPLOAD_STAGING=couchbase` (the
  default), chunks and error CSVs live in the `upload_chunks` collection, so any
  API replica can take any chunk or run the import. A duplicate or concurrent
  chunk at the same offset gets `409 OFFSET_MISMATCH`. With
  `CBT_UPLOAD_STAGING=local`, chunks stay on the local disk of one replica in
  `CBT_UPLOAD_TEMP_DIR`; use shared storage, sticky routing, or one replica. See
  [running multiple API replicas](../deploy/multiple-replicas.md#file-uploads-with-more-than-one-api-replica).

## Analysis, preview, and overrides

The analyzer inspects up to the first **1,000 rows** or **1 MB** (decompressed)
and returns:

- **Detected fields and inferred types** (`string`, `number`, `boolean`,
  `json`), with sample values.
- **Built-in log pattern detection**:
  - `rfc5424_syslog` — RFC 5424 structured syslog
  - `rfc3164_syslog` — RFC 3164 BSD syslog (with or without year)
  - `clf_combined` — Common and Combined web access logs
  - `iso_level_log` — ISO 8601 timestamp + severity + thread/logger
  - `plain_timestamp_prefix` — leading timestamp + message
  - `json_line` — JSON object per log line
  - `raw_line` — fallback raw message per line
  - `custom` — user-supplied regular expression with named capture groups (for
    example `^(?<timestamp>\S+)\s+(?<severity>\w+)\s+(?<message>.*)$`), guarded
    against nested-quantifier ReDoS patterns.
- **Multiline log grouping**: continuation lines (such as Java, Python, or
  Node.js stack traces) that do not match `multilineStartPattern` are appended
  to the preceding log event.
- **Timestamp detection**: scores candidate timestamp fields across ISO 8601,
  RFC 2822, CLF, BSD syslog, and Unix epochs (`epoch_s`, `epoch_ms`, `epoch_us`,
  `epoch_ns`) with configurable IANA timezone override (for naive timestamps
  without explicit offsets).

Before starting the import, users can:

- Rename target fields or drop unwanted columns.
- Override field types (`string`, `number`, `boolean`, `json`).
- Override file format, CSV dialect, log pattern, multiline regex, timestamp
  field, timestamp format, and timezone, then refresh the 100-row preview.

## Target sources and OpenTelemetry mapping

Users can import into either:

1. **An existing source**:
   - Verifies the user holds `createDoc` or `write` on the source and that the
     backing Couchbase collection exists.
   - When targeting an OpenTelemetry log source (or when **Map rows to
     OpenTelemetry log format** is enabled), rows are shaped into `Timestamp`,
     `ObservedTimestamp`, `Body`, `SeverityText`, `SeverityNumber`,
     `ServiceName`, `TraceId`, `SpanId`, `ResourceAttributes`, and
     `LogAttributes` so full-text search, severity facets, and trace correlation
     work seamlessly.
2. **A new source**:
   - Requires `sources: all` and `manage` privilege matching the new source
     alias/name pattern.
   - Provisions a dedicated Couchbase collection (`u_<teamPrefix>_<alias>`) with
     optional collection `maxExpiry` TTL and creates the `ix_upload_ts` GSI
     index on the timestamp field. No primary index is kept: it is dropped
     (`DROP PRIMARY INDEX IF EXISTS`) so a large upload never pays for an unused
     index.
   - Needs a provisioning credential (`CBT_COUCHBASE_PROVISION_USER` /
     `CBT_COUCHBASE_PROVISION_PASSWORD`, falling back to the setup credential
     `CBT_COUCHBASE_ADMIN_*`). The connection's query user has no DDL rights and
     is never used. Without a credential the wizard hides **New source** and the
     API answers `PROVISIONING_NOT_CONFIGURED`.
   - The import request returns once the collection is listed by the management
     API, visible to the query service and the index is `online`. Each wait
     polls under one deadline (`CBT_UPLOAD_PROVISION_TIMEOUT_MS`) and fails with
     `COLLECTION_NOT_VISIBLE` or `INDEX_NOT_ONLINE` (HTTP 504) naming the last
     error.

## Background import jobs, cancellation, and recovery

Imports run asynchronously via `upload_jobs` metadata documents in
`cbt_meta.app` (7-day TTL):

- Streams decompressed bytes from temporary storage through incremental parsers
  and the Couchbase KV batch writer (`mutateIn` with `cbt.v` version xattr and
  per-document TTL).
- Tracks `bytesProcessed`, `rowsRead`, `rowsWritten`, `rowsFailed`, and
  `errorSample` in real time.
- **Per-row error report**: rows failing type coercion, timestamp parsing, or KV
  validation do not abort the job; they are recorded to a downloadable CSV
  report (`GET /uploads/jobs/:id/errors.csv`).
- **Cancellation**: active jobs can be cancelled mid-import
  (`POST /uploads/jobs/:id/cancel`).
- **Crash recovery**: on API startup, incomplete jobs (`pending` or `running`)
  resume from their checkpointed `rowsRead` offset using deterministic document
  keys (`u_<jobId>_<rowNumber>`) so restarts never duplicate documents.

## Privileges summary

| Operation                                             | Feature privilege                  | Source privilege                        |
| ----------------------------------------------------- | ---------------------------------- | --------------------------------------- |
| View upload wizard and job status, download error CSV | `fileUpload: read`                 | —                                       |
| Upload chunks and run sample analysis                 | `fileUpload: all`                  | Checked if target specified             |
| Import into existing source                           | `fileUpload: all`                  | `createDoc` or `write` on target source |
| Provision new source during import                    | `fileUpload: all` + `sources: all` | `manage` on new source pattern          |

## Environment variables

| Variable                                                            | Default                     | Description                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_UPLOAD_MAX_BYTES`                                              | `104857600` (100 MB)        | Maximum upload size in bytes (capped at 1 GB).                                                                                                                                                                         |
| `CBT_UPLOAD_STAGING`                                                | `couchbase`                 | `couchbase` or `local`. Couchbase staging is shared by every API replica.                                                                                                                                              |
| `CBT_UPLOAD_CHUNK_MAX_BYTES`                                        | `8388608` (8 MiB)           | Largest chunk accepted (max 16 MiB).                                                                                                                                                                                   |
| `CBT_UPLOAD_TEMP_DIR`                                               | `<os.tmpdir()>/cbt-uploads` | Directory for `local` staging only.                                                                                                                                                                                    |
| `CBT_UPLOAD_ABANDONED_TTL_MS`                                       | `86400000` (24 hours)       | Age threshold before uncommitted upload sessions are swept.                                                                                                                                                            |
| `CBT_UPLOAD_BATCH_SIZE`                                             | `500`                       | Number of documents written per KV batch.                                                                                                                                                                              |
| `CBT_UPLOAD_WRITER_CONCURRENCY`                                     | `64` (max 256)              | Maximum concurrent Couchbase KV `mutateIn` operations per job.                                                                                                                                                         |
| `CBT_UPLOAD_KV_TIMEOUT_MS`                                          | `10000`                     | Per-document Couchbase KV write timeout in milliseconds.                                                                                                                                                               |
| `CBT_COUCHBASE_PROVISION_USER` / `CBT_COUCHBASE_PROVISION_PASSWORD` | unset                       | Credential that creates collections and indexes for new sources. Falls back to `CBT_COUCHBASE_ADMIN_USER` / `CBT_COUCHBASE_ADMIN_PASSWORD`. Needs bucket collection management and `query_manage_index` on the bucket. |
| `CBT_UPLOAD_PROVISION_TIMEOUT_MS`                                   | `60000` (max 300000)        | Total time to wait for a new collection and its timestamp index to become usable.                                                                                                                                      |
| `CBT_UPLOAD_PROVISION_POLL_MS`                                      | `250` (max 5000)            | Poll interval while waiting for visibility.                                                                                                                                                                            |
