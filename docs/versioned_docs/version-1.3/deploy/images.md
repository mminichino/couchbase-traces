---
title: 'Container images'
description: 'Published image names, tags, and labels.'
sidebar_position: 2
---

# Container image names

Releases publish four images to `ghcr.io/mminichino`. Each release is tagged
`X.Y.Z`, `X.Y`, and `X`, and the newest release also gets `latest`. A prerelease
such as `1.1.0-rc.1` gets only its exact tag. `docker-compose.yml` pulls
`${IMAGE_VERSION}` (the major tag, `IMAGE_VERSION=1` in `.env.example`), so it
follows patch and minor releases.

| Image                         | Name                                                 | Published |
| ----------------------------- | ---------------------------------------------------- | --------- |
| Couchbase Traces (UI and API) | `ghcr.io/mminichino/couchbase-traces`                | Yes       |
| Ingest                        | `ghcr.io/mminichino/couchbase-traces-ingest`         | Yes       |
| PDF and PNG reporter          | `ghcr.io/mminichino/couchbase-traces-reporter`       | Yes       |
| OpenTelemetry collector       | `ghcr.io/mminichino/couchbase-traces-otel-collector` | Yes       |
| All-in-one (with auth)        | `ghcr.io/mminichino/couchbase-traces-all-in-one`     | No        |

The all-in-one image bundles Couchbase Server Enterprise, which is not
redistributed, so it is built locally only. Every image carries
`org.opencontainers.image.version` and `org.opencontainers.image.revision`
labels, and the API reports its version on `/api/health`.

To build an image locally instead of pulling it, run `make build-app`,
`make build-ingest`, `make build-otel-collector`, or `make build-all-in-one`.
Each tags the same names as above with the full version and the major tag.
