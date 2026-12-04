# Access & data empirical spikes (A0)

Runnable reproduction scripts for Phase A0 spikes (`S1`–`S7`). Full findings and architectural decisions are recorded in `docs/plans/access-and-data/spikes/`.

## Running

- **S1 (SQL++ query inventory):**
  ```bash
  node port/spikes/s1-query-inventory.mjs
  ```
- **S2, S3, S4, S5 (Couchbase Server Enterprise 8.0.x live benchmarks):**
  ```bash
  ./port/couchbase-test/up.sh
  node port/spikes/s2-explain-keyspaces.mjs
  node port/spikes/s3-fls-projection.mjs
  node port/spikes/s4-rls-index-plans.mjs
  node port/spikes/s5-bulk-kv-upsert.mjs
  docker compose -p cbt-couchbase-test -f port/couchbase-test/docker-compose.yml down
  ```
- **S6 (Headless Chromium PDF/PNG render benchmark):**
  ```bash
  node port/spikes/s6-playwright-pdf.mjs
  ```
- **S7 (OIDC, SAML 2.0, and ZIP library inspection):**
  ```bash
  node port/spikes/s7-sso-libraries.mjs
  ```
