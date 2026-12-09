---
title: 'API keys'
description:
  'Ingestion API keys, personal API access keys, and organization API keys: what
  each is for, who can use it, and how to rotate or revoke it.'
sidebar_position: 2
---

# API keys

Couchbase Traces has three kinds of keys. They are all on the **API & Agents**
tab of **Team settings**.

| Key                                                 | Scope         | Used for                                                                                 | Who can manage it                              |
| --------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------- |
| [Ingestion API key](#ingestion-api-key)             | One per team  | Authenticating telemetry sent to the collector                                           | Rotate with `manageTeam`                       |
| [Personal API access key](#personal-api-access-key) | One per user  | The External API v2 and the [MCP server](../integrations/mcp.md), acting as you          | Every user can rotate their own                |
| [Organization API key](#organization-api-keys)      | Many per team | Automation that shouldn't act as a person, such as the [Data API](../ingest/data-api.md) | Create, rename, and revoke with `apiKeys: all` |

These keys are separate from the shared service tokens you set at deployment
time (`CBT_INGEST_TOKEN` and `CBT_REPORTER_TOKEN`), which the services use to
talk to each other. See [Concepts](../getting-started/concepts.md#api-keys).

## Ingestion API key

Every team has an ingestion API key, generated when the team is created. Send it
from your OpenTelemetry SDKs, agents, or shippers to the collector so that the
collector accepts the data.

The collector accepts the key in either form of the `Authorization` header:

```text
Authorization: <ingestion key>
Authorization: Bearer <ingestion key>
```

For the OTLP SDK environment variables, set the header like this:

```bash
export OTEL_EXPORTER_OTLP_HEADERS="authorization=<ingestion key>"
```

Datadog Agents send the key in the `DD-API-KEY` header instead. See
[Datadog and StatsD](../ingest/datadog-statsd.md).

Things to know:

- **The key authenticates the sender.** It doesn't choose where the data is
  stored. Which team can query the data depends on that team's
  [sources](../getting-started/concepts.md#sources).
- **The collector accepts every team's key.** The API builds the list of
  accepted keys from all teams and pushes it to the collector. Whether
  authentication is enforced is read from the first team's
  `collectorAuthenticationEnforced` setting.
- **Local and all-in-one images** also accept the key you set in the
  `INGESTION_API_KEY` environment variable. The API only honors it in the
  all-in-one image, in local app mode, and in development, not in production
  deployments of the separate images.

### Rotate the ingestion key

Rotating invalidates the current key and generates a new one. It can't be
undone.

1. Open **Team settings**, then **API & Agents**, then **Ingestion API key**.
2. Click **Rotate API key**, then confirm with **Rotate key**. Only users with
   `manageTeam` see this button.
3. Copy the new key into every SDK, agent, and shipper that sends telemetry for
   the team.

The API pushes the updated key list to the collector over OpAMP. Senders that
still use the old key are rejected once the collector has the new configuration,
so update them promptly. A collector that runs in standalone mode doesn't get
its keys from the API. It uses the bearer token (`OTLP_AUTH_TOKEN`) or OIDC
settings in its own configuration. See
[OpenTelemetry collector](../ingest/opentelemetry-collector.md).

## Personal API access key

Every user has a personal API access key, generated when the account is created.
Requests made with it run as that user, with that user's privileges in their
active team, so [role-based access control](./rbac.md), row-level security, and
field-level security all apply.

Use it as a bearer token:

```text
Authorization: Bearer <personal access key>
```

It works with the External API v2 (`/api/v2/*`) and the MCP server (`/api/mcp`).
To run a request in another team you belong to, send that team's id in the
`x-cbt-team` header. See the
[API reference](../api/couchbase-traces-external-api.info.mdx).

### Rotate the personal key

1. Open **Team settings**, then **API & Agents**, then **Personal API access
   key**.
2. Click **Rotate access key**, then confirm with **Rotate key**.

The old key stops working immediately. Anything that still uses it starts
receiving `401`, including MCP configurations in AI assistants, External API v2
clients, infrastructure-as-code providers, and CI scripts. Your browser session
isn't affected.

Rotating needs the `apiKeys` feature at `read` or higher, which every built-in
role has. See [Role-based access control](./rbac.md).

## Organization API keys

Organization API keys belong to the team, not to a person, so they keep working
when the person who created them leaves. Use them for pipelines, shippers, and
other automation.

You need the `apiKeys` feature at `all`, which the built-in `admin` and
`superuser` roles have. The section is hidden if you don't, and in local mode,
which doesn't run the API.

### Create a key

1. Open **Team settings**, then **API & Agents**, then **Organization API
   keys**.
2. Click **Create API key**.
3. Enter a **Description**.
4. Choose one or more **Roles**. You can only grant roles whose privileges you
   hold yourself. If you choose none, the key gets your own roles in the team,
   or `admin` if you have none.
5. Choose when the key **Expires**: **30 days** (the default), **1 year**, or
   **Never**.
6. Click **Create**, then copy the key.

:::warning Couchbase Traces shows the key once. It stores only a hash, so it
can't show the key again. If you lose it, revoke the key and create another. :::

Keys start with `cbt_org_`. Send one as a bearer token:

```text
Authorization: Bearer cbt_org_<secret>
```

The [Data API](../ingest/data-api.md) accepts additional forms of the same key
(`ApiKey` and `Basic`) so that log shippers can use it.

### What a key can do

- **Privileges are capped.** At request time, a key's effective privileges are
  the intersection of its assigned roles and its creator's current privileges in
  the team. Reducing the creator's access therefore reduces the key too.
- **Bound to one team.** An organization key can't switch teams. A request that
  names a different team is refused with `403`.
- **No key management with keys.** Only a signed-in user can create or revoke
  keys. Keys and service accounts can't.
- **Service account identity.** Each key runs as its own virtual service
  account. The **Created by** column shows the person who created the key.

### Manage keys

The table lists each key's **Description**, **Roles**, **Created by**,
**Created**, **Last used**, and **Expires** date. Expired keys show an
**Expired** badge.

- Click a description to rename the key.
- Click **Revoke** and confirm to disable a key. Anything that still uses it
  fails immediately. This can't be undone. The key's record is kept, marked as
  revoked, so objects it created keep their author.

Creating, updating, and revoking organization keys, and rotating a personal key,
are recorded in the audit log.

## API reference

The same operations are available over HTTP for automation:

| Operation                        | Request                         | Privilege       |
| -------------------------------- | ------------------------------- | --------------- |
| Rotate the ingestion key         | `PATCH /api/team/apiKey`        | `manageTeam`    |
| Rotate your personal key         | `PATCH /api/me/accessKey`       | `apiKeys: read` |
| List organization keys           | `GET /api/team/api-keys`        | `apiKeys: all`  |
| Create an organization key       | `POST /api/team/api-keys`       | `apiKeys: all`  |
| Rename a key or change its roles | `PATCH /api/team/api-keys/:id`  | `apiKeys: all`  |
| Revoke an organization key       | `DELETE /api/team/api-keys/:id` | `apiKeys: all`  |

These routes require a signed-in session. Organization keys can't call the
`/api/team/api-keys` routes.
