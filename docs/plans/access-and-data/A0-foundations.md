# A0: Foundations, spikes and designs

Goal: settle every design risk before code that depends on it, and put the naming guard in place.

Depends on: nothing. Branch: `mm--a0-foundations`.

## Scope

In: naming guard, seven spikes with written results, metadata document designs, privilege catalog sign-off.
Out: product code (spike code lives in `port/spikes/` or a scratch branch and is not merged).

## Work items

1. **Naming guard.** `scripts/ci/check-reference-product-text.mjs`, modeled on `check-legacy-store-text.mjs`. Scans tracked files (excluding `node_modules`, `licenses/`, `docs/upstream/`) case-insensitively for the reference product names. Store the patterns base64-encoded so the script itself names nothing. Wire into `make ci-lint` and `.github/workflows/main.yml`.
   - Current hits: four files under `packages/cbt-eval/src/` (`__tests__/latency-spike.test.ts`, `scenarios/error-root-cause/generate.ts`, `scenarios/latency-spike/generate.ts`, `scenarios/latency-spike/ground-truth.json`). Replace the synthetic service names with neutral ones (for example `search-cluster`) and regenerate ground truth; allowlist only if an eval baseline depends on the exact string.
2. **Spikes.** Each writes `docs/plans/access-and-data/spikes/S<n>-<slug>.md` with method, results and a recommendation.
   - **S1 Query inventory.** Every place SQL++ is issued: `packages/app` (`dataClient.ts`, `query.ts`, `couchbase/`, hooks, field and value lists, `INFER`, cluster page), `packages/api` (`routers/api/couchbase.ts`, `couchbaseCluster.ts`, external API v2 `charts.ts` and `search.ts`, MCP tools, `tasks/checkAlerts`, AI controllers), CLI. Classify each as renderable from a config, metadata (schema or value discovery), or genuinely raw. Output: a table driving A3.
   - **S2 Keyspace extraction via `EXPLAIN`.** Confirm the plan JSON lists every keyspace for subqueries, CTEs, `UNION`, `JOIN`/`NEST`/`UNNEST`, `INFER`, `ADVISE`, and `system:` keyspaces, on 8.0.x. Measure latency and plan-cache hit rates. Decide whether `EXPLAIN` is the authoritative check on the raw path.
   - **S3 Row-filter performance.** On 10M `otel_logs` documents, compare (a) a predicate injected into the renderer's `WHERE` and (b) a secured derived table `FROM (SELECT … WHERE <filter>) AS t`. Check index selection and latency for search, histogram and group-by. Expected outcome: (a) primary, (b) rejected or fallback only.
   - **S4 Field projection functions.** Verify, against the 8.0 reference, the functions and object comprehensions needed to project allowed fields from fixed fields and from dynamic maps (`LogAttributes`, `ResourceAttributes`, `SpanAttributes`) with wildcards and except-lists.
   - **S5 Shipper compatibility.** For Fluent Bit, Vector, the OpenTelemetry Collector contrib bulk-document exporter, and any shipper the user names: what each sends and requires (root info document, version checks, response headers, template or lifecycle calls, auth schemes, compression, bulk sizes). Feeds A5 and open item O1.
   - **S6 Reporting worker image.** Playwright Chromium in a slim image: size, sandbox working as non-root under the default seccomp profile, cold-start time, memory per render. Decide between a separate `couchbase-traces-reporter` image and a profile in the all-in-one image.
   - **S7 SSO libraries.** `openid-client` and `@node-saml/node-saml` (or alternatives): maintenance, open CVEs, Node 22 support, PKCE, signed and encrypted assertion support, replay cache hooks. Keycloak image tag for CI covering both protocols.
3. **Metadata designs** (`docs/plans/access-and-data/designs.md`), in the `cbt_meta` key style already used by `packages/api/src/metadata/repos`:
   - `teams/<id>` additions: `isAdminTeam`, `roles[]`.
   - `memberships/<teamId>::<userId>`: `roles[]`, `origin` (`local` or `sso:<providerId>`), timestamps.
   - `roles/<name>`: features, team-admin privileges, data grants (patterns, privileges, row filter, field grant), `builtIn`.
   - `auth_providers/<id>`, `identities/<providerId>::<subject>`, `report_jobs/<id>`, `report_chunks/<jobId>::<n>`, `audit/<id>` (with TTL), `upload_jobs/<id>`.
   - Source alias: per-team unique `alias` on sources (sources have no unique name today), used as the data API target name.
   - Schema version bump plan in `metadata/schemaVersion.ts` and forward migrations per phase.
4. **Privilege catalog sign-off.** README section 3 reviewed against the route list (`packages/api/src/api-app.ts` mounts, `routers/api/*`, `routers/external-api/v2/*`, `mcp/tools`) so every route has a target privilege. Output: `docs/plans/access-and-data/route-privileges.md`.

## Tests

- Unit tests for the naming guard (detects encoded terms in code, docs, JSON; respects allowlist).
- Spike scripts runnable from `port/spikes/` against the dev stack; results reproducible.

## Gate

- [x] Naming guard merged and green on `main`.
- [x] S1–S7 written up with recommendations.
- [x] `designs.md` and `route-privileges.md` reviewed.
- [x] User decisions recorded: D6, D9, D10, D11, D12 (README section 2), O1, O2, S3 approach, S6 packaging.
- [x] README and phase files updated with any change the spikes force.
