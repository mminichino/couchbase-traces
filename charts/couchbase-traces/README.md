# Couchbase Traces Helm chart

Deploys the Couchbase Traces observability stack on Kubernetes against
**Couchbase Server Enterprise Edition 8.0+** (self-managed or Couchbase
Autonomous Operator) or **Capella** (8.x):

- **App** (`ghcr.io/mminichino/couchbase-traces`) — Next.js UI, Express API,
  OpAMP server, and alert scheduler
- **Ingest** (`ghcr.io/mminichino/couchbase-traces-ingest`) — OTLP receiver
  writing telemetry documents to Couchbase
- **Reporter** (`ghcr.io/mminichino/couchbase-traces-reporter`) — isolated
  headless Chromium worker rendering dashboard PDF and PNG exports
- **OpenTelemetry collector**
  (`ghcr.io/mminichino/couchbase-traces-otel-collector`) — OTLP gRPC/HTTP
  gateway managed via OpAMP (or standalone)
- **Setup Job** (optional, `setup.enabled=true`) — idempotent schema, GSI/Search
  index, and optional bucket/user provisioning

Every chart version `X.Y.Z` defaults all product image tags to `X.Y.Z`.

## Install from the Helm repository

```bash
helm repo add couchbase-traces https://mminichino.github.io/couchbase-traces
helm repo update
```

### Using an existing Kubernetes Secret (recommended)

Create a Secret in the target namespace with your Couchbase credentials and a
32+ character shared ingest token:

```bash
kubectl create namespace couchbase-traces

kubectl -n couchbase-traces create secret generic cbt-secrets \
  --from-literal=query-password='<QUERY_PASSWORD>' \
  --from-literal=ingest-password='<INGEST_PASSWORD>' \
  --from-literal=metadata-password='<METADATA_PASSWORD>' \
  --from-literal=monitor-password='<MONITOR_PASSWORD_OR_EMPTY>' \
  --from-literal=admin-password='<ADMIN_PASSWORD_IF_SETUP_ENABLED>' \
  --from-literal=ingest-token="$(openssl rand -hex 24)" \
  --from-literal=reporter-token="$(openssl rand -hex 24)" \
  --from-literal=express-session-secret="$(openssl rand -hex 32)" \
  --from-literal=api-key='' \
  --from-literal=token-encryption-key="$(openssl rand -hex 32)"
```

#### Self-managed Couchbase Server Enterprise 8.x

```bash
helm upgrade --install couchbase-traces couchbase-traces/couchbase-traces \
  --namespace couchbase-traces \
  --set couchbase.connectionString="couchbase://cb-cluster.couchbase.svc" \
  --set auth.existingSecret=cbt-secrets \
  --set setup.enabled=true \
  --set setup.createBucket=true \
  --set setup.createUsers=true
```

#### Couchbase Capella (8.x)

Pre-create the `otel` and `cbt_meta` Magma buckets and database credentials in
Capella (see [`docs/capella.md`](../../docs/content/deploy/couchbase-capella.md)), then run setup with
`createBucket=false` and `createUsers=false` to create collections and indexes:

```bash
helm upgrade --install couchbase-traces couchbase-traces/couchbase-traces \
  --namespace couchbase-traces \
  --set couchbase.connectionString="couchbases://cb.example.cloud.couchbase.com" \
  --set auth.existingSecret=cbt-secrets \
  --set setup.enabled=true
```

## Secrets at rest

