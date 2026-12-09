---
title: "Data API"
description: "Document and bulk API compatible with Beats, Fluent Bit, Vector, and Logstash."
sidebar_position: 2
---
# Data API

Couchbase Traces provides a wire-compatible HTTP and NDJSON Document & Bulk Data API so standard log shippers, ETL jobs, and scripts can index, read, update, count, and delete documents directly in team sources governed by RBAC, row-level security, and field-level security.

## Listeners and base URLs

| Surface | Default address | Typical caller |
|---|---|---|
| Dedicated Data API listener | `http://<host>:4330/` (`CBT_DATA_API_PORT`, default `4330`) | Log shippers (Fluent Bit, Vector, Logstash) and CLI/SDK scripts expecting root-path endpoints (`/_bulk`, `/:target/_doc/:id`) |
| Main API mirror | `http://<host>:8000/api/v2/data/` | Browser-proxied integrations and services that route all API traffic through a single ingress |

Disable the standalone listener by setting `CBT_DATA_API_ENABLED=false`. Both surfaces enforce the exact same authentication, rate limits, data privileges, and error envelopes.

Per project policy, `GET /` returns standard `application/json` cluster metadata and never emits third-party vendor-lock headers. Standard HTTP/NDJSON shippers and HTTP clients work out of the box.

## Authentication and active team

Every Data API request must authenticate with one of:

