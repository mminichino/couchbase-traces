# Couchbase Traces

Couchbase Traces is an observability UI for logs, traces, metrics, and sessions.
It runs on **Couchbase Server Enterprise 8.x** (self-managed) and **Capella**,
and queries with SQL++. Telemetry and app metadata (teams, users, dashboards,
alerts) both live in Couchbase; no other database is needed.

Documentation: <https://www.couchbase-traces.com/docs/>

![The Couchbase Traces search page with a log histogram and results table](https://raw.githubusercontent.com/mminichino/couchbase-traces/main/docs/static/img/screenshots/search/results.png)

## Status

Couchbase Traces includes full observability search, dashboards, traces,
metrics, sessions, alerts, and Kubernetes views on Couchbase SQL++, plus
enterprise access control and data workflows:

- **Multi-team & granular RBAC** with row-level (RLS) and field-level (FLS)
  security ([role-based access control](./docs/content/administer/rbac.md),
  [security.md](./docs/content/administer/security.md))
- **Enterprise Single Sign-On** via OpenID Connect and SAML 2.0 with JIT
  provisioning and IdP group-to-team mapping
  ([single sign-on guide](./docs/content/administer/sso/overview.md))
- **Document & Bulk Data API** (`/api/v2/data/*`) compatible with Beats, Fluent
  Bit, Vector, and Logstash ([data-api.md](./docs/content/ingest/data-api.md))
- **Browser file upload** for CSV, NDJSON, and unstructured log files
  ([file-upload.md](./docs/content/ingest/file-upload.md))
- **Data & visual reporting** exporting CSV, NDJSON, multi-tile ZIP, and
  headless-Chromium dashboard PDF/PNG
  ([reporting.md](./docs/content/use/reporting.md))

PromQL and the careers page are not part of the product. The sign-offs are
recorded in [docs/history/parity.md](docs/history/parity.md).

## Supported versions

| Component             | Supported                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Couchbase Server      | Enterprise Edition 8.0 or later (dev and CI use `enterprise-8.0.4`); Community Edition and 7.x are not supported |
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
`make build-all-in-one`. See
[deployment overview](./docs/content/deploy/overview.md).

## Coming from another observability stack

Couchbase Traces is not a drop-in replacement for an existing deployment:

- Telemetry goes to Couchbase collections through the ingest service, and app
  metadata goes to the `cbt_meta` bucket.
- Environment variables use the `CBT_` prefix (for example the API key is
  `CBT_API_KEY`).
- Data from other stacks is not migrated.

## Deploy

- [deployment overview](./docs/content/deploy/overview.md): Helm chart, images,
  Docker Compose, and configuration
- [Helm chart (`charts/couchbase-traces`)](charts/couchbase-traces/README.md)
- [Self-managed Couchbase](./docs/content/deploy/couchbase-self-managed.md)
- [Capella](./docs/content/deploy/couchbase-capella.md)

## Development

Requirements: Docker (6 GB+ memory), Node.js 22+, and Yarn 4.

```bash
yarn install
make dev              # Couchbase dev stack
make dev-sample-data  # synthetic OTLP after first login

make ci-lint
make ci-unit
make e2e              # Playwright full stack on Couchbase
```

Full setup, sample data, and tests: [development.md](docs/development.md).
Releases: [release.md](docs/release.md). Open and proposed work:
[backlog.md](docs/backlog.md). Contribution workflow:
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
