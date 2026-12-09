# Couchbase Traces OpenTelemetry collector

Custom-built OpenTelemetry Collector for Couchbase Traces, compiled via
[OCB (OpenTelemetry Collector Builder)](https://github.com/open-telemetry/opentelemetry-collector/tree/main/cmd/builder).
Telemetry leaves the collector through **OTLP HTTP** to the Couchbase ingest
service (no other storage or Prometheus remote-write exporters). The binary
still includes commonly-used core and contrib receivers/processors for user
custom configs and OpAMP-managed pipelines.

## Architecture

### Build process

The collector binary is built during `docker build` via a multi-stage
Dockerfile:

1. The `ocb` binary is copied from the official
   `otel/opentelemetry-collector-builder:<version>` image
2. It's placed into a `golang:<version>-alpine` base (the official OCB image may
   ship an older Go than the contrib modules require)
3. Version placeholders in `builder-config.yaml` are substituted via `sed`
4. `ocb` compiles the custom binary from the resolved manifest

### Key files

| File                  | Purpose                                                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `builder-config.yaml` | OCB manifest — declares which components to include. Uses `__OTEL_COLLECTOR_VERSION__` and `__OTEL_COLLECTOR_CORE_VERSION__` placeholders substituted at build time. |
| `go.mod`              | Placeholder Go module (collector binary is built by OCB only)                                                                                                        |

### Dockerfiles that build this collector

| Dockerfile                         | Description                                       |
| ---------------------------------- | ------------------------------------------------- |
| `docker/otel-collector/Dockerfile` | Standalone collector image (dev + prod targets)   |
| `docker/cbt/Dockerfile`            | All-in-one image (Couchbase, API, App, collector) |

### Version configuration

The collector version is controlled by two variables:

- **`OTEL_COLLECTOR_VERSION`** — The contrib/core component version (e.g.
  `0.149.0`)
- **`OTEL_COLLECTOR_CORE_VERSION`** — The core confmap provider version (e.g.
  `1.55.0`)

These are defined in the root `.env` file and passed as Docker build args. Both
Dockerfiles also have matching `ARG` defaults as fallbacks for standalone
builds.

## Running and configuring the collector

User-facing documentation lives on the docs site:

