# Running Couchbase Traces locally

Couchbase Traces has no browser-only local mode. It needs a Couchbase cluster
for telemetry and for app metadata, and the local mode was removed in Phase 10
(see `docs/history/port-notes.md`).

Run it with Docker Compose, the development stack (`make dev`) or the
single-container all-in-one image. All three are covered in the
[quick start](https://www.couchbase-traces.com/docs/getting-started/quick-start)
([source](docs/content/getting-started/quick-start.md)).

The all-in-one image bundles Couchbase Server Enterprise, so it is not
published. Build it with `make build-all-in-one`, then run it with at least 4 GB
of memory:

```bash
docker run --memory=4g -p 8080:8080 -p 4317:4317 -p 4318:4318 \
  ghcr.io/mminichino/couchbase-traces-all-in-one:1
```
