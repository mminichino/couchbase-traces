---
title: "Single sign-on overview"
description: "Choose between OIDC and SAML 2.0 and follow identity provider recipes."
sidebar_position: 1
---
# Single Sign-On (SSO) Guide

Couchbase Traces supports enterprise Single Sign-On across both **OpenID Connect
(OIDC 1.0)** and **SAML 2.0**, with Just-In-Time (JIT) user provisioning,
multi-provider support on the login screen, and automatic IdP group-to-team
membership reconciliation.

- **OpenID Connect guide**: [`docs/sso-oidc.md`](./oidc.md) (PKCE `S256`, `client_secret_basic`, `client_secret_post`, `private_key_jwt`, JWKS rotation)
- **SAML 2.0 guide**: [`docs/sso-saml.md`](./saml.md) (SP metadata XML, IdP metadata URL/XML import, signed `AuthnRequest`, encrypted assertions, dual-cert rollover, SLO)
- **RBAC & Security model**: [`docs/rbac.md`](../rbac.md) and [`docs/security.md`](../security.md)

---

## Choosing OIDC vs SAML 2.0

| Capability | OpenID Connect (`docs/sso-oidc.md`) | SAML 2.0 (`docs/sso-saml.md`) |
|---|---|---|
| Recommended when | Your IdP supports modern OAuth 2.0 / OIDC apps (Okta, Entra ID, Google, Keycloak, Auth0) | Your enterprise mandates SAML 2.0 XML federations, encrypted assertions, or SAML Single Logout (SLO) |
| Client / SP authentication | Shared secret or asymmetric `private_key_jwt` | X.509 SP certificate pair with zero-downtime primary/secondary rollover |
| Replay & CSRF protection | `state` + `PKCE (S256)` + `nonce` | `RelayState` + `InResponseTo` + atomic Couchbase KV assertion JTI lock |
| Group-to-team reconciliation | Identical (`exact`, `glob`, `regex`) | Identical (`exact`, `glob`, `regex`) |

---

## Step-by-Step Identity Provider Recipes

### 1. Okta

- **OIDC**:
  1. In Okta Admin Console, create an **OIDC - OpenID Connect → Web Application**.
  2. Enable **Authorization Code**, set Sign-in redirect URI to `https://<cbt-host>/api/auth/oidc/<providerId>/callback`, and expose a `groups` claim (`Matches regex .*`) on the ID Token.
  3. In Couchbase Traces (**Team Settings → Security → Single sign-on → Add OIDC provider**), enter your Okta Issuer URL (`https://<org>.okta.com`), Client ID, Client Secret, scopes `openid, email, profile, groups`, and `groupsClaim = groups`.
- **SAML 2.0**:
  1. Create a **SAML 2.0** app in Okta using the Couchbase Traces **ACS URL** (`https://<cbt-host>/api/auth/saml/<providerId>/acs`) and **SP Entity ID**.
  2. Add Attribute Statements (`email` → `user.email`, `displayName` → `user.displayName`) and a Group Attribute Statement (`groups` → `Matches regex .*`).
  3. Paste the Okta **Metadata URL** into Couchbase Traces and click **Import IdP metadata**.

### 2. Microsoft Entra ID (Azure AD)

- **OIDC**:
  1. Register an application in **Microsoft Entra ID → App registrations** with Web redirect URI `https://<cbt-host>/api/auth/oidc/<providerId>/callback`.
  2. Under **Token configuration → Add groups claim**, emit security groups (`groups`).
  3. Use Issuer URL `https://login.microsoftonline.com/<tenant-id>/v2.0` in Couchbase Traces.
- **SAML 2.0**:
  1. Create a custom **Enterprise Application → Single sign-on → SAML** and upload the Couchbase Traces SP Metadata XML (`GET /api/auth/saml/<providerId>/metadata`).
  2. Map `emailClaim` to `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` and `groupsClaim` to `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`.
  3. Import the Entra **App Federation Metadata Url** into Couchbase Traces.

### 3. Google Workspace

- **OIDC**:
  1. Create an **OAuth 2.0 Client ID (Web application)** in Google Cloud Console with Authorized redirect URI `https://<cbt-host>/api/auth/oidc/<providerId>/callback`.
  2. Set Issuer URL to `https://accounts.google.com`, restrict **Allowed email domains** to your workspace domain (e.g. `acme.com`), and configure a **Fallback default team** (`viewer` or `editor`).
- **SAML 2.0**:
  1. In Google Admin Console (**Apps → Web and mobile apps → Add custom SAML app**), copy the Google IdP Metadata XML into Couchbase Traces.
  2. Enter the Couchbase Traces ACS URL and Entity ID, map `Primary email` → `email`, and optionally map Google Groups → `groups`.

### 4. Keycloak

- **OIDC**:
  1. Create an OpenID Connect client (`Client authentication = On`, `Standard flow = On`), set Valid redirect URI to `https://<cbt-host>/api/auth/oidc/<providerId>/callback`, and add a **Group Membership** mapper (`Token Claim Name = groups`, `Full group path = Off`).
  2. Set Issuer URL to `https://<keycloak-host>/realms/<realm>`.
- **SAML 2.0**:
  1. Import `https://<cbt-host>/api/auth/saml/<providerId>/metadata` when creating a Keycloak Client, or configure `Valid redirect URIs` to the ACS URL.
  2. Add `saml-user-property-mapper` (`email`) and `saml-group-membership-mapper` (`groups`, `Single Role Attribute = On`, `Full group path = Off`).

---

## Group-Mapping Recipes

Group mappings run on every SSO login in priority order and reconcile only
memberships with `origin: "sso:<providerId>"` (leaving manually assigned `local`
memberships untouched):

| Goal | Match Type | Pattern | Target Team | Target Role(s) |
|---|---|---|---|---|
| Platform SREs get global administration | `exact` | `idp-platform-superusers` | `Admin` | `superuser` |
| Payments team leads manage alerts & sources | `exact` | `payments-leads` | `Payments` | `admin` |
| All engineering groups get editor access | `glob` | `eng-*` | `Engineering` | `editor` |
| Prod or staging on-call groups get custom RLS role | `regex` | `^oncall-(prod\|staging)$` | `Operations` | `<custom-role-id>` |

If a user matches zero group rules, Couchbase Traces assigns the provider's
optional **Fallback default team + role**; if none is configured and the user
holds no local team memberships, login is denied cleanly with an explanatory
message and an `auth.sso.login.denied` audit entry.

---

## Break-Glass Superuser Recovery

To prevent accidental organizational lockout if an IdP certificate expires or a
group mapping is misconfigured:

1. Keep at least one local superuser account (member of the `Admin` team with a strong local password).
2. Set `CBT_LOCAL_LOGIN=superusers` in production so regular users must sign in via SSO while superusers can always authenticate at `/login` (or `POST /api/login/password`) to repair SSO settings.
3. If `CBT_LOCAL_LOGIN` was disabled or an emergency change is needed, restart the API pod with `CBT_LOCAL_LOGIN=superusers`, sign in with the local superuser account, update the SSO provider under **Team Settings → Security → Single sign-on**, and verify login in an incognito window.
