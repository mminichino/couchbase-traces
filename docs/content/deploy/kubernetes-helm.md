---
title: 'Kubernetes (Helm chart)'
description: 'Install Couchbase Traces on Kubernetes with the Helm chart.'
sidebar_position: 3
---

# Kubernetes (Helm chart)

The Helm chart under
[`charts/couchbase-traces`](https://github.com/mminichino/couchbase-traces/tree/main/charts/couchbase-traces)
is published to GitHub Pages. Chart version `X.Y.Z` is kept in lock-step with
the release version and defaults all four product container images (`app`,
`ingest`, `reporter`, and `otel-collector`) to tag `X.Y.Z`.

Add the Helm repository and create a Secret holding your Couchbase credentials
and shared ingest and reporter tokens:

```bash
helm repo add couchbase-traces https://mminichino.github.io/couchbase-traces
helm repo update

kubectl create namespace couchbase-traces
kubectl -n couchbase-traces create secret generic cbt-secrets \
  --from-literal=query-password='<QUERY_PASSWORD>' \
  --from-literal=ingest-password='<INGEST_PASSWORD>' \
  --from-literal=metadata-password='<METADATA_PASSWORD>' \
  --from-literal=monitor-password='' \
  --from-literal=admin-password='<ADMIN_PASSWORD_IF_SETUP_ENABLED>' \
  --from-literal=ingest-token="$(openssl rand -hex 24)" \
  --from-literal=reporter-token="$(openssl rand -hex 24)" \
  --from-literal=express-session-secret="$(openssl rand -hex 32)" \
  --from-literal=api-key='' \
  --from-literal=token-encryption-key="$(openssl rand -hex 32)"
```

The `token-encryption-key` entry (chart value `auth.tokenEncryptionKey`)
populates `CBT_MASTER_KEY`, the key that encrypts stored connection, webhook and
SSO secrets (see
[secrets at rest](./bring-your-own-couchbase.md#secrets-at-rest)). In production
the API refuses to start without it. For an evaluation only, set
`--set app.allowPlaintextSecrets=true` (`CBT_ALLOW_PLAINTEXT_SECRETS=true`) to
start without a key and keep those secrets unencrypted.

Install the chart against a self-managed Couchbase Server Enterprise 8.x cluster
or Capella:

```bash
helm upgrade --install couchbase-traces couchbase-traces/couchbase-traces --version 1.3.0 \
  --namespace couchbase-traces \
  --set couchbase.connectionString="couchbases://cb.example.cloud.couchbase.com" \
  --set auth.existingSecret=cbt-secrets \
  --set setup.enabled=true
```

On a fresh self-managed cluster where setup should also create the `otel` and
`cbt_meta` buckets and RBAC users, add `--set setup.createBucket=true` and
`--set setup.createUsers=true`. Full chart values and Ingress/TLS options are in
[`charts/couchbase-traces/README.md`](https://github.com/mminichino/couchbase-traces/blob/main/charts/couchbase-traces/README.md).

When you run more than one API replica (`app.replicaCount` above `1`), read
[File uploads with more than one API replica](./multiple-replicas.md#file-uploads-with-more-than-one-api-replica).
Upgrading an existing installation? See
[Upgrading from v1.2.x](./upgrading.md#upgrading-from-v12x) or
[Upgrading from v1.1.x](./upgrading.md#upgrading-from-v11x).

## Values file examples

Keep your settings in a values file and pass it with `-f values.yaml`. Every key
below exists in the chart's
[`values.yaml`](https://github.com/mminichino/couchbase-traces/blob/main/charts/couchbase-traces/values.yaml).
Do not use `helm upgrade --reuse-values`; export your values with
`helm get values` and pass them as a file instead.

```bash
helm upgrade --install couchbase-traces couchbase-traces/couchbase-traces \
  --namespace couchbase-traces -f values.yaml
```

### Self-managed cluster with TLS and an Ingress

```yaml
couchbase:
  connectionString: 'couchbases://cb-cluster.couchbase.svc'
  tls:
    # Existing Secret in the release namespace holding the PEM CA bundle.
    caSecretName: couchbase-ca
    caSecretKey: ca.crt

auth:
  existingSecret: cbt-secrets

setup:
  enabled: true
  createBucket: true
  createUsers: true

app:
  replicaCount: 2
  frontendUrl: https://traces.example.com
  resources:
    requests:
      cpu: 500m
      memory: 1Gi

ingress:
  enabled: true
  className: nginx
  hosts:
    - host: traces.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: traces-example-com-tls
      hosts:
        - traces.example.com
```

The Ingress routes only to the app service (UI, API). It does not expose the
collector. `frontendUrl` is inferred from the first Ingress host when empty. The
`resources` values here are examples; the chart sets none by default.

### Capella

```yaml
couchbase:
  connectionString: 'couchbases://cb.example.cloud.couchbase.com'

auth:
  existingSecret: cbt-secrets

setup:
  enabled: true
  createBucket: false
  createUsers: false
```

Create the buckets and database credentials in Capella first; see
[Capella](./couchbase-capella.md).

### Metadata on a separate cluster

```yaml
metadata:
  connectionString: 'couchbases://meta.example.com'
  bucket: cbt_meta
  scope: app
```

`metadata.connectionString` defaults to `couchbase.connectionString` when empty.

### Retention

```yaml
ingest:
  ttl:
    logs: 168h
    traces: 168h
    metrics: 720h
    sessions: 72h
```

Each value is a Go duration such as `720h` or a number of days such as `30d`.
Ingest applies it when a document is written, so it does not shorten the life of
data that is already stored.

### Receive telemetry from outside the cluster

```yaml
otelCollector:
  service:
    type: LoadBalancer
```

The collector Service listens on `4317` (OTLP gRPC) and `4318` (OTLP HTTP).
Without this, send data to `<name>-otel-collector.<namespace>.svc` from inside
the cluster. The collector does not terminate TLS itself, so use a load balancer
that does if clients connect over the internet.

### Reporter seccomp profile

```yaml
reporter:
  securityContext:
    seccompProfile:
      type: Localhost
      localhostProfile: couchbase-traces/reporter.json
```

Use this only if the default runtime profile blocks Chromium's sandbox. Copy
[`packages/reporter/security/seccomp.json`](https://github.com/mminichino/couchbase-traces/blob/main/packages/reporter/security/seccomp.json)
to each node's kubelet seccomp directory as `couchbase-traces/reporter.json`.

For production sizing and the full checklist, see the
[deployment overview](./overview.md#minimum-production-checklist).
