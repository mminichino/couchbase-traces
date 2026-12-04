# Spike S7: OIDC, SAML 2.0, and streaming archive library selection

## Questions

1. Which maintained, MIT/Apache-2.0 Node 22+ libraries should Couchbase Traces adopt for **OIDC** (Phase A9), **SAML 2.0** (Phase A10), and **streaming multi-file `.zip` exports** (Phase A7)?
2. Are they compatible with `packages/api`'s TypeScript / CommonJS-or-ESM runtime (`Node.js >= 22.12`), and do they satisfy every security requirement (PKCE S256, `state`, `nonce`, JWKS key rotation, XML Signature Audience/Recipient/NotOnOrAfter/InResponseTo validation, XXE/XSW resistance)?

## Reproducible method

```bash
node port/spikes/s7-sso-libraries.mjs
```

Inspected live npm metadata, dependency graphs, TypeScript definitions, and Node 22 compatibility.

## Empirical findings

### 1. Candidate evaluation matrix

| Capability | Library & Version | License | Node Engine | Module Format | Transitive Dependencies | Assessment |
|---|---|---|---|---|---|---|
| **OIDC RP** | `openid-client@6.9.1` (panva) | MIT | `^20.19.0 \|\| ^22.12.0 \|\| >= 24.0.0` | ESM (`require(esm)` native in Node 22.12+, or `await import('openid-client')`) | **2** (`jose@^6.2.2`, `oauth4webapi@^3.11.0`) | **Selected.** OpenID Foundation certified implementation; native Authorization Code + PKCE (`S256`), `state`, `nonce`, OIDC Discovery (`.well-known/openid-configuration`), automatic JWKS rotation, RP-initiated logout, and custom `fetch` dispatcher for TLS/timeout/SSRF control. |
| **SAML 2.0 SP** | `@node-saml/node-saml@5.2.0` | MIT | `>= 18` | CJS + TypeScript types (`dist/index.d.ts`) | **7** (`@xmldom/xmldom`, `xml-crypto@^6.1.2`, `xml-encryption@^3.1.0`, `xmlbuilder2`, `Debug`, `lru-cache`, `zlib`) | **Selected.** Actively maintained successor to `passport-saml`; uses `xml-crypto@6.x` (hardened against XML Signature Wrapping XSW attacks) and `@xmldom/xmldom` (no DTD external entity expansion / XXE); enforces `wantAssertionsSigned`, `audience`, `recipient` (`Destination`), `NotBefore`/`NotOnOrAfter` with configurable clock skew, `InResponseTo` validation, SP metadata generation, and SAML SLO. |
| **Streaming `.zip`** | `archiver@7.0.1` / `fflate@0.8.2` | MIT | `>= 18` | `fflate`: dual CJS + ESM, **0 dependencies**, pure TypeScript | `fflate`: **0**; `archiver`: 6 | **`fflate@0.8.2` selected** (zero transitive dependencies, streaming `Zip` + `ZipPassThrough` / `AsyncZipDeflate` pushing chunks directly into the `report_chunks` writer with < 4 MiB constant memory!). |

### 2. Node 22 + TypeScript integration check (`packages/api`)

- `packages/api` runs on **Node.js 22+** (`AGENTS.md` repository layout: `packages/api — Express backend (Node.js 22+)`).
- `openid-client@6.9.1` is pure ESM built on Web Crypto (`SubtleCrypto`) and standard `fetch`. In `packages/api` (`tsconfig.json`), wrapping `openid-client` behind a small typed adapter (`packages/api/src/auth/sso/oidcClient.ts`) using dynamic `import('openid-client')` (cached on first call) works seamlessly in both `ts-node`/`swc` Jest unit tests and compiled CommonJS builds without changing `packages/api`'s module compilation target!
- `@node-saml/node-saml@5.2.0` ships native CommonJS + `.d.ts` declarations (`import { SAML } from '@node-saml/node-saml'`) and works directly in Express without Passport wrapper boilerplate (we do **not** need `@node-saml/passport-saml`; calling `SAML` methods `getAuthorizeUrlAsync`, `validatePostResponseAsync`, `generateServiceProviderMetadata`, and `getLogoutUrlAsync` directly from our SSO controller keeps session regeneration, CSRF/RelayState verification, and Couchbase assertion replay caching explicit and unit-testable!).

### 3. Security hardening requirements verified for Phases A9 & A10

1. **OIDC (`openid-client@6.9.1`):**
   - Mandatory **PKCE (`S256`)**, random 256-bit `state`, and random 256-bit `nonce` stored server-side in `cbt_meta.app.system` (`oidc_state::<sha256(state)>`, TTL `600s`, **deleted atomically on first callback read** via `collection.remove(key)` so callbacks cannot be replayed!).
   - Require `email_verified === true` whenever email-based linking is enabled (configurable per provider `trustUnverifiedEmail: false` by default; auto-linking an existing local user by email is **off by default** (`autoLinkExistingUsers: false`) so an untrusted IdP or unverified claim can never take over a local account — especially a `superuser`!).
   - SSRF guard on OIDC `issuerUrl` discovery: reject private/loopback/link-local IPs unless `CBT_SSO_ALLOW_INTERNAL_IDP=true` (enabled in local dev and CI Keycloak container).
2. **SAML 2.0 (`@node-saml/node-saml@5.2.0`):**
   - `wantAssertionsSigned: true` and `wantAuthnResponseSigned: true` (at least assertion signature mandatory; configurable require-both).
   - Reject unsigned assertions, wrong `Audience` (must match SP `entityId`), wrong `Destination` / `Recipient` (must match SP ACS URL), expired `NotOnOrAfter` / future `NotBefore` beyond `acceptedClockSkewMs` (default `60_000` ms = 60s), and missing/unknown `InResponseTo` (SP-initiated login required by default; IdP-initiated login disabled by default unless explicitly opted in per provider).
   - **Assertion replay cache in `cbt_meta.app.system`:** Every accepted assertion ID is atomically inserted via `collection.insert('saml_jti::' + providerId + '::' + sha256(assertionId), { usedAt }, { expiry: ttlSeconds })` where `ttlSeconds = max(remainingNotOnOrAfter + clockSkew, 600)`. A duplicate assertion ID throws `DocumentExistsError` -> rejected immediately (`401`) and logged to `audit_logs`!
   - **Strict XML parser guard:** Before passing `SAMLResponse` XML to `@node-saml/node-saml`, reject any payload containing `<!DOCTYPE` or `<!ENTITY` (case-insensitive) at the raw decoded string level as defense-in-depth against XXE/billion-laughs.
3. **Session fixation mitigation (both OIDC & SAML):**
   - Call `req.session.regenerate(...)` before binding the authenticated `userId` and active `teamId` on SSO callback completion.

## Chosen design

- **Phase A7:** `fflate@^0.8.2` for zero-dependency streaming `.zip` creation in multi-tile dashboard CSV exports.
- **Phase A9:** `openid-client@^6.9.1` wrapped in `packages/api/src/auth/sso/oidcProvider.ts`, tested end-to-end against a real **Keycloak** container in `yarn ci:int`.
- **Phase A10:** `@node-saml/node-saml@^5.2.0` wrapped in `packages/api/src/auth/sso/samlProvider.ts` (direct `SAML` class, no Passport glue), tested against both Keycloak SAML 2.0 IdP and a dedicated negative security test suite (unsigned assertion, tampered attribute, wrong `Audience`, wrong `Recipient`, expired `NotOnOrAfter`, replayed `AssertionID`, XSW wrapped assertion, and `<!DOCTYPE`/`<!ENTITY` payloads).
