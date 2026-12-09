---
title: 'SAML 2.0'
description:
  'Configure SAML 2.0 single sign-on and roll over the service provider
  certificate.'
sidebar_position: 3
---

# SAML 2.0

Couchbase Traces supports **SAML 2.0 service provider (SP)** authentication
alongside [OpenID Connect](./oidc.md) and local password accounts. For the ACS
and metadata URLs and identity provider recipes, see the
[single sign-on overview](./overview.md).

## Features

- **SP metadata export**: a public XML descriptor at
  `GET /api/auth/saml/<providerId>/metadata` that advertises the SP `entityID`,
  the `AssertionConsumerService` (`HTTP-POST`), the `SingleLogoutService`
  (`HTTP-POST` and `HTTP-Redirect`), and the active SP signing and encryption
  X.509 certificates.
- **IdP metadata import and refresh**: import identity provider metadata by URL
  or XML file. The URL fetch is guarded against SSRF. Metadata can be refreshed
  manually, and refreshes in the background every 6 hours by default
  (`CBT_SAML_METADATA_REFRESH_INTERVAL_MS`).
- **SP signing, encrypted assertions, and certificate rollover**: generate an
  RSA-2048 X.509 key pair in the app or paste PEM certificates. A primary and a
  secondary SP key pair can be active at once during rotation.
- **Hardened validation**:
  - Rejects unsigned assertions and responses. At least one of **Require signed
    assertions** or **Require signed response** must be on (assertions are
    required by default).
  - Defends against XML signature wrapping and XXE (`<!DOCTYPE` and `<!ENTITY`
    are prohibited in both the outer and decrypted XML).
  - Rejects SHA-1 signature and digest algorithms.
  - Enforces `Audience`, `Destination`, `SubjectConfirmationData/@Recipient`,
    `NotBefore`, and `NotOnOrAfter` with a configurable **Clock skew (s)**
    (default 60 seconds, maximum 300).
  - Prevents assertion replay across API replicas with atomic Couchbase KV
    inserts that expire with the assertion.
  - Enforces `InResponseTo` correlation on SP-initiated flows. IdP-initiated
    login is off unless you turn on **Allow IdP-initiated login** and set a
    **Default relay state path**.
- **Single logout (SLO)**: SP-initiated logout (`GET /api/logout`) and
  IdP-initiated `LogoutRequest` messages (`HTTP-Redirect` and `HTTP-POST` at
  `/api/auth/saml/<providerId>/slo`). Turn on **Enable single logout**.

## Configure a SAML 2.0 provider

1. Sign in with `manageSecurity` (or as a superuser) and open **Team settings**,
   then **Security**, then **Single sign-on**.
2. Click **Add SAML provider**.
3. On the **Connection** tab:
   - Enter a **Provider name** and, optionally, a **Login button label**.
   - Import your IdP metadata: enter the **IdP metadata URL** and click **Import
     URL**, or click **Upload XML**. Or fill in **IdP entity ID (Issuer)**,
     **IdP single sign-on URL**, and **IdP signing X.509 certificate(s) (PEM)**
     by hand. Optionally set **IdP single logout URL** and **NameID format**.
   - Set a unique **SP entity ID (Audience)**, for example
     `urn:couchbase-traces:sp:prod`.
   - Optionally click **Generate SP key pair** to enable signed `AuthnRequest`
     messages or encrypted assertions, and select **Sign AuthnRequests** or
     **Decrypt encrypted assertions**.
4. On the **Claims and provisioning** tab, map your IdP attributes:
   - **Subject claim path**: `NameID` (the default for SAML) or a stable,
     immutable IdP attribute such as `uid` or `objectGUID`.
   - **Email claim path**: `email`, or
     `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` for
     Entra ID and ADFS.
   - **Display name claim path**: `displayName` or `name`.
   - **Groups claim path**: `groups`, or
     `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`.
   - Set **Allowed email domains**, **Fallback default team**, and **Fallback
     default roles** as needed. These work the same as for
     [OIDC](./oidc.md#claims-and-provisioning).
5. On the **Group mappings** tab, click **Add mapping rule** to map IdP group
   values (`exact`, `glob`, or `regex`) to teams and roles.
6. Click **Validate SAML config** to check the IdP certificate and settings,
   then **Create provider**.
7. In the provider table, copy the ACS URL
   (`https://<host>/api/auth/saml/<providerId>/acs`) from the **Callback / SP
   metadata** column, or click **Download SP metadata XML**
   (`/api/auth/saml/<providerId>/metadata`), and give it to your IdP.

For providers imported by URL, the **Refresh XML** action in the provider table
fetches the IdP metadata again.

## Connection options

| Option                           | Default | Effect                                                                               |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| **Enabled**                      | on      | Shows the provider on the login screen.                                              |
| **Require signed assertions**    | on      | Rejects assertions that aren't signed.                                               |
| **Require signed response**      | off     | Rejects responses that aren't signed.                                                |
| **Sign AuthnRequests**           | off     | Signs requests with the SP key. Turned on when you generate a key pair.              |
| **Decrypt encrypted assertions** | off     | Accepts `EncryptedAssertion` payloads.                                               |
| **Enable single logout**         | off     | Turns on SLO.                                                                        |
| **Allow IdP-initiated login**    | off     | Accepts unsolicited responses. Set a **Default relay state path** such as `/search`. |
| **Clock skew (s)**               | 60      | Allowed clock difference, 0 to 300 seconds.                                          |
| **Display order**                | 0       | Sorts providers on the login screen.                                                 |

## Identity provider quick reference

| Identity provider      | NameID format                                            | Email attribute                                                      | Groups attribute                                                 | Notes                                                                                                                      |
| ---------------------- | -------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Okta**               | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `email`                                                              | `groups`                                                         | Add a group attribute statement in the SAML app wizard (for example, matches regex `.*`).                                  |
| **Microsoft Entra ID** | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` | `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups` | Upload the SP metadata XML under **Enterprise applications**, then **Single sign-on**, then **SAML**.                      |
| **Google Workspace**   | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `email`                                                              | `groups`                                                         | Add a custom SAML app in the Google Admin console. Map **Primary email** to `email` and Google Groups to `groups`.         |
| **Keycloak**           | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `email`                                                              | `groups`                                                         | Add a `saml-user-property-mapper` (`email`) and a `saml-group-membership-mapper` (`groups`, `single` on, `full.path` off). |

## Zero-downtime SP certificate rollover

1. Open the SAML provider with **Edit**, then go to **Connection** and find the
   **Service provider (SP) and security** section.
2. Click **Roll over certificate**. The current SP certificate and key move to
   the secondary slot, and a new primary key pair is generated.
3. Click **Save changes**. Both certificates are now advertised in
   `GET /api/auth/saml/<providerId>/metadata`, and both are accepted when
   decrypting `EncryptedAssertion` payloads.
4. Refresh or re-upload the SP metadata in your identity provider so it uses the
   new primary SP certificate.
5. When your IdP uses the new certificate, edit the provider again, click
   **Retire secondary certificate**, and click **Save changes**.