- [OpenTelemetry collector](https://www.couchbase-traces.com/docs/ingest/opentelemetry-collector):
  ports, OpAMP and standalone modes, included components, span metrics, and
  custom config with `CUSTOM_OTELCOL_CONFIG_FILE`.
- [Datadog and StatsD ingestion](https://www.couchbase-traces.com/docs/ingest/datadog-statsd).

The source for those pages is in `docs/content/ingest/`. The component list the
binary is built from is `builder-config.yaml`.

Pipeline `processors:` lists live in `docker/otel-collector/config.yaml` (OpAMP
mode) and are inherited by `docker/otel-collector/config.standalone.yaml`
(standalone mode). The OpAMP remote config from
`packages/api/src/opamp/controllers/opampController.ts` intentionally does not
set `processors:` on pipelines, so the bootstrap and custom config merge is not
overwritten.

## Upgrading the OTel Collector version

### Step 1: Look up the core version

Check the upstream contrib manifest to find the core provider version that
corresponds to the new contrib version:

https://github.com/open-telemetry/opentelemetry-collector-releases/blob/main/distributions/otelcol-contrib/manifest.yaml

Look at the `providers:` section — the core version follows a different scheme
(e.g. contrib `0.149.0` corresponds to core `1.55.0`).

### Step 2: Update these files

**`.env`** (root) — primary source of truth:

```
OTEL_COLLECTOR_VERSION=<new_version>
OTEL_COLLECTOR_CORE_VERSION=<new_core_version>
```

**`docker/otel-collector/Dockerfile`** — ARG defaults:

```dockerfile
ARG OTEL_COLLECTOR_VERSION=<new_version>
ARG OTEL_COLLECTOR_CORE_VERSION=<new_core_version>
```

**`docker/cbt/Dockerfile`** — ARG defaults:

```dockerfile
ARG OTEL_COLLECTOR_VERSION=<new_version>
ARG OTEL_COLLECTOR_CORE_VERSION=<new_core_version>
```

**`smoke-tests/otel-collector/docker-compose.yaml`** — fallback defaults:

```yaml
args:
  OTEL_COLLECTOR_VERSION: ${OTEL_COLLECTOR_VERSION:-<new_version>}
  OTEL_COLLECTOR_CORE_VERSION: ${OTEL_COLLECTOR_CORE_VERSION:-<new_core_version>}
```

### Files you do NOT need to change

- `packages/otel-collector/builder-config.yaml` — uses placeholders, substituted
  at build time
- `docker-compose.dev.yml` — reads from `.env` automatically
- `docker-compose.ci.yml` — reads from `.env` automatically

### Step 3: Verify

Build the image and check the version:

```bash
docker build -f docker/otel-collector/Dockerfile --target dev -t cbt-otel-test .
docker run --rm --entrypoint /otelcontribcol cbt-otel-test --version
docker rmi cbt-otel-test
```

## Adding a custom component

There are two approaches for including custom components, depending on whether
the component source lives in this monorepo or is published as a standalone Go
module.

### Approach A: Local source (monorepo development)

Best for active development — iterate on the component alongside the rest of the
codebase without needing to publish a Go module tag on every change.

1. Create the Go module under this package (e.g.
   `packages/otel-collector/receiver/myreceiver/`) with its own `go.mod`.

2. Add an entry to `builder-config.yaml` under the appropriate section with a
   `path:` directive pointing to the local module:

   ```yaml
   receivers:
     - gomod:
         github.com/mminichino/couchbase-traces/packages/otel-collector/receiver/myreceiver
         v0.0.0
       path: ./receiver/myreceiver
   ```

3. **Update the Dockerfiles** to copy the component source into the OCB build
   stage. Currently, only `builder-config.yaml` is copied. In both
   `docker/otel-collector/Dockerfile` and `docker/cbt/Dockerfile`, expand the
   `COPY` line in the `ocb-builder` stage:

   ```dockerfile
   # Before (only copies the manifest):
   COPY packages/otel-collector/builder-config.yaml .

   # After (also copies custom component source):
   COPY packages/otel-collector/builder-config.yaml .
   COPY packages/otel-collector/receiver/ ./receiver/
   ```

   Or, to copy everything at once (simpler, but any change to files in
   `packages/otel-collector/` will invalidate the Docker layer cache for the OCB
   build stage):

   ```dockerfile
   COPY packages/otel-collector/ .
   ```

4. Add the component to the relevant OTel config files and/or the OpAMP
   controller (`packages/api/src/opamp/controllers/opampController.ts`).

### Approach B: Published Go module (remote reference)

Best for stable, versioned components — especially useful for components shared
across repos or distributed to external users. No Dockerfile `COPY` changes
needed.

1. Publish the component as a Go module with a tagged version (e.g.
   `github.com/example-org/my-otel-receiver v0.1.0`). For modules in a monorepo
   subdirectory, the Git tag must include the module path prefix (e.g.
   `packages/otel-collector/receiver/myreceiver/v0.1.0`).

2. Add an entry to `builder-config.yaml` **without** a `path:` directive — OCB
   will fetch it via the Go module proxy, just like contrib components:

   ```yaml
   receivers:
     - gomod: github.com/example-org/my-otel-receiver v0.1.0
   ```

   No Dockerfile changes needed — OCB downloads it during `go mod download`.

3. Add the component to the relevant OTel config files and/or the OpAMP
   controller.

### Which approach to use?

|                             | Local (`path:`)      | Remote (`gomod:`)                 |
| --------------------------- | -------------------- | --------------------------------- |
| Dockerfile COPY needed      | Yes                  | No                                |
| Works with unpublished code | Yes                  | No — must be tagged and published |
| Dev iteration speed         | Fast — rebuild image | Must push, tag, wait for proxy    |
| Monorepo friendly           | Yes                  | Requires proper Go module tagging |
| Best for                    | Active development   | Stable/shared components          |

For most Couchbase Traces development, **Approach A (local source)** is
recommended. Use Approach B when the component is mature and independently
versioned.
