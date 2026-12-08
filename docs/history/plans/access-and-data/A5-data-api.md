# A5: Data API (add and change data)

Goal: a document and bulk API, wire-compatible with the request and response shapes common shippers and clients already speak, writing into team sources under data privileges.

Depends on: A2 (data grants), A4 (restricted-user rules), spike S5. Branch: `mm--a5-data-api`.

## Surface

Served on a dedicated listener (`CBT_DATA_API_PORT`, default `4330`, root-path routes for client compatibility) and mirrored under `/api/v2/data` on the main API. `{target}` is a source alias or alias pattern in the active team.

| Operation | Route | Privilege |
|---|---|---|
| Info | `GET /`, `HEAD /` | authenticated |
| Index (create or replace) | `PUT /{target}/_doc/{id}`, `POST /{target}/_doc` | `write` (`createDoc` when `op_type=create`) |
| Create | `PUT` or `POST /{target}/_create/{id}` | `createDoc` |
| Get / exists | `GET` or `HEAD /{target}/_doc/{id}`, `GET /{target}/_source/{id}` | `read` |
| Multi-get | `GET` or `POST /_mget`, `/{target}/_mget` | `read` |
| Update | `POST /{target}/_update/{id}` (`doc`, `doc_as_upsert`, `upsert`, script subset) | `write` |
| Delete | `DELETE /{target}/_doc/{id}` | `delete` |
| Bulk | `POST /_bulk`, `/{target}/_bulk` (NDJSON `index`, `create`, `update`, `delete`) | per action |
| Delete by query | `POST /{target}/_delete_by_query` | `read` + `delete` |
| Update by query | `POST /{target}/_update_by_query` (script subset) | `read` + `write` |
| Tasks | `GET /_tasks/{id}`, `POST /_tasks/{id}/_cancel` | owner or `manageTeam` |
| Count | `GET` or `POST /{target}/_count` | `read` |

Not supported, with explicit errors: templates, lifecycle policies, mapping changes, aliases, reindex, scripts outside the subset. Return shapes follow S5 so shippers that probe these do not fail hard (benign acknowledgments where S5 shows that is required).

## Semantics

- **Auth:** HTTP Basic (local user), `Authorization: Bearer` and `Authorization: ApiKey base64(id:key)` with org API keys. Team from the key, or `X-CBT-Team` for users.
- **Target resolution:** source alias (per-team unique, A0). Writes to a missing alias create a collection and source only with `manage` on a matching pattern and `CBT_DATA_API_AUTO_CREATE=true` (default false); new sources use a generic schema with a configurable timestamp field.
- **Keys:** `_id` maps to the document key in the source's collection; generated ids are 20-character URL-safe random strings. Ids must not collide with ingest's content-hash key format.
- **Versioning:** a per-document counter in an extended attribute (`cbt.v`), updated in the same sub-document mutation. `_version` and `_seq_no` return it, `_primary_term` is `1`. `if_seq_no`/`if_primary_term` and `version`/`version_type=internal` are enforced with CAS-guarded mutations; external versioning is refused.
- **Timestamps and expiry:** the source's timestamp field is required (or filled with now when the source setting allows); expiry follows ingest's rule (event time + collection TTL), reusing `packages/ingest/src/ttl.ts` moved to common-utils.
- **Query DSL subset** for by-query, `_count`: `match_all`, `match`, `match_phrase`, `term`, `terms`, `range`, `exists`, `prefix`, `wildcard`, `ids`, `query_string` (via the Lucene translator), `bool` (`must`, `filter`, `should`, `must_not`, `minimum_should_match`). Translator in `common-utils/src/dataApi/queryDsl.ts`; unknown clauses refused. Row filters from A4 are ANDed in.
- **Script subset** for update and update-by-query: assignments to `ctx._source.<path>` from literals or `params`, `ctx._source.remove('<path>')`, `ctx.op = 'noop'|'delete'`, and simple `if` on a field compare. Compiled to sub-document operations (single doc) or SQL++ `UPDATE … SET/UNSET` (by query). Everything else refused.
- **By-query execution:** batched `DELETE`/`UPDATE … WHERE … LIMIT n RETURNING META().id`, `conflicts=proceed|abort`, `wait_for_completion=false` returns a task id stored in `cbt_meta`; progress, cancel, throttling (`requests_per_second`).
- **Refresh:** `refresh=true|wait_for` waits for a `request_plus` count on the affected keyspace; default returns after the KV write.
- **Bulk:** streaming NDJSON parser, `CBT_DATA_API_MAX_BODY_BYTES` (default 100 MB), gzip, bounded KV concurrency (reuse the ingest writer), per-item status, top-level `errors`, `filter_path` support for common filters.
- **Restricted users** (row filter or field grant on the target): `createDoc` only; update, index-overwrite, delete and by-query refused.
- **Rate limits** per key via `utils/rateLimiter.ts`; destructive operations audited.

## Work items

1. Shared write path: move the ingest KV writer and TTL logic into common-utils.
2. Listener, router, auth adapters, error envelope, info document.
3. Document operations with versioning.
4. Bulk endpoint.
5. Query DSL and script-subset translators.
6. By-query operations and tasks.
7. Source alias uniqueness and auto-create.
8. Docs: `docs/data-api.md` with request and response examples and a shipper configuration section per S5.

## Tests

- Unit: query DSL translator golden tests; script-subset compiler (accepts subset, rejects everything else); NDJSON parser (malformed lines, huge lines, partial final line).
- Contract: a recorded corpus of request and response pairs (from the S5 shippers and hand-written cases) replayed against the API; responses must match field-for-field except volatile values.
- Integration: optimistic concurrency races; bulk with mixed actions and partial failures; by-query with conflicts, cancel and resume; privilege matrix per operation and per built-in role; restricted-user rules.
- Shipper E2E in CI: Fluent Bit and Vector containers ship a fixed log file; document counts and contents verified.
- Throughput: bulk ingest of 1M log documents at ≥ 70% of the OTLP ingest path's documents per second on the same stack.

## Gate

- [ ] Contract corpus green.
- [ ] Shipper E2E green for every shipper S5 marked supported.
- [ ] Privilege matrix green; destructive operations audited.
- [ ] Throughput target met.
- [ ] README section 5 gate protocol satisfied.
