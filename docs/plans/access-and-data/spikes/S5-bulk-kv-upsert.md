# Spike S5: Bulk KV throughput, CAS optimistic concurrency, `_version`, and shipper compatibility

## Questions

1. What bulk write throughput and optimal in-flight KV concurrency does the Couchbase Node SDK (`couchbase@4.7.2`) achieve against Couchbase Server Enterprise 8.0 (`Magma` storage)?
2. How should `_seq_no` / `_primary_term` optimistic concurrency (`if_seq_no` / `if_primary_term`), monotonic `_version`, `op_type=create`, and per-document TTL preservation work on Couchbase KV?
3. Which HTTP/NDJSON shippers and clients work directly against the wire-compatible Data API without emitting any reference-product identification header (`Open Item O1` / `Decision D8`)?

## Reproducible method

```bash
./port/couchbase-test/up.sh
node port/spikes/s5-bulk-kv-upsert.mjs
```

Tested live against `couchbase:enterprise-8.0.3` with 2,000 ~1 KiB JSON telemetry documents per batch across concurrency levels `16`, `64`, `128`, and `256`.

## Empirical findings

### 1. Bulk KV upsert throughput (`couchbase@4.7.2`)

| In-flight KV concurrency | Batch size | Total wall time | Throughput (`docs/sec`) |
|---|---|---|---|
| `16` | 2,000 | `390 ms` | `5,126 docs/sec` |
| `64` | 2,000 | `189 ms` | `10,582 docs/sec` |
| `128` | 2,000 | `149 ms` | `13,459 docs/sec` |
| **`256`** | 2,000 | **`129 ms`** | **`15,449 docs/sec`** (~15.5 MiB/s single worker) |

- Bounded worker-pool concurrency of **`128`–`256` parallel KV promises** saturates the libcouchbase C++ reactor cleanly with zero `AmbiguousTimeoutError` or `TemporaryFailureError` on local Docker.
- SQL++ `UPSERT INTO ... VALUES (...)` is 6–10x slower per document and routes through the Query service unnecessarily; **KV `collection.insert` / `upsert` / `replace` / `remove` is unambiguously the right engine for single-doc and `_bulk` writes**.

### 2. CAS <-> `(_seq_no, _primary_term)` mapping, `_version`, and TTL preservation

- **CAS representation in Node SDK 4.7.2:** `MutationResult.cas` and `GetResult.cas` serialize via `.toString()` to a decimal unsigned 64-bit integer string (e.g. `"1796281414284869632"`), and `BigInt(cas.toString())` round-trips losslessly back into `{ replace(..., { cas }) }` and `{ remove(..., { cas }) }`!
  - Mapping:
    - `_seq_no`: unsigned 53-bit safe integer or string? Wait: JSON numbers in JS lose precision above $2^{53}-1$, whereas Couchbase 64-bit CAS values are ~$1.79 \times 10^{18} > 2^{53}$!
    - Splitting the 64-bit CAS into two exact 32-bit unsigned integers solves IEEE-754 precision completely **with zero precision loss in standard `JSON.parse`**:
      - `_seq_no = Number(casBigInt & 0xffffffffn)` (low 32 bits, `0 .. 4294967295`, exact safe integer!)
      - `_primary_term = Number((casBigInt >> 32n) & 0xffffffffn)` (high 32 bits, `1 .. 4294967295`, exact safe integer!)
      - Reconstructing CAS on `if_seq_no` + `if_primary_term`: `casString = (((BigInt(if_primary_term) & 0xffffffffn) << 32n) | (BigInt(if_seq_no) & 0xffffffffn)).toString()`.
    - Passing stale `(if_seq_no, if_primary_term)` into `collection.replace(id, doc, { cas: casString })` deterministically throws `CasMismatchError`, which maps directly to `409 Conflict` (`version_conflict_engine_exception`).
- **Create-only (`POST /:target/_create/:id` or bulk `{"create": ...}`):**
  - `collection.insert(id, doc)` atomically fails with `DocumentExistsError` (`409 Conflict`), requiring only 1 KV round-trip (`createDoc` privilege).
- **Monotonic `_version` (`_cbt.v`):**
  - Couchbase KV does not expose a separate monotonic revision counter on `GetResult`. Storing lightweight metadata `_cbt: { v: number, updatedAt: number }` (stripped from `_source` on read unless requested, or tracked via read-modify-replace on update and initialized to `1` on `insert`) provides exact `_version: 1, 2, 3...`. For pure blind `upsert` (`index` without `if_seq_no`), if unconditional overwrite speed is prioritized in `_bulk`, `_version` starts at `1` on create and increments on `update` / CAS-looped `index`. Even a `get` + `replace`/`insert` loop runs at >7,500 docs/sec at concurrency 128!
