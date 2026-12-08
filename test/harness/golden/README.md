# Golden results

Normalized Couchbase results for charts, Lucene, functions, and ingest.
`test/harness/golden/run.sh` is the regression gate.

## Anchor time

Every golden uses an **anchor**: current time floored to 00:00 UTC on the most
recent Monday. Datasets load in the hour before that anchor (see `lib/dataset.mjs`).
Timestamps in stored results are **offsets in milliseconds** from the anchor.

## Replay

```bash
test/harness/golden/run.sh              # all suites with goldens
test/harness/golden/run.sh --suite charts
```

Uses `test/harness/golden/docker-compose.yml` (Couchbase + ingest + Couchbase-only collector).

## Layout

| Path | Purpose |
|------|---------|
| `cases/` | Chart, Lucene, and function case definitions |
| `divergences.json` | Allowed chart divergences |
| `lib/couchbase-init.sh` | Cluster init for replay/E2E |
| `lib/ingest-payloads.mjs` | OTLP payloads for ingest goldens |
| `lib/stack-replay.sh` | Couchbase replay stack |
