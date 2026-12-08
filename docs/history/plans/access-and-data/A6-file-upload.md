# A6: File upload

Goal: users with the right privileges upload CSV, NDJSON and log files into a new or existing source, with analysis, preview and overrides before import.

Depends on: A5 (write path, auto-create). Branch: `mm--a6-file-upload`.

## Flow

1. **Entry points:** "Upload file" in the nav (shown with `fileUpload`), in Team settings → Data → Sources, and on an empty search page.
2. **Select:** `.csv`, `.tsv`, `.ndjson`, `.jsonl`, `.json` (array), `.log`, `.txt`, optionally gzip. Limit `CBT_UPLOAD_MAX_BYTES` (default 100 MB, max 1 GB). Chunked upload to API temp storage with a per-upload id; abandoned uploads swept after 24 h.
3. **Analyze** (server, first 1,000 lines or 1 MB):
   - CSV: delimiter, quote, header row, column types, empty-value handling.
   - NDJSON: field set and types, nested objects.
   - Logs: line structure detection against a pattern library (ISO 8601 and common timestamp prefixes, RFC 3164 and 5424 syslog, common and combined web access logs, JSON-per-line), multiline start pattern, severity token. Users may enter a custom pattern with named captures.
   - Timestamp field and format detection with timezone override.
4. **Preview and override:** table of the first 100 parsed rows, field names and types editable, timestamp field and format, fields to drop.
5. **Target:** existing source (compatibility check: timestamp field present, collection exists) or new source (alias, collection, TTL, timestamp field; needs `manage`). Uploads into OpenTelemetry log sources map to the OTel log shape (`Timestamp`, `Body`, `SeverityText`, `LogAttributes`) so every log feature works.
6. **Import:** background `upload_jobs/<id>` streaming through the A5 bulk writer; progress, cancel, per-row error report (CSV download), summary, "Open in search".

## Privileges

`fileUpload` feature plus `createDoc` (or `write`) on the target; `manage` to create a source. Checked at analyze, at target selection and at import.

## Work items

1. Upload storage and sweeper; size and type validation (content sniffing, not extension only).
2. Analyzers: CSV, NDJSON, log pattern library, timestamp detection (common-utils, unit-tested).
3. Job runner on the A5 write path; error report.
4. UI: upload wizard (Mantine stepper), job status, entry points.
5. Docs: `docs/upload.md`.

## Tests

- Unit: analyzer fixtures (`port/golden` style) for each format, including messy CSV (embedded quotes, newlines in fields, BOM, mixed line endings), multiline Java stack traces, syslog with and without year, mixed timezones.
- Integration: end-to-end import into new and existing sources; cancel mid-import; resume after API restart; privilege refusals; oversized and spoofed files rejected.
- E2E: upload a CSV and a log file, override a field type, import, open in search, see expected counts.
- Performance: 100 MB NDJSON imports in under 2 minutes on the CI stack.

## Gate

- [ ] Analyzer fixture suite green.
- [ ] E2E upload flows green.
- [ ] Performance target met.
- [ ] README section 5 gate protocol satisfied.
