---
title: 'Deployment overview'
description:
  'Deployment options, sizing and a minimum production checklist for Couchbase
  Traces.'
sidebar_position: 1
---

# Deployment overview

Couchbase Traces stores telemetry and app metadata in **Couchbase Server
Enterprise 8.x** (self-managed) or **Capella**. For the pieces and how they talk
to each other, see [architecture](../architecture.md). To try it on one machine
first, follow the [quick start](../getting-started/quick-start.md).

## Deployment options

- [Kubernetes (Helm chart)](./kubernetes-helm.md)
- [Docker Compose](./docker-compose.md#all-in-one-docker-compose-stack): the
  product stack with Couchbase, ingest, the collector, the app and the reporter
- [Single-container all-in-one (local build)](./docker-compose.md#single-container-all-in-one-local-build)
- [Bring your own Couchbase](./bring-your-own-couchbase.md): run the app image
  against an existing cluster

Prepare the cluster first: [self-managed Couchbase](./couchbase-self-managed.md)
or [Capella](./couchbase-capella.md). Settings are listed in
[environment variables](./environment-variables.md), and image names in
[container images](./images.md).

## Sizing

The repository does not publish throughput benchmarks, so the table lists the
defaults the product ships with. Measure your own load and adjust. The Helm
chart sets no CPU or memory requests or limits (`resources: {}` for every
component).

| Component               | Shipped default                                                                                                                | Notes                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Couchbase data quota    | 2048 MB (`CBT_COUCHBASE_RAM_MB`, chart `setup.bucketRamMb`)                                                                    | The `cbt_meta` bucket (`CBT_METADATA_RAM_MB`, 256 MB) is carved out of it                                   |
| Couchbase index quota   | 512 MB (`CBT_COUCHBASE_INDEX_RAM_MB`)                                                                                          | Index replicas default to 0 (`CBT_COUCHBASE_INDEX_REPLICAS`, `--index-replicas`)                            |
| Couchbase search quota  | 512 MB (`CBT_COUCHBASE_SEARCH_RAM_MB`)                                                                                         |                                                                                                             |
| Docker host (Compose)   | 6 GB of memory for the whole stack                                                                                             | The single all-in-one container refuses to start with less than 4 GB                                        |
| `app` (UI, API, alerts) | 1 replica                                                                                                                      | More than one replica: [multiple replicas](./multiple-replicas.md)                                          |
| `ingest`                | 1 replica; 64 concurrent requests (`CBT_INGEST_MAX_INFLIGHT_REQUESTS`), 256 concurrent KV writes (`CBT_INGEST_KV_CONCURRENCY`) | Stateless and bound by CPU and network. Excess requests get `503` with `Retry-After`                        |
| `otel-collector`        | 1 replica                                                                                                                      |                                                                                                             |
| `reporter`              | 1 replica; 2 concurrent renders, 256 Mi shared memory, a browser restart every 50 renders, 120 s render timeout                | `reporter.concurrency`, `reporter.shmSizeLimit`, `reporter.recycleAfterRenders`, `reporter.renderTimeoutMs` |
| Retention               | 720 hours for logs, traces, metrics and sessions                                                                               | `CBT_LOGS_TTL`, `CBT_TRACES_TTL`, `CBT_METRICS_TTL`, `CBT_SESSIONS_TTL`; chart `ingest.ttl.*`               |

Storage on the Couchbase side grows with retention and ingest volume. Size the
data quota and disks for the retention you choose, and add Data, Index and
Search nodes as your cluster sizing guidance requires.

## Minimum production checklist

Work through this list before you send real traffic.

1. **Pin versions.** Pin the chart version and image tags (Compose follows the
   `IMAGE_VERSION` major tag, so patch and minor releases arrive on the next
   pull). Read [upgrading](./upgrading.md) before moving between versions.
2. **Set `CBT_MASTER_KEY`** (`openssl rand -hex 32`) and back it up. A
   production start without it fails unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`,
   and a lost key makes every stored connection, webhook and SSO secret
   unreadable. See
   [secrets at rest](./bring-your-own-couchbase.md#secrets-at-rest).
3. **Set `EXPRESS_SESSION_SECRET`** to one stable random value so sessions
   survive restarts and work across replicas.
4. **Use strong, unique tokens.** `CBT_INGEST_TOKEN` and `CBT_REPORTER_TOKEN`
   must be at least 32 characters. Do not reuse values from an example or a
   repository.
5. **Use least-privilege Couchbase users.** Give the app, ingest and query users
   only the roles in [self-managed Couchbase](./couchbase-self-managed.md#users)
   and keep the admin credential for setup. Create the buckets, collections and
   indexes with the setup step (`couchbase-init` in Compose,
   `setup.enabled=true` in Helm) rather than with `CBT_METADATA_AUTO_PROVISION`.
6. **Use TLS to Couchbase.** Use `couchbases://` and give the SDK the CA if it
   is private (`CBT_COUCHBASE_CA_CERT_PATH`, chart
   `couchbase.tls.caSecretName`).
7. **Put TLS in front of the UI.** Terminate TLS at your ingress or load
   balancer and set `FRONTEND_URL` (chart `app.frontendUrl`) to the public URL.
8. **Close ports you do not need.** Publish only the UI and the collector
   receivers. Docker's published ports bypass host firewalls such as `ufw`. In
   Compose the Couchbase ports are bound to `127.0.0.1`; keep them that way.
9. **Choose retention.** Review the TTL variables so you keep the data you need
   and no more.
10. **Back up Couchbase.** Back up the `cbt_meta` bucket before every upgrade
    and on a schedule, and keep the Couchbase data on persistent storage.
11. **Set resource requests and limits** on every Kubernetes component, and run
    index replicas if your Index nodes need to tolerate a failure.
12. **Restrict alert webhooks** with `WEBHOOK_HOSTNAME_ALLOWLIST` if you want
    alerts to reach only approved hostnames.
13. **Confirm health.** `/api/ready` on the app returns 200 and the first user
    signs up. The first team created is the Admin team, whose members are
    superusers, so sign up before exposing the UI publicly.

Something not working? See [troubleshooting](../troubleshooting.md).
