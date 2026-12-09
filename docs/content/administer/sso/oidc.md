---
title: "OpenID Connect (OIDC)"
description: "Configure OIDC single sign-on and group-to-team mapping."
sidebar_position: 2
---
# Single Sign-On (OIDC) Administration Guide

Couchbase Traces supports enterprise Single Sign-On via **OpenID Connect (OIDC)** using Authorization Code flow with mandatory **PKCE (`S256`)**, state and nonce validation, JWKS signature verification, Just-In-Time (JIT) user provisioning, and automatic IdP group-to-team membership reconciliation. For SAML 2.0 Service Provider configuration, see [`docs/sso-saml.md`](./saml.md).

## Supported Identity Providers

Any standards-compliant OpenID Connect 1.0 provider is supported, including:

- **Okta** (`https://<org>.okta.com` or custom authorization server `https://<org>.okta.com/oauth2/default`)
- **Microsoft Entra ID (Azure AD)** (`https://login.microsoftonline.com/<tenant-id>/v2.0`)
- **Google Workspace** (`https://accounts.google.com`)
- **Keycloak** (`https://<host>/realms/<realm>`)
- **Auth0** (`https://<tenant>.us.auth0.com`)

## Configuring an OIDC Provider

1. Sign in as a user with `manageSecurity` (or global Superuser) and navigate to **Team Settings → Security administration → Single sign-on**.
2. Click **Add OIDC provider**.
3. Enter the **Provider name**, **Issuer URL**, **Client ID**, and authentication credentials:
   - `client_secret_basic` (HTTP Basic client secret — recommended default)
   - `client_secret_post` (Form body client secret)
   - `private_key_jwt` (RFC 7523 asymmetric PKCS#8 PEM private key assertion — zero shared secret)
4. Click **Test discovery** to verify OIDC `.well-known/openid-configuration` reachability and JWKS signing keys before saving.
5. Copy the **Callback URI** (`https://<your-cbt-host>/api/auth/oidc/<providerId>/callback`) from the provider table and register it as an Allowed Redirect URI in your Identity Provider.

## Provider-Specific Notes

| Identity Provider | Scopes | Groups Claim | Notes |
|---|---|---|---|
| **Okta** | `openid, email, profile, groups` | `groups` | Add a `groups` claim filter to your ID token or UserInfo in Okta Authorization Server settings. |
| **Microsoft Entra ID** | `openid, email, profile` | `groups` | Enable Group Claims in **Token configuration** (emit group display names or object IDs; note Entra's 200-group overage limit in ID tokens). |
| **Google Workspace** | `openid, email, profile` | *(optional)* | Restrict `Allowed email domains` to your Google Workspace domain(s) and set a **Fallback default team**. |
| **Keycloak** | `openid, email, profile` | `groups` | Add a **Group Membership** protocol mapper (`full.path = off`, claim name `groups`). |

## Group-to-Team Reconciliation

On every OIDC login, Couchbase Traces evaluates the user's IdP groups against the provider's **Group mappings**:

- **Exact match**: literal group name equality (e.g. `sre-admins`).
- **Glob (`*`)**: wildcard pattern (e.g. `eng-*`).
- **Regex**: regular expression (e.g. `^sre-(prod|staging)$`, max 256 characters).

### Membership Origin Isolation

Every team membership stores an `origin`:
- `local` — created manually by an administrator or team invitation.
- `sso:<providerId>` — managed automatically by SSO provider `<providerId>`.

Reconciliation for provider `X` **only** adds, updates, or removes memberships whose `origin` is `sso:<X>`. Local memberships and memberships from other SSO providers are never altered or removed by reconciliation. Deleting an SSO provider cleanly removes its `sso:<providerId>` memberships while leaving all `local` accounts and memberships intact.

## Environment Variables & Lockout Protection

| Variable | Default | Description |
|---|---|---|
| `CBT_MASTER_KEY` (alias `TOKEN_ENCRYPTION_KEY`) | *(unset)* | 32-byte hex or base64 key used to encrypt OIDC client secrets and `private_key_jwt` keys at rest with AES-256-GCM. Required in production unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`. |
| `CBT_LOCAL_LOGIN` | `all` | Controls password login: `all` allows all accounts with a password; `superusers` restricts password login to global superusers only. |
| `CBT_SSO_ALLOW_INTERNAL_IDP` | `false` | By default, SSRF protection blocks non-HTTPS, loopback, RFC 1918 private, and link-local metadata IdP URLs. Set `true` only in isolated internal/test networks. |

### Emergency Superuser Lockout Recovery

Even when `CBT_LOCAL_LOGIN=superusers` is active and an Identity Provider is unreachable or misconfigured, **global superuser accounts can always sign in with their local password** by clicking **Emergency superuser password login** on `/login`.