The `token-encryption-key` entry of the Secret (chart value
`auth.tokenEncryptionKey`) populates `CBT_MASTER_KEY`, the 32-byte hex or base64
key that encrypts stored connection, webhook and SSO secrets. Generate it once
with `openssl rand -hex 32`, keep it stable, and set it **before** upgrading
from v1.1.x (the first v1.2.1 start re-encrypts existing secrets). Production
pods refuse to start without it. For evaluation only,
`--set app.allowPlaintextSecrets=true` (`CBT_ALLOW_PLAINTEXT_SECRETS`) starts
without a key and leaves those secrets unencrypted. See
[upgrade notes](../../docs/content/deploy/upgrading.md#upgrading-from-v11x) for the upgrade steps.

## File uploads with more than one API replica

The API stages uploaded file chunks on the local disk of the pod that received
them (`CBT_UPLOAD_TEMP_DIR`, default `<os.tmpdir()>/cbt-uploads`), and the
import reads them back from there. The chart does not mount shared storage for
it. With `app.replicaCount` above `1`, either mount a ReadWriteMany volume at
that path on every replica, enable sticky sessions on the Ingress or load
balancer (via `ingress.annotations`), or keep `app.replicaCount=1`. Otherwise
uploads fail when chunks land on different pods.

## Key values

| Key                          | Default                   | Description                                                                                                 |
| ---------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `couchbase.connectionString` | `"couchbase://couchbase"` | Telemetry cluster connection string (`couchbase://` or `couchbases://`)                                     |
| `couchbase.bucket`           | `"otel"`                  | Telemetry bucket                                                                                            |
| `couchbase.scope`            | `"default"`               | Telemetry scope                                                                                             |
| `couchbase.tls.caSecretName` | `""`                      | Secret holding private CA bundle (`caSecretKey`, default `ca.crt`)                                          |
| `metadata.connectionString`  | `""`                      | Metadata cluster connection string (defaults to `couchbase.connectionString`)                               |
| `metadata.bucket`            | `"cbt_meta"`              | App metadata bucket                                                                                         |
| `metadata.scope`             | `"app"`                   | App metadata scope                                                                                          |
| `auth.existingSecret`        | `""`                      | Existing Secret name for passwords, tokens, and session keys                                                |
| `auth.queryUser`             | `"cbt_query"`             | SQL++ / Search query user                                                                                   |
| `auth.ingestUser`            | `"cbt_ingest"`            | Telemetry KV writer user                                                                                    |
| `auth.metadataUser`          | `"cbt_meta"`              | App metadata user                                                                                           |
| `auth.monitorUser`           | `""`                      | Optional `ro_admin` monitoring user                                                                         |
| `auth.adminUser`             | `"Administrator"`         | Setup user when `setup.enabled=true`                                                                        |
| `app.replicaCount`           | `1`                       | Replicas for UI + API + OpAMP deployment                                                                    |
| `app.image.tag`              | `""`                      | Image tag override (defaults to `.Chart.AppVersion`)                                                        |
| `app.frontendUrl`            | `""`                      | Public UI URL (inferred from `ingress` when empty)                                                          |
| `ingest.enabled`             | `true`                    | Deploy the OTLP ingest service                                                                              |
| `ingest.image.tag`           | `""`                      | Image tag override (defaults to `.Chart.AppVersion`)                                                        |
| `ingest.ttl.*`               | `"720h"`                  | Per-signal TTL (`logs`, `traces`, `metrics`, `sessions`)                                                    |
| `reporter.enabled`           | `true`                    | Deploy the isolated PDF/PNG Chromium reporting worker (needs `auth.reporterToken` or `auth.existingSecret`) |
| `reporter.image.tag`         | `""`                      | Image tag override (defaults to `.Chart.AppVersion`)                                                        |
| `reporter.concurrency`       | `2`                       | Concurrent Chromium render contexts per reporter pod                                                        |
| `otelCollector.enabled`      | `true`                    | Deploy the OpenTelemetry collector                                                                          |
| `otelCollector.mode`         | `"opamp"`                 | `"opamp"` or `"standalone"`                                                                                 |
| `otelCollector.image.tag`    | `""`                      | Image tag override (defaults to `.Chart.AppVersion`)                                                        |
| `setup.enabled`              | `false`                   | Run one-shot Couchbase setup `Job`                                                                          |
| `setup.hook.enabled`         | `true`                    | Run setup as a `pre-install,pre-upgrade` Helm hook                                                          |
| `setup.createBucket`         | `false`                   | Pass `--create-bucket` (self-managed clusters)                                                              |
| `setup.createUsers`          | `false`                   | Pass `--create-users` (self-managed clusters)                                                               |
| `ingress.enabled`            | `false`                   | Create an Ingress resource for the UI/API service                                                           |
