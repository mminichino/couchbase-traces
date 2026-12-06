# Couchbase Traces

Couchbase Traces is an observability UI for logs, traces, metrics, and sessions.
It is derived from HyperDX and runs on **Couchbase Server Enterprise 8.x**
(self-managed) and **Capella**, with SQL++ in place of ClickHouse. Telemetry and
app metadata (teams, users, dashboards, alerts) both live in Couchbase; no
ClickHouse or MongoDB is needed.

## Status

Couchbase Traces includes full observability search, dashboards, traces,
metrics, sessions, alerts, and Kubernetes views on Couchbase SQL++, plus
enterprise access control and data workflows:

- **Multi-team & granular RBAC** with row-level (RLS) and field-level (FLS)
  security ([docs/rbac.md](docs/rbac.md), [docs/security.md](docs/security.md))
- **Enterprise Single Sign-On** via OpenID Connect and SAML 2.0 with JIT
  provisioning and IdP group-to-team mapping ([docs/sso.md](docs/sso.md))
- **Document & Bulk Data API** (`/api/v2/data/*`) compatible with Beats,
  Fluent Bit, Vector, and Logstash ([docs/data-api.md](docs/data-api.md))
- **Browser file upload** for CSV, NDJSON, and unstructured log files
  ([docs/upload.md](docs/upload.md))
- **Data & visual reporting** exporting CSV, NDJSON, multi-tile ZIP, and
  headless-Chromium dashboard PDF/PNG ([docs/reporting.md](docs/reporting.md))

PromQL and the careers page are dropped, and the ClickHouse pages are replaced
by Couchbase equivalents; each exception is signed off in
[docs/parity.md](docs/parity.md). The latest acceptance run is in
[docs/acceptance.md](docs/acceptance.md).

## Supported versions

| Component             | Supported                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Couchbase Server      | Enterprise Edition 8.0 or later (dev and CI use `enterprise-8.0.3`); Community Edition and 7.x are not supported |
| Capella               | Clusters on Server 8.x                                                                                           |
| Services              | Data, Query, Index, Search                                                                                       |
| Bucket storage        | Magma                                                                                                            |
| Node.js (development) | 22 or later                                                                                                      |

## Images

| Image                   | Name                                                 |
| ----------------------- | ---------------------------------------------------- |
| UI and API              | `ghcr.io/mminichino/couchbase-traces`                |
| Ingest                  | `ghcr.io/mminichino/couchbase-traces-ingest`         |
| PDF/PNG Reporter        | `ghcr.io/mminichino/couchbase-traces-reporter`       |
| OpenTelemetry collector | `ghcr.io/mminichino/couchbase-traces-otel-collector` |

Releases are tagged `X.Y.Z`, `X.Y`, `X`, and `latest`. The all-in-one image
bundles Couchbase Server Enterprise and is not published; build it locally with
`make build-all-in-one`. See [DEPLOY.md](DEPLOY.md).

## Upgrading from HyperDX

Couchbase Traces is not a drop-in replacement for a HyperDX deployment:

- There is no ClickHouse or MongoDB. Telemetry goes to Couchbase collections
  through the ingest service, and app metadata goes to the `cbt_meta` bucket.
- Environment variables use the `CBT_` prefix (for example `HYPERDX_API_KEY` is
  `CBT_API_KEY`).
- HyperDX data is not migrated.

## Deploy

- [DEPLOY.md](DEPLOY.md): Helm chart, images, Docker Compose, and configuration
- [Helm chart (`charts/couchbase-traces`)](charts/couchbase-traces/README.md)
- [Self-managed Couchbase](docs/self-managed.md)
- [Capella](docs/capella.md)

## Development

Requirements: Docker (6 GB+ memory), Node.js 22+, and Yarn 4.

```bash
yarn setup
make dev              # Couchbase dev stack
make dev-sample-data  # synthetic OTLP after first login

make ci-lint
make ci-unit
make e2e              # Playwright full stack on Couchbase
```

Full setup, sample data, and tests: [docs/development.md](docs/development.md).
Releases: [docs/release.md](docs/release.md). Open and proposed work:
[docs/backlog.md](docs/backlog.md). Contribution workflow:
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
