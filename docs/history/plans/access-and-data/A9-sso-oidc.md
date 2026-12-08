# A9: SSO framework and OIDC

Goal: superusers configure OIDC providers; IdP users map to Couchbase Traces users and IdP groups map to teams, alongside local accounts.

Depends on: A2, spike S7. Branch: `mm--a9-sso-oidc`.

## Framework (shared with A10)

- **Provider config** `auth_providers/<id>`: type (`oidc`, `saml`), name, button label, enabled, order, claim or attribute mapping (subject, email, name, groups, extra attributes for row-filter templates), group mappings, JIT provisioning (default on), allowed email domains, link-to-existing-local-user-by-verified-email (default off). Secrets and private keys encrypted with `utils/tokenEncryption.ts`.
- **Identities** `identities/<providerId>::<subject>` → user id. A user can have a local password, one or more SSO identities, or both.
- **Group mappings:** IdP group (exact or pattern) → team, with optional membership roles (default: none beyond the team's own roles). Several groups may map to one team; one group may map to several teams.
- **Login sync:** on every SSO login, compute the user's SSO memberships from current groups and reconcile memberships with `origin: sso:<providerId>`: add new, update roles, remove those no longer mapped. Local memberships are never touched. A user with no resulting team membership is refused with a clear message (and audited).
- **Local accounts** stay enabled. Superusers can always log in locally (D7). Non-superuser local login can be disabled per deployment (`CBT_LOCAL_LOGIN=superusers|all`, default `all`).
- **Login page** (`packages/app/src/AuthPage.tsx`): provider buttons ordered by config above the local form; deep-link return URL preserved.
- **Sessions:** session id regenerated on login; SSO users' sessions bound to provider; logout clears the local session and, when configured, calls the provider's logout.
- **Security UI:** Security → SSO: list, create, edit, test connection, enable or disable, view last errors; Users list shows identities and membership origins.
- **Audit:** provider changes, SSO logins, refusals, membership reconciliation changes.

## OIDC specifics

- Authorization code flow with PKCE, discovery document, `state` and `nonce`, ID token validation (issuer, audience, expiry, `nonce`, algorithm allowlist, JWKS rotation).
- Claims from the ID token, optionally merged with userinfo; groups from a configurable claim (array or delimited string); configurable scopes.
- Client authentication: `client_secret_basic`, `client_secret_post`, `private_key_jwt`.
- Optional RP-initiated logout.
- Callback `GET /auth/oidc/<providerId>/callback`.

## Work items

1. Provider, identity repos; encryption of secrets; migration.
2. Passport strategy registration per enabled provider, reloaded on config change without restart.
3. Membership reconciliation service (shared with A10).
4. Login page and Security → SSO UI.
5. Keycloak in `docker-compose.ci.yml` with a seeded realm (users, groups) per S7.
6. Docs: `docs/sso.md` (OIDC section with generic IdP and Keycloak, Okta, Entra ID examples).

## Tests

- Unit: claim mapping, group pattern matching, reconciliation diff (add, update, remove, local untouched).
- Integration with Keycloak: first login JIT-provisions user and memberships; group change in IdP reflected at next login; removal from all mapped groups refuses login; local and SSO users coexist in one team; link-by-email off by default and on when configured.
- Negative: bad `state`, replayed code, wrong `nonce`, wrong audience, expired token, `alg: none`, unknown provider id — all refused and audited.
- E2E: Keycloak login via button, lands in the mapped team with mapped roles; superuser local login works with SSO enabled.

## Gate

- [ ] Keycloak integration and negative suites green.
- [ ] Reconciliation never alters local memberships (property test).
- [ ] Superuser lockout test green.
- [ ] README section 5 gate protocol satisfied.
