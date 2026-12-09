---
title: 'Single sign-on overview'
description:
  'Choose between OIDC and SAML 2.0, find the callback and ACS URLs, and follow
  identity provider recipes.'
sidebar_position: 1
---

# Single sign-on overview

Couchbase Traces supports enterprise single sign-on (SSO) with **OpenID Connect
(OIDC 1.0)** and **SAML 2.0**, with just-in-time (JIT) user provisioning,
multiple providers on the login screen, and automatic group-to-team membership
reconciliation from your identity provider (IdP).

- [OpenID Connect](./oidc.md): PKCE `S256`, `client_secret_basic`,
  `client_secret_post`, `private_key_jwt`, and JWKS signature verification.
- [SAML 2.0](./saml.md): SP metadata XML, IdP metadata import, signed
  `AuthnRequest`, encrypted assertions, certificate rollover, and single logout.
- [Role-based access control](../rbac.md) and
  [Security architecture](../security.md) describe how SSO users are authorized.

Configure providers under **Team settings**, then **Security**, then **Single
sign-on**. You need the `manageSecurity` privilege or the `superuser` role.

## Choose OIDC or SAML 2.0

| Capability                   | OpenID Connect                                                                             | SAML 2.0                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Recommended when             | Your IdP supports modern OAuth 2.0 and OIDC apps (Okta, Entra ID, Google, Keycloak, Auth0) | Your organization requires SAML 2.0 federation, encrypted assertions, or SAML single logout (SLO) |
| Client or SP authentication  | Shared secret or asymmetric `private_key_jwt`                                              | X.509 SP certificate pair with zero-downtime primary and secondary rollover                       |
| Replay and CSRF protection   | `state`, PKCE (`S256`), and `nonce`                                                        | `RelayState`, `InResponseTo`, and an atomic Couchbase KV assertion lock                           |
| Group-to-team reconciliation | Identical (`exact`, `glob`, `regex`)                                                       | Identical (`exact`, `glob`, `regex`)                                                              |

## Callback and ACS URLs

Register these URLs in your IdP. `<providerId>` is the provider's id. The
**Single sign-on** table shows the exact callback or ACS URL for each provider
in the **Callback / SP metadata** column, with a **Copy** button.

| Protocol | Method and path                                 | Purpose                                                             |
| -------- | ----------------------------------------------- | ------------------------------------------------------------------- |
| OIDC     | `GET /api/auth/oidc/<providerId>/login`         | Starts the login. Used by the login button.                         |
| OIDC     | `GET /api/auth/oidc/<providerId>/callback`      | Redirect URI (callback). Register this as the allowed redirect URI. |
| SAML     | `POST /api/auth/saml/<providerId>/acs`          | Assertion consumer service (ACS) URL.                               |
| SAML     | `GET /api/auth/saml/<providerId>/metadata`      | SP metadata XML. In the table, **Download SP metadata XML**.        |
| SAML     | `GET` or `POST /api/auth/saml/<providerId>/slo` | Single logout endpoint for IdP-initiated `LogoutRequest` messages.  |
| SAML     | `GET /api/logout`                               | SP-initiated logout.                                                |

The host in these URLs comes from `CBT_SSO_PUBLIC_BASE_URL` if set, otherwise
from `FRONTEND_URL`. Set one of them to the public HTTPS address users reach,
especially behind a proxy, so the IdP and Couchbase Traces agree on the URL.

## Identity provider recipes

These recipes describe the settings on the IdP side and which Couchbase Traces
fields to fill in. Menu names in IdP consoles change over time, so treat them as
a guide and check your IdP's documentation.

### Okta

- **OIDC**:
  1. In the Okta Admin Console, create an **OIDC - OpenID Connect** app of type
     **Web Application**.
  2. Enable **Authorization Code**, set the sign-in redirect URI to
     `https://<cbt-host>/api/auth/oidc/<providerId>/callback`, and expose a
     `groups` claim (`Matches regex .*`) on the ID token.
  3. In Couchbase Traces, choose **Add OIDC provider**. Enter your Okta issuer
     URL (`https://<org>.okta.com`), client ID, and client secret. Set the
     scopes to `openid, email, profile, groups` and the **Groups claim path** to
     `groups`.
- **SAML 2.0**:
  1. Create a **SAML 2.0** app in Okta using the Couchbase Traces ACS URL
     (`https://<cbt-host>/api/auth/saml/<providerId>/acs`) and the **SP entity
     ID**.
  2. Add attribute statements (`email` as `user.email`, `displayName` as
     `user.displayName`) and a group attribute statement (`groups` matching
     regex `.*`).
  3. Paste the Okta metadata URL into **IdP metadata URL** and click **Import
     URL**.

### Microsoft Entra ID

- **OIDC**:
  1. Register an application under **App registrations** with the web redirect
     URI `https://<cbt-host>/api/auth/oidc/<providerId>/callback`.
  2. Under **Token configuration**, add a groups claim that emits security
     groups (`groups`).
  3. Use the issuer URL `https://login.microsoftonline.com/<tenant-id>/v2.0` in
     Couchbase Traces.
