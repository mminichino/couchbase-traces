# A10: SAML 2.0

Goal: SAML 2.0 providers on the A9 framework, with the same user and group mapping.

Depends on: A9, spike S7. Branch: `mm--a10-sso-saml`.

## Design

- **SP-initiated** login: AuthnRequest via HTTP-Redirect (signed when configured); Assertion Consumer Service via HTTP-POST at `POST /auth/saml/<providerId>/acs`.
- **IdP-initiated** login: off by default; when enabled, requires a configured default relay state and still applies audience, recipient and replay checks.
- **SP metadata** at `GET /auth/saml/<providerId>/metadata` (entity id, ACS, SLO, signing and encryption certificates). SP key pairs generated in the UI or uploaded, stored encrypted, with rollover (two active certificates).
- **IdP metadata** import by URL (periodic refresh) or XML upload; manual entry fallback.
- **Validation:** signed response or assertion required (configurable which), signature algorithm allowlist (no SHA-1 by default), audience, recipient, destination, `InResponseTo` against a request cache, `NotBefore`/`NotOnOrAfter` with configurable clock skew (default 60 s), one-time assertion id cache in `cbt_meta` with TTL for replay protection, optional encrypted assertions.
- **Mapping:** NameID or a chosen attribute as subject; attributes for email, name, groups and extra attributes; same group-to-team mappings and reconciliation as A9.
- **Single Logout:** SP-initiated SLO (Redirect binding) and IdP-initiated LogoutRequest handling; optional per provider.

## Work items

1. SAML strategy on the A9 framework (library per S7).
2. Request and assertion-id caches with TTL.
3. SP key management and metadata endpoint; IdP metadata import and refresh task.
4. Security → SSO UI additions for SAML.
5. Keycloak SAML client in the CI realm.
6. Docs: `docs/sso.md` (SAML section with generic IdP, Keycloak, Okta, Entra ID, ADFS examples).

## Tests

- Unit: attribute mapping, metadata parsing, certificate rollover.
- Integration with Keycloak SAML: SP-initiated login, IdP-initiated (when enabled), group mapping, SLO both directions, encrypted assertions.
- Negative fixtures: unsigned response and assertion, signature wrapping variants, wrong audience, wrong recipient, expired, not-yet-valid, replayed assertion id, unsolicited response with IdP-initiated off, SHA-1 signature with default policy — all refused and audited.
- E2E: SAML login via button; OIDC, SAML and local users in one team.

## Gate

- [ ] Negative fixture suite green.
- [ ] Keycloak SAML integration green.
- [ ] README section 5 gate protocol satisfied.
