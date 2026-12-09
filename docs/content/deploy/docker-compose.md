---
title: 'Docker Compose'
description:
  'Run the stack with Docker Compose or the single-container all-in-one image.'
sidebar_position: 4
---

# Docker Compose

## All-in-one Docker Compose stack

The easiest way to get started from scratch is the product Docker Compose stack
(Couchbase, ingest, OpenTelemetry collector, API, and UI). The repository does
not track a `.env`. Create one with generated secrets, then start the stack:

```bash
scripts/dev-env-init.sh
```

The script copies `.env.example` to `.env` and replaces every `CHANGE_ME_*`
value with `openssl rand -hex 24` (`openssl rand -hex 32` for `CBT_MASTER_KEY`).
It never overwrites an existing `.env`. Without the script, copy `.env.example`
and generate each secret yourself. Back up the generated `CBT_MASTER_KEY`: it
encrypts stored connection, webhook, and SSO secrets, and they cannot be read
without it.

To get started, clone this repository and run the following command:

```bash
docker compose up -d
```

This starts the Couchbase Traces stack and publishes ports for the UI, the API
and the OpenTelemetry collector. The
[quick start](../getting-started/quick-start.md) walks through the first sign-in
and sending data.

When deploying into production, you'll want to disable any extra ports outside
of the otel collector and api container. Beware that exposing any port in Docker
Compose will make it publicly accessible even when using iptable-based firewalls
such as ufw. See the
[Docker docs](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw)
for more information.

Generate a session secret once with `openssl rand -hex 32`, then set
`EXPRESS_SESSION_SECRET=<generated value>` in `.env.local`, which Git ignores.
Compose forwards this value to the app container when you load `.env.local`
after `.env`:

```bash
docker compose --env-file .env --env-file .env.local up -d
```

Reuse the same secret across restarts and all replicas. Without it the API
generates one per process, which signs users out on every restart and prevents
replicas from sharing sessions.

`CBT_MASTER_KEY` is generated into `.env` by `scripts/dev-env-init.sh`. For a
deployment that does not use that file, generate your own key with
`openssl rand -hex 32` and set `CBT_MASTER_KEY=<generated value>`. Never reuse a
key that appeared in a repository. Compose also forwards
`CBT_ALLOW_PLAINTEXT_SECRETS` (default `false`).

## Single-container all-in-one (local build)

For demos or air-gapped trials, build the all-in-one image locally. It bundles
Couchbase Server Enterprise, which is not redistributed:

```bash
make build-all-in-one
docker run --memory=4g -p 8080:8080 -p 4318:4318 \
  ghcr.io/mminichino/couchbase-traces-all-in-one:1
```

Register a user at first visit; the entrypoint generates Couchbase and ingest
secrets under `/data/cbt/secrets.env`. It does not generate `CBT_MASTER_KEY`:
add `-e CBT_MASTER_KEY=$(openssl rand -hex 32)` to the `docker run` command and
reuse the same value on later runs (see
[secrets at rest](./bring-your-own-couchbase.md#secrets-at-rest)).