- **SAML 2.0**:
  1. Create a custom **Enterprise application**, open **Single sign-on**, choose
     **SAML**, and upload the Couchbase Traces SP metadata XML
     (`GET /api/auth/saml/<providerId>/metadata`).
  2. On the **Claims and provisioning** tab, set **Email claim path** to
     `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` and
     **Groups claim path** to
     `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`.
  3. Paste the Entra **App federation metadata URL** into **IdP metadata URL**
     and click **Import URL**.

### Google Workspace

- **OIDC**:
  1. Create an **OAuth 2.0 client ID** of type **Web application** in the Google
     Cloud console, with the authorized redirect URI
     `https://<cbt-host>/api/auth/oidc/<providerId>/callback`.
  2. Set the issuer URL to `https://accounts.google.com`. Restrict **Allowed
     email domains** to your workspace domain (for example `acme.com`), and set
     a **Fallback default team** and **Fallback default roles** (such as
     `viewer` or `editor`).
- **SAML 2.0**:
  1. In the Google Admin console, add a custom SAML app and use its IdP metadata
     XML with **Upload XML**.
  2. Enter the Couchbase Traces ACS URL and entity ID, map **Primary email** to
     `email`, and optionally map Google Groups to `groups`.

### Keycloak

- **OIDC**:
  1. Create an OpenID Connect client with **Client authentication** on and
     **Standard flow** on. Set the valid redirect URI to
     `https://<cbt-host>/api/auth/oidc/<providerId>/callback`, and add a **Group
     Membership** mapper (**Token Claim Name** `groups`, **Full group path**
     off).
  2. Set the issuer URL to `https://<keycloak-host>/realms/<realm>`.
- **SAML 2.0**:
  1. Import `https://<cbt-host>/api/auth/saml/<providerId>/metadata` when you
     create the Keycloak client, or set the valid redirect URIs to the ACS URL.
  2. Add a `saml-user-property-mapper` (`email`) and a
     `saml-group-membership-mapper` (`groups`, **Single Role Attribute** on,
     **Full group path** off).

## Group mapping recipes

Group mappings run on every SSO login and reconcile only memberships whose
origin is `sso:<providerId>`. Manually assigned `local` memberships are not
touched. Add rules with **Add mapping rule** on the **Group mappings** tab.

| Goal                                                                | Match type | Pattern                    | Target team   | Target roles       |
| ------------------------------------------------------------------- | ---------- | -------------------------- | ------------- | ------------------ |
| Platform SREs get global administration                             | `exact`    | `idp-platform-superusers`  | `Admin`       | `superuser`        |
| Payments team leads manage alerts and sources                       | `exact`    | `payments-leads`           | `Payments`    | `admin`            |
| All engineering groups get editor access                            | `glob`     | `eng-*`                    | `Engineering` | `editor`           |
| Prod or staging on-call groups get a custom row-level security role | `regex`    | `^oncall-(prod\|staging)$` | `Operations`  | `<custom-role-id>` |

If a user matches no group rule, Couchbase Traces assigns the provider's
optional **Fallback default team** and **Fallback default roles**. If none is
configured and the user holds no local team memberships, login is denied with an
explanatory message and an `sso.login.denied` audit entry.

## Break-glass superuser recovery

To avoid locking everyone out if an IdP certificate expires or a group mapping
is wrong:

1. Keep at least one local superuser account: a member of the `Admin` team with
   a strong local password.
2. Set `CBT_LOCAL_LOGIN=superusers` in production. Regular users must then sign
   in with SSO, while superusers can always sign in with their password.
   Superusers click **Emergency superuser password login** on `/login`, or call
   `POST /api/login/password`, to repair SSO settings.
3. If you need an emergency change, restart the API with
   `CBT_LOCAL_LOGIN=superusers`, sign in with the local superuser account,
   update the provider under **Team settings**, then **Security**, then **Single
   sign-on**, and verify the login in a private browser window.

The **Single sign-on** tab shows the current local password login policy.

| Variable                                        | Default | Description                                                                                                                                                                                                      |
| ----------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CBT_LOCAL_LOGIN`                               | `all`   | `all` lets every account with a password sign in with it. `superusers` limits password login to global superusers.                                                                                               |
| `CBT_SSO_PUBLIC_BASE_URL`                       | unset   | Public base URL used to build callback and ACS URLs. Falls back to `FRONTEND_URL`.                                                                                                                               |
| `CBT_SSO_ALLOW_INTERNAL_IDP`                    | `false` | SSRF protection blocks non-HTTPS, loopback, private (RFC 1918), and link-local IdP URLs. Set `true` only in isolated internal or test networks.                                                                  |
| `CBT_MASTER_KEY` (alias `TOKEN_ENCRYPTION_KEY`) | unset   | 32-byte key (base64 or 64 hex characters) that encrypts OIDC client secrets and private keys at rest with AES-256-GCM. Production refuses to store secrets without it unless `CBT_ALLOW_PLAINTEXT_SECRETS=true`. |
