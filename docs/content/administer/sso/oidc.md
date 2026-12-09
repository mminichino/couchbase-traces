---
title: 'OpenID Connect (OIDC)'
description: 'Configure OIDC single sign-on, claims, and group-to-team mapping.'
sidebar_position: 2
---

# OpenID Connect (OIDC)

Couchbase Traces supports single sign-on with **OpenID Connect** using the
authorization code flow with mandatory **PKCE (`S256`)**, `state` and `nonce`
validation, JWKS signature verification, just-in-time (JIT) user provisioning,
and automatic group-to-team membership reconciliation. For SAML 2.0, see
[SAML 2.0](./saml.md). For the callback URL and identity provider recipes, see
the [single sign-on overview](./overview.md).

## Supported identity providers

Any standards-compliant OpenID Connect 1.0 provider works, including:

- **Okta** (`https://<org>.okta.com` or a custom authorization server such as
  `https://<org>.okta.com/oauth2/default`)
- **Microsoft Entra ID** (`https://login.microsoftonline.com/<tenant-id>/v2.0`)
- **Google Workspace** (`https://accounts.google.com`)
- **Keycloak** (`https://<host>/realms/<realm>`)
- **Auth0** (`https://<tenant>.us.auth0.com`)

## Configure an OIDC provider

1. Sign in as a user with `manageSecurity` (or a superuser) and open **Team
   settings**, then **Security**, then **Single sign-on**.
2. Click **Add OIDC provider**.
3. On the **Connection** tab, enter the **Provider name**, **Issuer URL**, and
   **Client ID**. Optionally set a **Login button label**.
4. Choose **Token endpoint authentication**:
   - **Client secret basic (HTTP Basic)**: the default.
   - **Client secret post (form body)**.
   - **Private key JWT (RFC 7523)**: an asymmetric PKCS#8 PEM private key, so no
     shared secret. You can set a **Private key ID (kid)**.
5. Enter the **Client secret** (or private key). Optionally change **Scopes**
   (comma-separated; the default is `openid, profile, email`), the **Allowed ID
   token signing algorithms**, or the **Discovery URL override**.
6. Click **Test discovery** to check that the provider's
   `.well-known/openid-configuration` and signing keys are reachable.
7. On the **Claims and provisioning** and **Group mappings** tabs, set the
   claims and mappings described below.
8. Click **Create provider**.
9. Copy the callback URL from the **Callback / SP metadata** column of the
   provider table and register it as an allowed redirect URI in your IdP.

Other options on the **Connection** tab:

| Option                             | Default | Effect                                              |
| ---------------------------------- | ------- | --------------------------------------------------- |
| **Enabled**                        | on      | Shows the provider on the login screen.             |
| **Fetch UserInfo endpoint claims** | on      | Reads additional claims from the UserInfo endpoint. |
| **RP-initiated logout at IdP**     | off     | Also ends the IdP session when a user signs out.    |
| **Display order**                  | 0       | Sorts providers on the login screen.                |

## Claims and provisioning

On the **Claims and provisioning** tab:

| Field                                                                      | Default  | Purpose                                                                      |
| -------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------- |
| **Subject claim path**                                                     | `sub`    | Stable user identifier.                                                      |
| **Email claim path**                                                       | `email`  | User email address.                                                          |
| **Display name claim path**                                                | `name`   | User display name.                                                           |
| **Groups claim path**                                                      | `groups` | Groups used by mapping rules.                                                |
| **Allowed email domains**                                                  | none     | Comma-separated. Restricts sign-in to these domains.                         |
| **Fallback default team** and **Fallback default roles**                   | none     | Applied when no group rule matches. With no fallback, such users are denied. |
| **Just-in-time (JIT) account provisioning on first SSO login**             | on       | Creates the user on first login.                                             |
| **Link existing local account when IdP reports a verified matching email** | off      | Links to an existing local account by email.                                 |
| **Trust unverified email claims**                                          | off      | Only for enterprise IdPs that omit `email_verified`.                         |

## Provider-specific notes

| Identity provider      | Scopes                           | Groups claim | Notes                                                                                                              |
| ---------------------- | -------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Okta**               | `openid, email, profile, groups` | `groups`     | Add a `groups` claim filter to the ID token or UserInfo in the authorization server settings.                      |
| **Microsoft Entra ID** | `openid, email, profile`         | `groups`     | Enable group claims in **Token configuration**. Entra limits ID tokens to 200 groups before it reports an overage. |
| **Google Workspace**   | `openid, email, profile`         | optional     | Restrict **Allowed email domains** to your Workspace domain and set a **Fallback default team**.                   |
| **Keycloak**           | `openid, email, profile`         | `groups`     | Add a **Group Membership** mapper (`full.path` off, claim name `groups`).                                          |

## Group-to-team reconciliation

On every OIDC login, Couchbase Traces evaluates the user's IdP groups against
the provider's group mappings. Each rule has a group pattern (up to 256
characters), a match type, a target team, and target roles:

- **Exact match**: the group name equals the pattern (for example `sre-admins`).
- **Glob**: a wildcard pattern (for example `eng-*`).
- **Regex**: a regular expression (for example `^sre-(prod|staging)$`).

### Membership origin isolation

Every team membership stores an `origin`:

- `local`: created by an administrator or a team invitation.
- `sso:<providerId>`: managed automatically by that SSO provider.

Reconciliation for a provider only adds, updates, or removes memberships whose
origin is `sso:<providerId>`. Local memberships and memberships from other
providers are never changed. Deleting a provider removes its `sso:<providerId>`
memberships and leaves local accounts and memberships intact.

## Environment variables and lockout protection

The variables that affect SSO, including `CBT_LOCAL_LOGIN`,
`CBT_SSO_PUBLIC_BASE_URL`, `CBT_SSO_ALLOW_INTERNAL_IDP`, and `CBT_MASTER_KEY`,
are listed in the [overview](./overview.md#break-glass-superuser-recovery),
together with the emergency superuser sign-in procedure.
