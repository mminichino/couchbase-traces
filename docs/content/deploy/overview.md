---
title: "Deployment overview"
description: "The ways to deploy Couchbase Traces."
sidebar_position: 1
---
# Couchbase Traces Deployment Guide

Couchbase Traces helps engineers quickly figure out why production is broken by
making it easy to search and visualize logs and traces. Telemetry is stored in
**Couchbase Server 8.x** (or Capella). You can learn more in the
[README](https://github.com/mminichino/couchbase-traces/blob/main/README.md).

Couchbase Traces can be deployed in a few different ways:

- [Kubernetes (Helm chart)](./kubernetes-helm.md)
- [Bring Your Own Couchbase](./bring-your-own-couchbase.md)
- [All-in-one Docker Compose Stack](./docker-compose.md#all-in-one-docker-compose-stack)
- [Single-container all-in-one (local build)](./docker-compose.md#single-container-all-in-one-local-build)
