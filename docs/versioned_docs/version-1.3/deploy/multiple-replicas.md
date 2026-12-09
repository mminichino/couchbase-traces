---
title: 'Running multiple API replicas'
description:
  'File uploads and privilege changes when more than one API replica runs.'
sidebar_position: 8
---

# Running multiple API replicas

## Access control notes

**Members of the Admin team are superusers.** A user is a superuser when they
belong to a team flagged as the Admin team (the first team registered on a new
installation), hold the built-in `superuser` role, or are flagged as a superuser
account. Superusers resolve to full privileges on every team and every source:
team privilege checks do not apply to them, and they can see and administer all
teams. Treat membership of the Admin team as the highest privilege in the
product, and invite people to it deliberately. See
[role-based access control](../administer/rbac.md).

## File uploads with more than one API replica

By default the API stages upload chunks in the `upload_chunks` collection of the
`cbt_meta` bucket, so any replica can receive any chunk and run the import. No
shared volume or sticky routing is needed. Chunks (up to
`CBT_UPLOAD_CHUNK_MAX_BYTES`, default 8 MiB) expire with the collection's 7-day
`maxTTL`, and sessions that are never committed are swept after
`CBT_UPLOAD_ABANDONED_TTL_MS`. Existing deployments get the collection when
`couchbase-init` (or `CBT_METADATA_AUTO_PROVISION`) runs; schema version 8
requires it.

Set `CBT_UPLOAD_STAGING=local` to stage on the local disk of one replica in
`CBT_UPLOAD_TEMP_DIR` instead. Then every chunk request of an upload and its
import must reach the same replica: mount shared storage, use sticky sessions,
or run one replica. See [file-upload.md](../ingest/file-upload.md).

## Privilege changes with more than one API replica

Every replica caches resolved privileges for `CBT_RBAC_CACHE_TTL_MS`. A role,
membership, or user change bumps a counter (`rbac_epoch`) in the `system`
collection, and each replica reads that counter at most every
`CBT_RBAC_EPOCH_POLL_MS` (default 1000, range 100 to 60000). A revoked privilege
therefore applies on every replica within the poll interval plus one read. If
the counter cannot be read or bumped, the replica falls back to the cache TTL.
