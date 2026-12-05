# Reporting & Data Export

Couchbase Traces provides server-side data export for searches, dashboard tiles, and whole dashboards in **CSV**, **NDJSON**, and **ZIP** formats, backed by an RBAC-enforced report job framework.

---

## Export surfaces

| Surface | Formats | Behavior |
|---|---|---|
| **Dashboard tile menu** (`More actions`) | `CSV`, `NDJSON` | Exports the tile's result under the active dashboard time range, query, and broadcast filters. Time-series tiles (`Line`, `StackedBar`) emit one row per bucket and series (`timestamp`, `series`, group dimensions, `value`). `Table` and `Search` tiles emit rows. `Number` tiles emit a single row. `Markdown` tiles are not exportable. |
| **Dashboard menu** (`Export data`) | `ZIP` (`CSV` or `NDJSON`) | Produces a PKZIP archive containing one file per exportable tile plus `manifest.json` (dashboard metadata, frozen time range, active filters, generator identity, per-tile row/byte counts, skipped tile reasons, and truncation flags). |
| **Search toolbar** (`Export`) | `CSV`, `NDJSON` | Executes the current search query, filters, sort order, and selected columns server-side. Small exports stream immediately; large exports queue a background job. The client-side `CsvExportButton` remains available on in-memory row tables. |
| **User menu -> Reports** (`/reports`) | Management UI | Lists your queued, running, completed, failed, and expired report jobs with download and delete actions. Superusers and `manageTeam` users see all jobs in the active team. |
| **External API v2** (`/api/v2/reports`) | `CSV`, `NDJSON`, `ZIP` | Programmatic creation, polling, streaming download, and deletion of report jobs using API access keys. |

---

## Format specifications

### CSV (`text/csv; charset=utf-8`)
- **RFC 4180 compliant**: CRLF (`\r\n`) record delimiters, double-quoted escaping for values containing commas, quotes, CR, or LF.
- **UTF-8 BOM**: Optional `\uFEFF` byte-order mark (`options.includeBom: true`) for spreadsheet compatibility.
- **Nested structures**: Nested JSON objects are flattened to dotted keys (`{"resource":{"service":"api"}}` -> `resource.service`). Arrays are serialized as compact JSON strings.
- **Spreadsheet formula-injection protection**: String values beginning with `=`, `+`, `-`, `@`, `\t` (`0x09`), or `\r` (`0x0D`) are automatically prefixed with a leading single quote (`'`) when `CBT_CSV_ESCAPE_FORMULAS=true` (default). Finite negative numbers (such as `-42.5`) are preserved unprefixed.

### NDJSON (`application/x-ndjson; charset=utf-8`)
- One UTF-8 JSON object per line (`\n`), preserving original nested object and array hierarchy without formula escaping.

### Dashboard ZIP (`application/zip`)
- Standard deflate-compressed ZIP archive containing:
  - `<NN>-<sanitized-tile-name>-<id>.csv` (or `.ndjson`) for each exportable tile.
  - `manifest.json` with `version: 1`, `generatedAt`, `generatedBy`, `dashboard`, `dateRange`, `filters`, `tileFormat`, `truncated`, and `tiles[]`.

---

## Security & RBAC enforcement

1. **Privilege gates**:
   - Search exports require `search: read`, sub-feature `searchExportData`, and `read` on the target source.
   - Dashboard tile and dashboard ZIP exports require `dashboards: read`, sub-feature `dashboardsExportData`, and `read` on every referenced source.
2. **Row-level and field-level security**:
   - Every export executes through `DataClient` inside `withQueryAuthContext`, enforcing the keyspace gate, `rowFilter` predicates, and `fieldGrant` projections identically to interactive UI queries.
3. **Execution-time privilege verification**:
   - Asynchronous `report_jobs` re-resolve the job owner's team membership and effective role privileges when claimed by the background runner. If the owner's access or export sub-feature was revoked after queueing, the job fails with `403` and produces zero downloadable chunks.
4. **Job isolation**:
   - Standard users can list, inspect, download, and delete only their own report jobs. Users with `manageTeam` or `superuser` can view and manage all report jobs within the active team.

---

## Architecture & resilience

- **Metadata collections (`cbt_meta._default`)**:
  - `report_jobs`: Job state, frozen `sourceObject` parameters, progress counters, row/byte counts, `truncated` flag, retry attempts, and `expiresAt`.
  - `report_chunks`: Raw binary documents (`<jobId>::<seq>`, default max 10 MB per chunk — well below Couchbase Server's 20 MB KV limit) stored via `RawBinaryTranscoder` with collection and document TTL matching `CBT_REPORT_RETENTION_DAYS`.
- **Distributed runner & lease**:
  - Background jobs are claimed under the distributed metadata lock (`report-runner` in `locks`) plus per-job CAS claims so multiple API replicas never execute the same job twice.
  - Orphaned `running` jobs from crashed or restarted API pods are automatically recovered back to `queued` (up to `maxAttempts`, default `3`) on startup and periodic maintenance sweeps.
- **Truncation**:
  - Exports exceeding `CBT_EXPORT_MAX_ROWS` or `CBT_EXPORT_MAX_BYTES` stop cleanly, set `truncated: true` on the job and `manifest.json`, and emit `X-CBT-Export-Truncated: true` on HTTP download responses.

---

## Configuration

| Environment variable | Default | Description |
|---|---|---|
| `CBT_REPORT_RETENTION_DAYS` | `7` | Retention TTL (days) for `report_jobs` and `report_chunks`. |
| `CBT_EXPORT_SYNC_MAX_ROWS` | `10000` | Maximum row count streamed synchronously on `POST /api/reports/stream` before queueing a background job (`202`). |
| `CBT_EXPORT_MAX_ROWS` | `1000000` | Hard row ceiling per export (or per tile in dashboard ZIP exports). |
| `CBT_EXPORT_MAX_BYTES` | `268435456` (256 MB) | Hard uncompressed byte ceiling per export artifact. |
| `CBT_CSV_ESCAPE_FORMULAS` | `true` | Prefix spreadsheet formula-triggering string cells (`=`, `+`, `-`, `@`, `\t`, `\r`) with `'`. |
| `CBT_REPORT_RUNNER_CONCURRENCY` | `2` | Maximum concurrent background report jobs per runner lease holder. |
| `CBT_REPORT_CHUNK_MAX_BYTES` | `10485760` (10 MB) | Maximum binary chunk size stored per `report_chunks` document. |

---

## External API v2

All External API v2 endpoints authenticate with `Authorization: Bearer <API_KEY>` (and optional `X-CBT-Team-Id` header for multi-team keys):

- `POST /api/v2/reports` — Queue an asynchronous CSV, NDJSON, or ZIP report job (`202 Accepted`).
- `GET /api/v2/reports/{id}` — Poll job status, row/byte progress, truncation flag, and `downloadUrl`.
- `GET /api/v2/reports/{id}/download` — Stream the completed artifact (`Content-Disposition` + `X-CBT-Export-Truncated`).
- `DELETE /api/v2/reports/{id}` — Delete a report job and immediately purge its binary chunks (`204 No Content`).