1. **Bearer API key:** `Authorization: Bearer cbt_org_<secret>` (or a personal access key).
2. **Base64 `ApiKey`:** `Authorization: ApiKey <base64(id:key)>` or `Authorization: ApiKey <base64(:key)>`.
3. **HTTP Basic:**
   - Shipper API key mode: `Authorization: Basic <base64(api_key:cbt_org_<secret>)>` (also accepts usernames `api`, `apikey`, `_key`, empty username, or the key's user ID).
   - Local user credentials: `Authorization: Basic <base64(email:password)>`.

**Team resolution:**
- Organization API keys (`cbt_org_...`) are bound to their owning team and reject cross-team `X-CBT-Team` headers with `403 security_exception`.
- Multi-team human users select the target team via `X-CBT-Team: <teamId>` (defaulting to their active/primary team when omitted).

## Target resolution and source aliases

`{target}` in Data API paths resolves against the active team's **Source alias** (`alias` on a Source, defaulting to a slugified source name).

- Read-only endpoints (`_mget`, `_count`) accept exact aliases or comma-separated / wildcard patterns (for example `logs-*`), intersected with the caller's authorized sources.
- Single-document writes (`_doc`, `_create`, `_update`, `DELETE`) require an exact source alias.
- **Auto-create (disabled by default):** When `CBT_DATA_API_AUTO_CREATE=true` and the caller holds `manage` on a matching source pattern, writing to an unknown alias creates the Couchbase collection and registers a new Log source in the active team using `CBT_DATA_API_DEFAULT_TIMESTAMP_FIELD` (default `@timestamp`).

## Privileges and restricted-user rules

| Operation | Route | Required source privilege |
|---|---|---|
| Cluster info | `GET /`, `HEAD /` | Authenticated principal |
| Create only | `PUT\|POST /:target/_create/:id`, `POST /:target/_doc?op_type=create`, bulk `create` | `createDoc` (or `write`) |
| Index (create or replace) | `PUT /:target/_doc/:id`, `POST /:target/_doc`, bulk `index` | `write` (`createDoc` when omitting `_id` on `POST /:target/_doc` or bulk `index`) |
| Get / exists / source | `GET\|HEAD /:target/_doc/:id`, `GET /:target/_source/:id`, `POST /_mget`, `POST /:target/_mget` | `read` |
| Partial or scripted update | `POST /:target/_update/:id`, bulk `update` | `write` |
| Delete document | `DELETE /:target/_doc/:id`, bulk `delete` | `delete` |
| Count | `GET\|POST /:target/_count` | `read` |
| Update by query | `POST /:target/_update_by_query` | `read` + `write` |
| Delete by query | `POST /:target/_delete_by_query` | `read` + `delete` |
| Async tasks | `GET /_tasks/:taskId`, `POST /_tasks/:taskId/_cancel` | Task creator or `manageTeam` |

**Restricted principals (row filter or field grant on target):**
- Principals whose effective access on `{target}` includes a row filter (`rowFilter`) or field grant (`fieldGrant`) can **read** (filtered by RLS and projected by FLS) and **append new documents** (`createDoc`).
- Overwrites (`PUT /:target/_doc/:id` without `op_type=create`), `_update`, `DELETE`, `_update_by_query`, and `_delete_by_query` are refused with `403 security_exception` so restricted users cannot blind-overwrite or probe hidden rows/fields.

## Versioning, optimistic concurrency, and TTL

- Every document written through the Data API stores an atomic monotonic revision counter in the Couchbase sub-document extended attribute `cbt.v`, returned as both `_version` and `_seq_no` with `_primary_term: 1`.
- Conditional writes and deletes support `?if_seq_no=<n>&if_primary_term=1` as well as `?version=<n>&version_type=internal` via Couchbase CAS. Stale revisions return `409 Conflict` (`version_conflict_engine_exception`). External `version_type` values are rejected with `400 validation_exception`.
- Incoming documents validate or populate the source's configured timestamp field (automatically falling back to `@timestamp` or `timestamp` on shipper payloads) and apply the source kind's retention TTL (`CBT_LOGS_TTL_DAYS`, `CBT_TRACES_TTL_DAYS`, `CBT_METRICS_TTL_DAYS`, `CBT_SESSIONS_TTL_DAYS`). Partial updates preserve existing document TTL.
- Passing `?refresh=true` or `?refresh=wait_for` waits for a `request_plus` GSI synchronization probe on the target keyspace before returning.

## Request and response examples

### Index, optimistic concurrency, and partial update

```bash
# Create a new document (append-only safe)
curl -sS -X PUT "http://localhost:4330/app-logs/_create/evt-1001" \
  -H "Authorization: Bearer $CBT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"@timestamp":"2026-04-18T12:00:00Z","ServiceName":"checkout","SeverityText":"INFO","Body":"order placed","attempt":1}'
```

```json
{
  "_index": "app-logs",
  "_id": "evt-1001",
  "_version": 1,
  "result": "created",
  "_shards": { "total": 1, "successful": 1, "failed": 0 },
  "_seq_no": 1,
  "_primary_term": 1
}
```

```bash
# CAS-guarded scripted update
curl -sS -X POST "http://localhost:4330/app-logs/_update/evt-1001?if_seq_no=1&if_primary_term=1" \
  -H "Authorization: Bearer $CBT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"script":{"source":"ctx._source.attempt = params.next","params":{"next":2}}}'
```

### Bulk NDJSON (`POST /_bulk` and `POST /:target/_bulk`)

Supports `Content-Type: application/x-ndjson` (and `Content-Encoding: gzip`), up to `CBT_DATA_API_MAX_BODY_BYTES` (default `100 MiB`), with `?filter_path=` response filtering (e.g. `?filter_path=errors,items.*.error`).

```bash
curl -sS -X POST "http://localhost:4330/app-logs/_bulk?filter_path=took,errors,items.*.status" \
  -H "Authorization: Bearer $CBT_API_KEY" \
  -H "Content-Type: application/x-ndjson" \
  --data-binary $'{"create":{"_id":"b-1"}}\n{"@timestamp":"2026-04-18T12:01:00Z","Body":"first"}\n{"update":{"_id":"b-1"}}\n{"doc":{"SeverityText":"WARN"}}\n'
```

### Query DSL subset, by-query mutations, and async tasks

`_count`, `_update_by_query`, and `_delete_by_query` accept the supported Query DSL subset:
- Leaf clauses: `match_all`, `match`, `match_phrase`, `term`, `terms`, `range` (`gt`, `gte`, `lt`, `lte`), `exists`, `prefix`, `wildcard`, `ids`, and `query_string` (Lucene syntax).
- Compound clause: `bool` (`must`, `filter`, `should`, `must_not`, `minimum_should_match`).

The supported update script subset compiles safely to sub-document mutations / SQL++ without arbitrary code execution:
- Field assignments from literals or `params.*`: `ctx._source.env = 'prod'`, `ctx._source.meta.tier = params.tier`
- Field removal: `ctx._source.remove('tempField')`
- Control operations: `ctx.op = 'noop'`, `ctx.op = 'delete'`
- Conditional guard: `if (ctx._source.status == 500) { ctx._source.SeverityText = 'ERROR' }`

```bash
# Launch background delete-by-query task with throttling
curl -sS -X POST "http://localhost:4330/app-logs/_delete_by_query?wait_for_completion=false&requests_per_second=500&conflicts=proceed" \
  -H "Authorization: Bearer $CBT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"query":{"bool":{"filter":[{"term":{"ServiceName":"debug-svc"}},{"range":{"Timestamp":{"lt":"2026-04-01T00:00:00Z"}}}]}}}'
```

Poll progress with `GET /_tasks/<nodeId>:<taskId>` and cancel an active job with `POST /_tasks/<nodeId>:<taskId>/_cancel`.

## Shipper configurations

Assign a dedicated least-privilege Organization API key using the built-in **`Data Ingestor`** role (`createDoc` only) for append-only log shipping.

### Fluent Bit

```ini
[OUTPUT]
    Name               es
    Match              *
    Host               cbt.internal
    Port               4330
    Index              app-logs
    Suppress_Type_Name On
    Write_Operation    create
    HTTP_User          api_key
    HTTP_Passwd        ${CBT_INGEST_API_KEY}
    tls                Off
```

### Vector

```toml
[transforms.cbt_bulk_lines]
type = "remap"
inputs = ["app_logs"]
source = '''
payload = encode_json(.)
. = { "message": "{\"create\":{}}\n" + payload }
'''

[sinks.couchbase_traces]
type = "http"
inputs = ["cbt_bulk_lines"]
uri = "http://cbt.internal:4330/app-logs/_bulk"
method = "post"
encoding.codec = "text"
framing.method = "newline_delimited"
request.headers."Content-Type" = "application/x-ndjson"
auth.strategy = "bearer"
auth.token = "${CBT_INGEST_API_KEY}"
compression = "gzip"
```

### Logstash

```ruby
output {
  http {
    url => "http://cbt.internal:4330/app-logs/_bulk"
    http_method => "post"
    format => "message"
    content_type => "application/x-ndjson"
    headers => { "Authorization" => "Bearer ${CBT_INGEST_API_KEY}" }
    message => '{"create":{}}
%{message}'
  }
}
```

### Python (`requests`)

```python
import json, os, requests

lines = []
for i in range(100):
    lines.append(json.dumps({"create": {}}))
    lines.append(json.dumps({"@timestamp": "2026-04-18T12:00:00Z", "Body": f"event {i}"}))

resp = requests.post(
    "http://localhost:4330/app-logs/_bulk",
    headers={
        "Authorization": f"Bearer {os.environ['CBT_INGEST_API_KEY']}",
        "Content-Type": "application/x-ndjson",
    },
    data="\n".join(lines) + "\n",
    timeout=10,
)
resp.raise_for_status()
assert not resp.json()["errors"]
```

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `CBT_DATA_API_ENABLED` | `true` | Enable the standalone Data API HTTP listener |
| `CBT_DATA_API_PORT` | `4330` | Port for the standalone Data API HTTP listener |
| `CBT_DATA_API_CONCURRENCY` | `128` | Max concurrent Couchbase KV mutations per bulk request |
| `CBT_DATA_API_MAX_BODY_BYTES` | `104857600` (`100 MiB`) | Maximum uncompressed HTTP body size for `_bulk` |
| `CBT_DATA_API_MAX_DOC_BYTES` | `20971520` (`20 MiB`) | Maximum UTF-8 byte size for a single JSON document |
| `CBT_DATA_API_BATCH_SIZE` | `500` | Default SQL++ page size for `_update_by_query` / `_delete_by_query` |
| `CBT_DATA_API_MAX_BY_QUERY_DOCS` | `100000` | Safety cap on documents mutated per by-query call |
| `CBT_DATA_API_RATE_LIMIT_MAX` | `6000` | Max requests per minute per principal / API key |
| `CBT_DATA_API_PASSWORD_AUTH` | `true` | Accept Basic auth with a user's email and password. Set `false` to allow API keys only (Basic with a key, `ApiKey`, `Bearer`). Failed password attempts share the login budget (`CBT_AUTH_RATE_LIMIT_MAX` per `CBT_AUTH_RATE_LIMIT_WINDOW_MS`, per client address and per account); once it is spent the API answers `429` with `Retry-After`, even for the right password, until the window ends. API keys are never limited by it. |
| `CBT_DATA_API_AUTO_CREATE` | `false` | Allow auto-creating collections & Log sources on missing target aliases (requires `manage`) |
| `CBT_DATA_API_DEFAULT_TIMESTAMP_FIELD` | `@timestamp` | Timestamp field configured on auto-created Log sources |
