# A11: Hardening and release

Goal: prove the combined system is secure, performant and upgradable, then release.

Depends on: A0–A10. Branch: `mm--a11-hardening`.

## Work items

1. **Role-matrix E2E** (Playwright): for each built-in role and two custom roles (one with row filter and field grant, one data-writer-only), walk search, charts, dashboards, traces, sessions, alerts, uploads, exports, Team settings and Security; assert allowed actions work and denied actions are hidden in UI and refused by the API.
2. **Threat model** `docs/security.md`: assets, trust boundaries (browser, API, data API listener, reporter, IdP, Couchbase), STRIDE per boundary, mitigations mapped to tests.
3. **Security review checklist:** cross-team object access by id on every route (from the A1 isolation suite), CSRF on all state-changing session routes, session fixation, open redirects in login return URLs, SSRF in IdP metadata URLs and webhooks, upload content sniffing, CSV formula injection, render-token scope, rate limits on login and data API, secrets never returned by any API, dependency audit (`yarn npm audit`) with no high or critical findings.
4. **Performance:** request-path privilege resolution under 1 ms p95 with caching; search and dashboard benchmarks within 5% of the pre-A3 baseline; data API and upload targets from A5 and A6 re-run on the release candidate.
5. **Upgrade test:** v1.1.x `cbt_meta` snapshot → release candidate; all migrations run once; existing dashboards, alerts, keys work; existing users are superusers in `Admin`.
6. **Docs:** `docs/security.md` (roles and privileges reference), `docs/data-api.md`, `docs/upload.md`, `docs/reporting.md`, `docs/sso.md`, README feature list, `DEPLOY.md` (new ports, reporter image, env vars), Helm values reference, OpenAPI spec.
7. **Release** per `docs/release.md`: version per open item O2, changelog, images (including reporter), Helm chart. Tag, push and publish only on the user's explicit instruction.

## Gate

- [ ] Role-matrix E2E green.
- [ ] Security checklist complete with no open high-severity findings.
- [ ] Performance and upgrade tests green.
- [ ] Docs reviewed; naming guard green.
- [ ] User approves the release.
