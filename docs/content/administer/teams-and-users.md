---
title: 'Teams and users'
description:
  'Create teams, add and invite users, assign roles, and manage user accounts in
  Couchbase Traces.'
sidebar_position: 1
---

# Teams and users

A **team** is an isolated workspace. Each team has its own sources, connections,
dashboards, saved searches, alerts, webhooks, and ingestion API key. A **user**
is a person (or service account) who belongs to one or more teams. What a user
can do in a team depends on the [roles](./rbac.md) they hold there. For how
teams relate to sources and connections, see
[Concepts](../getting-started/concepts.md).

All team administration lives on the **Team settings** page, which you open from
the sidebar.

![The Team settings page with the Data, Members, Security, API and Agents, Integrations, and Query settings tabs](/img/screenshots/administer/team.png)

Which tabs you see depends on your privileges:

| Tab                | What it holds                                                                | Shown when                                                           |
| ------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Data**           | Sources and connections for the active team                                  | You can read sources                                                 |
| **Members**        | Members and pending invitations of the active team                           | Always                                                               |
| **Security**       | Users, teams, roles, single sign-on, and the audit log                       | You hold `manageSecurity`                                            |
| **API & Agents**   | [API keys](./api-keys.md), the MCP server, and infrastructure-as-code export | Always (MCP and export sections need the matching feature privilege) |
| **Integrations**   | Webhooks                                                                     | You can read webhooks                                                |
| **Query Settings** | Team query settings                                                          | You hold `manageTeam`                                                |

:::note `manageTeam` and `manageSecurity` are privilege flags on a role, not
roles themselves. Of the built-in roles, `admin` holds `manageTeam`, and only
`superuser` holds both `manageTeam` and `manageSecurity`. See
[Role-based access control](./rbac.md#built-in-roles). :::

## The Admin team

The first registration creates the **Admin** team, and its creator becomes the
first administrator. The Admin team always carries the `superuser` role and
can't be deleted.

> Members of the Admin team are superusers. They can see and administer every
> team, and team privilege checks do not apply to them.

Inviting someone to the Admin team therefore makes them a superuser. Create
regular teams for everyday work and reserve the Admin team for the few people
who administer the installation.

## Create and manage teams

Open **Team settings**, then **Security**, then **Teams**. You need
`manageSecurity`.

- **Add a team.** Click **Add team**, enter a name, and optionally tick **Seed
  default connections and sources** to give the new team the default connections
  and sources that the installation defines (the `DEFAULT_CONNECTIONS` and
  `DEFAULT_SOURCES` settings; see the
  [environment variables](../deploy/environment-variables.md) reference). If
  none are defined, seeding does nothing.
- **Rename a team.** Edit the team name in the table. A user with `manageTeam`
  can also rename the active team from the page header.
- **Set default roles.** The **Default roles** column assigns roles that apply
  to every member of the team, on top of any role a member holds individually.
  The Admin team shows `superuser` and can't be changed.
- **Manage members.** Click **Members** on a team row. See
  [Add and invite members](#add-and-invite-members).
- **Switch teams.** Click **Switch** to make that team your active team.
- **Delete a team.** Click **Delete** and confirm. Deleting a team also deletes
  its resources. The Admin team can't be deleted.

## Add and invite members

You can add a user to a team in two places. Both need `manageSecurity`.

**From the Members tab (the active team).**

1. Open **Team settings**, then **Members**.
2. Click **Invite Team Member** and enter the person's email address.
3. Couchbase Traces creates an invitation and shows a **Copy URL** button next
   to the pending invitation. Share that link with the person yourself.

**From Security, Teams (any team).**

1. Click **Members** on the team's row.
2. To add someone who already has an account, choose them under **Add existing
   user** and click **Add user**.
3. To invite someone new, enter their email under **Invite by email** and click
   **Send invite**, then copy the invitation URL from the pending list.

:::info Couchbase Traces doesn't send email. An invitation is a link that you
deliver yourself. :::

How invitations work:

- The link has the form `<frontend URL>/join-team?token=<token>` and expires
  after 30 days. The invitation list shows a **Pending invite** badge until the
  person accepts.
- Inviting the same email twice reuses the pending invitation.
- If the person has no account, they choose a password on the join page and an
  account is created. If they already have an account, they confirm with their
  password (or by being signed in as that user) and are added to the team.
- Invitees receive the team's default roles. Change an individual member's roles
  from **Security**, **Teams**, **Members** (the role picker shows **Team
  default** until you assign roles).
- To revoke an invitation, click **Delete** next to it (Members tab) or revoke
  it in the team's members dialog.
- To remove a member, click **Remove**. They lose access to the team's resources
  immediately.

Members that single sign-on manages show a **Managed by** badge. Their team
memberships follow the identity provider's group mappings, as described in
[Single sign-on overview](./sso/overview.md).

## Manage users

Open **Team settings**, then **Security**, then **Users**. This list covers
every user in the installation.

| Action                     | What it does                                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Create user**            | Creates a local account with **Email**, **Name**, and an **Initial password** (at least 8 characters). Optionally set an **Initial team**, the **Team roles**, and **Global superuser**. |
| **Reset password**         | Sets a new password (at least 8 characters).                                                                                                                                             |
| **Disable** and **Enable** | Disabled users can't sign in. The status badge shows **Active** or **Disabled**.                                                                                                         |
| **Delete**                 | Removes the account.                                                                                                                                                                     |

Each row also shows the user's team memberships with their roles, a
**Superuser** badge when applicable, and an **SSO** badge for each linked
identity provider.

Safeguards apply to these actions:

- You can't disable or delete your own account.
- The last active superuser can't be disabled, deleted, or removed from the
  Admin team.
- You can only grant roles whose privileges are a subset of your own.

Account changes are recorded in the audit log. See
[Security administration and audit log](./rbac.md#security-administration-and-audit-log).

## Roles

Couchbase Traces ships four built-in roles (`superuser`, `admin`, `editor`, and
`viewer`) and supports custom roles with row-level and field-level security. The
[Role-based access control](./rbac.md) page has the full privilege matrix.

A user's effective privileges in a team combine the team's default roles and the
roles on their membership, so you can set a baseline once for the whole team and
add roles for individuals.

## Next steps

- [API keys](./api-keys.md): ingestion keys, personal access keys, and
  organization API keys.
- [Role-based access control](./rbac.md): built-in and custom roles.
- [Single sign-on overview](./sso/overview.md): sign in through an identity
  provider.
- [Hardening checklist](./hardening.md): recommended production settings.
