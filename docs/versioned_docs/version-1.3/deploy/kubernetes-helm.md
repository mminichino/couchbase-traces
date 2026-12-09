---
title: "Kubernetes (Helm chart)"
description: "Install Couchbase Traces on Kubernetes with the Helm chart."
sidebar_position: 3
---
# Kubernetes (Helm chart)

The Helm chart under [`charts/couchbase-traces`](https://github.com/mminichino/couchbase-traces/tree/main/charts/couchbase-traces) is
published to GitHub Pages. Chart version `X.Y.Z` is kept in lock-step with the
release version and defaults all four product container images (`app`, `ingest`,
`reporter`, and `otel-collector`) to tag `X.Y.Z`.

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
SSO secrets (see [Secrets at rest](./bring-your-own-couchbase.md#secrets-at-rest)). In production the API
refuses to start without it. For an evaluation only, set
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