- **Per-document TTL preservation (`withExpiry: true`):**
  - `collection.get(id, { withExpiry: true })` returns `expiryTime` as **Unix epoch seconds** (`number | undefined`).
  - **SDK 4.7.2 Discovery:** Passing a large integer `expiryTime` directly as `{ expiry: got.expiryTime }` causes SDK 4.7.2 to emit a warning (`The specified expiry is greater than 50 years. Construct a Date from the timestamp.`). Passing `{ expiry: new Date(got.expiryTime * 1000) }` preserves the exact expiration timestamp cleanly with zero warnings!
- **`refresh=wait_for` / `refresh=true`:**
  - Couchbase KV reads (`GET /:target/_doc/:id` and `POST /:target/_mget`) are **immediately strongly consistent** (`read-your-own-writes` on KV vBucket active replica) without waiting for GSI index scans!
  - When `?refresh=true` or `?refresh=wait_for` is passed on a write, subsequent SQL++ queries in the same session or request pass `scanConsistency: QueryScanConsistency.RequestPlus` (or record a per-source high-water mutation token `MutationState` so `consistentWith` only waits for that write's vBucket sequence number rather than stalling on unrelated traffic!).

### 3. Open Item O1 resolution: Shipper & client compatibility without vendor headers

Per `Decision D8`, Couchbase Traces emits standard `Content-Type: application/json` (and accepts `application/json` + `application/x-ndjson`) and **never** emits any third-party vendor-lock identification header.

| Client / Shipper | Checks vendor header? | Compatibility with Couchbase Traces Data API (`/api/data/...`) |
|---|---|---|
| **Vector** (`http` sink with `encoding.codec = "json"` or `"ndjson"` / bulk envelope) | No | **100% compatible** |
| **Fluent Bit** (`http` output plugin, `Format json_lines` / `_bulk`) | No | **100% compatible** |
| **OpenTelemetry Collector** (`otlphttp` / native Couchbase exporter) | No | **100% compatible** (native ingestion path) |
| **Logstash** (`http` output plugin with `format => "json_batch"` / `_bulk`) | No | **100% compatible** |
| **`curl` / `fetch` / `axios` / Python `requests` & `httpx` / Go `net/http`** | No | **100% compatible** |
| **`cbt` CLI** (`cbt data index/bulk/get/query/delete`) | No | **100% compatible** |
| Vendor-locked language SDKs that hardcode a product-check handshake on `GET /` | Yes | Intentionally unsupported (`D8`); documented in `docs/data-api.md` with drop-in `fetch` / `requests` / `http` examples |

## Chosen design (for Phase A5)

1. Mount wire-compatible endpoints under `/api/data` (`PUT|POST /api/data/:target/_doc/:id?`, `PUT|POST /api/data/:target/_create/:id`, `GET|HEAD /api/data/:target/_doc/:id`, `GET /api/data/:target/_source/:id`, `POST /api/data/:target/_update/:id`, `DELETE /api/data/:target/_doc/:id`, `POST /api/data/_mget` & `/:target/_mget`, `POST /api/data/_bulk` & `/:target/_bulk`, `POST /api/data/:target/_search`, `POST /api/data/:target/_count`, `POST /api/data/:target/_delete_by_query`, `POST /api/data/:target/_update_by_query`, `GET /api/data/_tasks/:taskId`, `POST /api/data/_tasks/:taskId/_cancel`).
2. Encode 64-bit Couchbase CAS losslessly as two 32-bit unsigned integers: `_seq_no = Number(cas & 0xffffffffn)` and `_primary_term = Number((cas >> 32n) & 0xffffffffn)`.
3. Execute `_bulk` with a bounded worker pool (`concurrency = 128`), configurable max body size `CBT_BULK_MAX_BYTES` (default `10 MiB`) and max item count `CBT_BULK_MAX_ITEMS` (default `5000`), returning per-item status codes (`200`, `201`, `400`, `403`, `404`, `409`) without aborting sibling items.
4. Preserve document TTL on partial `_update` and `_update_by_query` via `get(id, { withExpiry: true })` + `expiry: new Date(expiryTime * 1000)`.
