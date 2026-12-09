---
title: "SAML 2.0"
description: "Configure SAML 2.0 single sign-on and roll over the service provider certificate."
sidebar_position: 3
---
# Single Sign-On (SAML 2.0) Administration Guide

Couchbase Traces supports enterprise **SAML 2.0 Service Provider (SP)** authentication alongside OpenID Connect ([`docs/sso-oidc.md`](./oidc.md)) and local password accounts.

## Features

- **SP Metadata Export**: Public XML descriptor at `GET /api/auth/saml/<providerId>/metadata` advertising SP `entityID`, `AssertionConsumerService` (`HTTP-POST`), `SingleLogoutService` (`HTTP-POST` and `HTTP-Redirect`), and active SP signing/encryption X.509 certificates.
- **IdP Metadata Import & Refresh**: Import Identity Provider metadata by pasting XML or fetching from an HTTPS Metadata URL (guarded against SSRF), with manual one-click refresh and background periodic refresh.
- **SP Signing, Encrypted Assertions, & Zero-Downtime Certificate Rollover**: Generate RSA-2048 X.509 keypairs in-app or upload PEM certificates. Maintain a primary and secondary SP keypair simultaneously during certificate rotation.
- **Hardened SAML Validation**:
  - Rejects unsigned assertions/responses (at least one of `wantAssertionsSigned` or `wantAuthnResponseSigned` is mandatory).
  - Defends against XML Signature Wrapping (XSW) and XXE (`<!DOCTYPE` / `<!ENTITY` prohibited on both outer and decrypted XML).
  - Rejects SHA-1 signature and digest algorithms by default (`allowSha1Signatures: false`).
  - Strictly enforces `Audience`, `Destination`, `SubjectConfirmationData/@Recipient`, `NotBefore`, and `NotOnOrAfter` with configurable clock skew (`acceptedClockSkewMs`, default `60000` ms).
  - Prevents assertion replay across API replicas using atomic Couchbase KV inserts (`saml_jti::<providerId>::<hash>`) with TTL matching assertion expiry.
  - Enforces `InResponseTo` correlation on SP-initiated flows (`saml_req::<providerId>::<hash>`), with optional opt-in IdP-initiated login (`allowIdpInitiated` + `defaultRelayState`).
- **Single Logout (SLO)**: Supports both SP-initiated logout (`GET /api/logout`) and IdP-initiated `LogoutRequest` (`HTTP-Redirect` and `HTTP-POST` at `/api/auth/saml/<providerId>/slo`).

## Configuring a SAML 2.0 Provider

1. Sign in with `manageSecurity` (or global Superuser) and open **Team Settings → Security administration → Single sign-on**.
2. Click **Add SAML provider**.
3. On the **Connection** tab:
   - Import your IdP metadata via **Metadata URL** or **Paste XML** and click **Import IdP metadata** (or enter **IdP Entity ID**, **IdP SSO URL**, and **IdP signing certificates** manually).
   - Set a unique **SP Entity ID (Audience URI)**, e.g. `urn:couchbase-traces:sp:prod`.
   - *(Optional)* Under **SP signing & encryption keys**, click **Generate SP keypair** to enable signed `AuthnRequest`s and/or encrypted assertions.
4. On the **Provisioning & claims** tab, map your IdP attribute names:
   - **Subject claim / NameID**: `NameID` (default) or a stable immutable IdP attribute (e.g. `uid`, `objectGUID`).
   - **Email claim**: `email` (or `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` for Entra ID / ADFS).
   - **Display name claim**: `displayName` or `name`.
   - **Groups claim**: `groups` (or `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups`).
5. On the **Group mappings** tab, add rules mapping IdP group values (`exact`, `glob`, or `regex`) to Couchbase Traces teams and roles.
6. Click **Save**, then copy the **ACS URL** (`https://<host>/api/auth/saml/<providerId>/acs`) or download the **SP Metadata XML** (`/api/auth/saml/<providerId>/metadata`) from the providers table and upload it to your IdP.

## Identity Provider Quick Reference

| Identity Provider | NameID Format | Email Attribute | Groups Attribute | Notes |
|---|---|---|---|---|
| **Okta** | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `email` | `groups` | Configure a Group Attribute Statement in Okta SAML App wizard (e.g. Matches regex `.*`). |
| **Microsoft Entra ID** | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` | `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups` | Upload Couchbase Traces SP Metadata XML in **Enterprise Applications → Single sign-on → SAML**. |
| **Google Workspace** | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `email` | `groups` | Add custom SAML app in Google Admin Console; map Primary email → `email` and Google Groups → `groups`. |
| **Keycloak** | `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress` | `email` | `groups` | Add `saml-user-property-mapper` (`email`) and `saml-group-membership-mapper` (`groups`, `single = true`, `full.path = false`). |

## Zero-Downtime SP Certificate Rollover

1. Open the SAML provider in **Single sign-on** and navigate to **Connection → SP signing & encryption keys**.
2. Click **Rotate key (keep current as secondary)**. The current SP certificate and private key move to the secondary slot, and a new primary keypair is generated.
3. Click **Save**. Both certificates are now advertised in `GET /api/auth/saml/<providerId>/metadata` and accepted when decrypting `<EncryptedAssertion>` payloads.
4. Refresh or re-upload the SP metadata in your Identity Provider so it switches to the new primary SP certificate.
5. Once your IdP uses the new certificate, re-open the provider, click **Remove secondary** to retire the old keypair, and save.
