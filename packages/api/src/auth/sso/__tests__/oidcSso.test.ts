import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';

import request from 'supertest';

import app from '@/api-app';
import { invalidateOidcProviderCache } from '@/auth/sso/oidcProvider';
import { assertSafeIdpUrl, SsoSsrfError } from '@/auth/sso/ssrfGuard';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

import { type StartedMockOidcIdp, startMockOidcIdp } from './mockOidcIdp';

describe('Phase A9: SSO framework, OIDC RP, negative suite, and D7 lockout safety', () => {
  let idp: StartedMockOidcIdp;
  let apiServer: http.Server;
  let apiBaseUrl: string;
  const origAllowInternal = process.env.CBT_SSO_ALLOW_INTERNAL_IDP;
  const origLocalLogin = process.env.CBT_LOCAL_LOGIN;
  const savedFetch = global.fetch;

  beforeAll(async () => {
    const realFetch: unknown = Reflect.get(globalThis, 'realFetch');
    if (typeof realFetch === 'function') {
      Reflect.set(global, 'fetch', realFetch);
    }
    const testKey = Buffer.from(
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'hex',
    );
    registerTokenEncryptionProvider(
      createAesGcmProvider('test-aes', () => testKey),
    );
    setActiveTokenEncryptionProvider('test-aes');
    idp = await startMockOidcIdp();
    apiServer = http.createServer(app);
    await new Promise<void>(resolve => {
      apiServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = apiServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP AddressInfo for apiServer');
    }
    apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    global.fetch = savedFetch;
    setActiveTokenEncryptionProvider('none');
    setMetadataStoreForTests(null);
    await idp.close();
    await new Promise<void>(resolve => apiServer.close(() => resolve()));
    if (origAllowInternal === undefined) {
      delete process.env.CBT_SSO_ALLOW_INTERNAL_IDP;
    } else {
      process.env.CBT_SSO_ALLOW_INTERNAL_IDP = origAllowInternal;
    }
    if (origLocalLogin === undefined) {
      delete process.env.CBT_LOCAL_LOGIN;
    } else {
      process.env.CBT_LOCAL_LOGIN = origLocalLogin;
    }
  });

  beforeEach(() => {
    process.env.CBT_SSO_ALLOW_INTERNAL_IDP = 'true';
    delete process.env.CBT_LOCAL_LOGIN;
    invalidateOidcProviderCache();
  });

  /** Follows `/auth/oidc/:id/login` -> Mock IdP `/authorize` -> `/auth/oidc/:id/callback` on `agent`. */
  async function performOidcLoginFlow(
    agent: ReturnType<typeof request.agent>,
    providerId: string,
    returnTo?: string,
  ): Promise<request.Response> {
    const loginPath = returnTo
      ? `/auth/oidc/${providerId}/login?returnTo=${encodeURIComponent(returnTo)}`
      : `/auth/oidc/${providerId}/login`;
    const initRes = await agent.get(loginPath).expect(302);
    const authorizeUrl = initRes.headers.location;
    expect(authorizeUrl).toContain(`${idp.issuerUrl}/authorize`);

    const idpRes = await fetch(authorizeUrl, { redirect: 'manual' });
    expect(idpRes.status).toBe(302);
    const callbackLocation = idpRes.headers.get('location')!;
    const cbUrl = new URL(callbackLocation);
    return agent.get(`${cbUrl.pathname}${cbUrl.search}`);
  }

  it('blocks private, loopback, metadata, and non-HTTPS IdP URLs unless CBT_SSO_ALLOW_INTERNAL_IDP=true', async () => {
    const prodEnv = {};
    await expect(
      assertSafeIdpUrl('http://idp.example.com', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://127.0.0.1:8443', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://169.254.169.254/latest/meta-data/', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://10.1.2.3/realms/corp', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://192.168.1.10/realms/corp', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://[::1]/realms/corp', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://localhost/realms/corp', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('https://user:secret@idp.example.com', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);
    await expect(
      assertSafeIdpUrl('ftp://idp.example.com', prodEnv),
    ).rejects.toBeInstanceOf(SsoSsrfError);

    const internalOk = await assertSafeIdpUrl(idp.issuerUrl, {
      CBT_SSO_ALLOW_INTERNAL_IDP: 'true',
    });
    expect(internalOk.origin).toBe(idp.issuerUrl);
  });

  it('enforces RBAC on /security/sso/providers, encrypts secrets at rest, tests discovery, and hot-reloads without restart', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.create({
      name: 'Admin',
      roleIds: ['superuser'],
    });
    const sreTeam = await store.teams.create({
      name: 'SRE',
      roleIds: ['viewer'],
    });
    const devTeam = await store.teams.create({
      name: 'Developers',
      roleIds: ['viewer'],
    });

    await store.users.register(
      {
        email: 'root@example.com',
        name: 'Root',
        team: adminTeam._id,
        isSuperuser: true,
      },
      'SuperSecret123!',
    );
    await store.users.register(
      {
        email: 'viewer@example.com',
        name: 'Viewer',
        team: sreTeam._id,
        roleIds: ['viewer'],
      },
      'ViewerSecret123!',
    );

    const adminAgent = request.agent(apiBaseUrl);
    await adminAgent
      .post('/login/password')
      .send({ email: 'root@example.com', password: 'SuperSecret123!' })
      .expect(303);

    const viewerAgent = request.agent(apiBaseUrl);
    await viewerAgent
      .post('/login/password')
      .send({ email: 'viewer@example.com', password: 'ViewerSecret123!' })
      .expect(303);

    // Viewer is denied 403
    await viewerAgent.get('/security/sso/providers').expect(403);

    // Create OIDC provider
    const createRes = await adminAgent
      .post('/security/sso/providers')
      .send({
        type: 'oidc',
        name: 'Keycloak Corp',
        order: 1,
        oidc: {
          issuerUrl: idp.issuerUrl,
          clientId: 'cbt-web',
          clientAuthMethod: 'client_secret_basic',
          clientSecret: 'top-secret-client-value',
          rpInitiatedLogout: true,
        },
        claimMapping: {
          subject: 'sub',
          email: 'email',
          name: 'name',
          groups: 'groups',
          extraAttributes: {
            department: 'department',
          },
        },
        groupMappings: [
          {
            groupPattern: 'sre-*',
            matchType: 'glob',
            teamId: sreTeam._id,
            roleIds: ['editor'],
          },
          {
            groupPattern: 'devs',
            matchType: 'exact',
            teamId: devTeam._id,
            roleIds: [],
          },
        ],
      })
      .expect(201);

    const providerId = String(createRes.body?.provider?.id ?? '');
    expect(createRes.body.provider.oidc.hasClientSecret).toBe(true);
    expect(createRes.body.provider.oidc.clientSecret).toBeUndefined();

    // Verify encrypted at rest in Couchbase kv
    const rawStored = await store.kv.get<Record<string, any>>(
      'auth_providers',
      providerId,
    );
    expect(rawStored?.value.oidc.clientSecretCiphertext).toBeDefined();
    expect(rawStored?.value.oidc.clientSecretCiphertext).not.toContain(
      'top-secret-client-value',
    );

    // Duplicate name rejected 409
    await adminAgent
      .post('/security/sso/providers')
      .send({
        type: 'oidc',
        name: 'keycloak corp',
        oidc: {
          issuerUrl: idp.issuerUrl,
          clientId: 'cbt-2',
          clientAuthMethod: 'client_secret_basic',
          clientSecret: 'sec2',
        },
      })
      .expect(409);

    // Test live discovery + JWKS endpoint
    const testRes = await adminAgent
      .post(`/security/sso/providers/${providerId}/test`)
      .expect(200);
    expect(testRes.body).toMatchObject({
      ok: true,
      issuer: idp.issuerUrl,
      jwksKeyCount: 1,
    });

    // Public /auth/providers lists enabled provider ordered by `order`
    const pubRes = await request(apiBaseUrl).get('/auth/providers').expect(200);
    expect(pubRes.body).toEqual({
      localLoginPolicy: 'all',
      providers: [
        {
          id: providerId,
          type: 'oidc',
          name: 'Keycloak Corp',
          buttonLabel: 'Continue with Keycloak Corp',
          order: 1,
          loginPath: `/auth/oidc/${providerId}/login`,
        },
      ],
    });

    // 1st OIDC login: JIT-provisions Alice with SRE membership + UserInfo group merge + department attribute
    idp.setBehavior({
      sub: 'sub-alice-1',
      email: 'alice@example.com',
      emailVerified: true,
      name: 'Alice Vance',
      idTokenGroups: ['sre-ops'],
      userInfoGroups: ['devs'],
      extraClaims: { department: 'platform-eng' },
    });

    const ssoAgent = request.agent(apiBaseUrl);
    const cbRes = await performOidcLoginFlow(
      ssoAgent,
      providerId,
      '/dashboards/my-dash-1',
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toContain('/dashboards/my-dash-1');
    expect(idp.lastTokenAuthHeader()).toMatch(/^Basic /);

    const meRes = await ssoAgent.get('/me').expect(200);
    expect(meRes.body.email).toBe('alice@example.com');
    expect(meRes.body.hasPasswordAuth).toBe(false);
    expect(meRes.body.teams.map((t: any) => t.id).sort()).toEqual(
      [sreTeam._id, devTeam._id].sort(),
    );

    const aliceUser = await store.users.getByEmail('alice@example.com');
    expect(aliceUser?.attributes).toEqual({ department: 'platform-eng' });

    // Add a local membership to Alice in Admin? Better: create a 3rd team 'LocalOps' and give Alice a local membership!
    const localOpsTeam = await store.teams.create({
      name: 'LocalOps',
      roleIds: ['viewer'],
    });
    await store.memberships.add({
      teamId: localOpsTeam._id,
      userId: aliceUser!._id,
      roleIds: ['team-admin'],
      origin: 'local',
    });

    // Security -> Users exposes SSO identities and membership origins
    const secUsersRes = await adminAgent.get('/security/users').expect(200);
    const aliceApi = secUsersRes.body.data.find(
      (u: any) => u.email === 'alice@example.com',
    );
    expect(aliceApi.identities).toHaveLength(1);
    expect(aliceApi.identities[0]).toMatchObject({
      providerId,
      providerName: 'Keycloak Corp',
      subject: 'sub-alice-1',
    });

    // Rotate IdP JWKS key + switch client auth to `client_secret_post` via PATCH (hot reload without restart!)
    idp.rotateSigningKey();
    await adminAgent
      .patch(`/security/sso/providers/${providerId}`)
      .send({
        oidc: {
          clientAuthMethod: 'client_secret_post',
        },
      })
      .expect(200);

    // 2nd OIDC login: Alice's IdP groups drop `devs` -> `devTeam` SSO membership removed, `localOpsTeam` UNTOUCHED!
    idp.setBehavior({
      sub: 'sub-alice-1',
      email: 'alice@example.com',
      emailVerified: true,
      name: 'Alice Vance Updated',
      idTokenGroups: ['sre-ops'],
      userInfoGroups: [],
      extraClaims: { department: 'core-infra' },
    });

    const cbRes2 = await performOidcLoginFlow(
      ssoAgent,
      providerId,
      '//evil.example.com/phish', // Open-redirect attempt sanitized to /search!
    );
    expect(cbRes2.status).toBe(302);
    expect(cbRes2.headers.location).toContain('/search');
    expect(idp.lastTokenBody()?.get('client_secret')).toBe(
      'top-secret-client-value',
    );

    const aliceMembershipsAfter = await store.memberships.listByUser(
      aliceUser!._id,
    );
    expect(
      aliceMembershipsAfter.map(m => ({
        teamId: m.teamId,
        origin: m.origin,
      })),
    ).toEqual(
      expect.arrayContaining([
        { teamId: sreTeam._id, origin: `sso:${providerId}` },
        { teamId: localOpsTeam._id, origin: 'local' },
      ]),
    );
    expect(aliceMembershipsAfter.some(m => m.teamId === devTeam._id)).toBe(
      false,
    );

    // Test `private_key_jwt` client authentication without restart!
    await adminAgent
      .patch(`/security/sso/providers/${providerId}`)
      .send({
        oidc: {
          clientAuthMethod: 'private_key_jwt',
          privateKeyJwt: idp.clientPrivateKeyPem,
          privateKeyJwtKid: 'client-key-1',
          privateKeyJwtAlg: 'RS256',
        },
      })
      .expect(200);

    const cbRes3 = await performOidcLoginFlow(ssoAgent, providerId);
    expect(cbRes3.status).toBe(302);
    expect(idp.lastTokenBody()?.get('client_assertion_type')).toBe(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    );
    expect(idp.lastTokenBody()?.get('client_assertion')).toBeTruthy();

    // Test RP-initiated logout (`GET /logout` redirects to IdP `end_session_endpoint` with `id_token_hint`)
    const logoutRes = await ssoAgent.get('/logout').expect(302);
    expect(logoutRes.headers.location).toContain(`${idp.issuerUrl}/logout`);
    expect(logoutRes.headers.location).toContain('id_token_hint=');
    await ssoAgent.get('/me').expect(401);
  });

  it('enforces the full negative OIDC security suite and audits every denial', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const adminTeam = await store.teams.create({
      name: 'Admin',
      roleIds: ['superuser'],
    });
    const appTeam = await store.teams.create({
      name: 'AppTeam',
      roleIds: ['viewer'],
    });

    await store.users.register(
      {
        email: 'localuser@example.com',
        name: 'Existing Local',
        team: appTeam._id,
        roleIds: ['editor'],
      },
      'LocalSecret123!',
    );

    const provider = await store.authProviders.create({
      type: 'oidc',
      name: 'Strict OIDC',
      enabled: true,
      order: 0,
      jitProvisioning: true,
      linkByVerifiedEmail: false,
      trustUnverifiedEmail: false,
      allowedEmailDomains: ['example.com'],
      claimMapping: {
        subject: 'sub',
        email: 'email',
        emailVerified: 'email_verified',
        name: 'name',
        groups: 'groups',
        extraAttributes: {},
      },
      groupMappings: [
        {
          groupPattern: 'app-members',
          matchType: 'exact',
          teamId: appTeam._id,
          roleIds: ['viewer'],
        },
      ],
      defaultTeamId: null,
      defaultRoleIds: [],
      oidc: {
        issuerUrl: idp.issuerUrl,
        clientId: 'strict-client',
        clientAuthMethod: 'client_secret_basic',
        clientSecret: 'strict-secret',
        privateKeyJwtAlg: 'RS256',
        scopes: ['openid', 'profile', 'email'],
        fetchUserInfo: false,
        idTokenSigningAlgs: ['RS256'],
        rpInitiatedLogout: false,
      },
    });

    const agent = request.agent(apiBaseUrl);

    // 1. Unknown providerId -> ssoProviderNotFound
    const unknownRes = await agent
      .get('/auth/oidc/000000000000000000000099/login')
      .expect(302);
    expect(unknownRes.headers.location).toContain('err=ssoProviderNotFound');

    // 2. Bad state -> ssoInvalidState
    const badStateRes = await agent
      .get(`/auth/oidc/${provider._id}/callback?code=abc&state=forged_state`)
      .expect(302);
    expect(badStateRes.headers.location).toContain('err=ssoInvalidState');

    // 3. Replayed callback (`state` used twice) -> 2nd attempt rejected with ssoInvalidState!
    idp.setBehavior({
      sub: 'sub-replay-user',
      email: 'replay@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
    });
    const initReplay = await agent
      .get(`/auth/oidc/${provider._id}/login`)
      .expect(302);
    const idpReplay = await fetch(initReplay.headers.location, {
      redirect: 'manual',
    });
    const cbUrlReplay = new URL(idpReplay.headers.get('location')!);
    const firstCb = await agent
      .get(`${cbUrlReplay.pathname}${cbUrlReplay.search}`)
      .expect(302);
    expect(firstCb.headers.location).toContain('/search');

    const replayedCb = await request(apiBaseUrl)
      .get(`${cbUrlReplay.pathname}${cbUrlReplay.search}`)
      .expect(302);
    expect(replayedCb.headers.location).toContain('err=ssoInvalidState');

    // 4. Wrong nonce -> ssoFailed
    idp.setBehavior({
      sub: 'sub-bad-nonce',
      email: 'nonce@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
      overrideNonce: 'wrong-nonce-value',
    });
    const nonceRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(nonceRes.headers.location).toContain('err=ssoFailed');

    // 5. Wrong audience (`aud`) -> ssoFailed
    idp.setBehavior({
      sub: 'sub-bad-aud',
      email: 'aud@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
      overrideAud: 'some-other-client-id',
    });
    const audRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(audRes.headers.location).toContain('err=ssoFailed');

    // 6. Expired ID token (`exp` in the past) -> ssoFailed
    idp.setBehavior({
      sub: 'sub-expired',
      email: 'exp@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
      expOffsetSeconds: -600,
    });
    const expRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(expRes.headers.location).toContain('err=ssoFailed');

    // 7. `alg: "none"` unsigned JWT attack -> ssoFailed
    idp.setBehavior({
      sub: 'sub-algnone',
      email: 'algnone@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
      algNoneAttack: true,
    });
    const algNoneRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(algNoneRes.headers.location).toContain('err=ssoFailed');

    // 8. Unmapped groups (0 resulting teams) -> refused with ssoNoTeam & no user created!
    idp.setBehavior({
      sub: 'sub-unmapped',
      email: 'contractor@example.com',
      emailVerified: true,
      idTokenGroups: ['contractors-only'],
    });
    const unmappedRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(unmappedRes.headers.location).toContain('err=ssoNoTeam');
    expect(await store.users.getByEmail('contractor@example.com')).toBeNull();

    // 9. Existing user removed from all mapped groups -> stale SSO membership revoked AND login refused!
    idp.setBehavior({
      sub: 'sub-replay-user',
      email: 'replay@example.com',
      emailVerified: true,
      idTokenGroups: [],
    });
    const revokedRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(revokedRes.headers.location).toContain('err=ssoNoTeam');
    const replayUser = await store.users.getByEmail('replay@example.com');
    expect(await store.memberships.listByUser(replayUser!._id)).toHaveLength(0);

    // 10. Link-by-email OFF by default refuses matching local account email!
    idp.setBehavior({
      sub: 'sub-collide-local',
      email: 'localuser@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
    });
    const unlinkedRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(unlinkedRes.headers.location).toContain('err=ssoUnlinkedEmail');

    // Enable `linkByVerifiedEmail: true`: unverified email STILL refused, verified email links!
    await store.authProviders.update(provider._id, {
      linkByVerifiedEmail: true,
    });
    invalidateOidcProviderCache(provider._id);

    idp.setBehavior({
      sub: 'sub-collide-local',
      email: 'localuser@example.com',
      emailVerified: false,
      idTokenGroups: ['app-members'],
    });
    const unverifiedLinkRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(unverifiedLinkRes.headers.location).toContain(
      'err=ssoUnlinkedEmail',
    );
    const afterDenialProvider = await store.authProviders.getById(provider._id);
    expect(afterDenialProvider?.lastError).not.toBeNull();
    expect(afterDenialProvider?.lastError?.code).toBe(
      'email_already_exists_unlinked',
    );

    idp.setBehavior({
      sub: 'sub-collide-local',
      email: 'localuser@example.com',
      emailVerified: true,
      idTokenGroups: ['app-members'],
    });
    const linkedRes = await performOidcLoginFlow(
      request.agent(apiBaseUrl),
      provider._id,
    );
    expect(linkedRes.headers.location).toContain('/search');
    const afterRecoveryProvider = await store.authProviders.getById(
      provider._id,
    );
    expect(afterRecoveryProvider?.lastError).toBeNull();
    expect(afterRecoveryProvider?.lastSuccessAt).not.toBeNull();

    // 11. Disabled provider refused!
    await store.authProviders.update(provider._id, { enabled: false });
    invalidateOidcProviderCache(provider._id);
    const disabledProvRes = await request(apiBaseUrl)
      .get(`/auth/oidc/${provider._id}/login`)
      .expect(302);
    expect(disabledProvRes.headers.location).toContain(
      'err=ssoProviderNotFound',
    );

    // Verify denials recorded in audit_logs
    const auditPage = await store.auditLogs.query({
      outcome: 'deny',
      limit: 50,
      offset: 0,
    });
    expect(auditPage.data.length).toBeGreaterThanOrEqual(8);

    // 12. Decision D7: Superuser lockout protection (`CBT_LOCAL_LOGIN=superusers`)
    await store.users.register(
      {
        email: 'superuser@example.com',
        name: 'Emergency Root',
        team: adminTeam._id,
        isSuperuser: true,
      },
      'EmergencyPass123!',
    );
    process.env.CBT_LOCAL_LOGIN = 'superusers';

    // Non-superuser local login is blocked with passwordAuthNotAllowed
    const blockedLocalRes = await request(apiBaseUrl)
      .post('/login/password')
      .send({ email: 'localuser@example.com', password: 'LocalSecret123!' })
      .expect(303);
    expect(blockedLocalRes.headers.location).toContain(
      'err=passwordAuthNotAllowed',
    );

    // Superuser local login ALWAYS succeeds even when CBT_LOCAL_LOGIN=superusers and SSO is disabled/broken!
    const rootLoginAgent = request.agent(apiBaseUrl);
    const superLocalRes = await rootLoginAgent
      .post('/login/password')
      .send({
        email: 'superuser@example.com',
        password: 'EmergencyPass123!',
      })
      .expect(303);
    expect(superLocalRes.headers.location).not.toContain('err=');
    await rootLoginAgent.get('/me').expect(200);
  });

  it('supports private_key_jwt client authentication with PEM private key', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const sreTeam = await store.teams.create({
      name: 'Platform',
      roleIds: ['viewer'],
    });

    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const pemKey = privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();

    const pkProvider = await store.authProviders.create({
      type: 'oidc',
      name: 'PrivateKeyJWT OIDC',
      enabled: true,
      order: 0,
      jitProvisioning: true,
      linkByVerifiedEmail: false,
      trustUnverifiedEmail: false,
      allowedEmailDomains: [],
      claimMapping: {
        subject: 'sub',
        email: 'email',
        emailVerified: 'email_verified',
        name: 'name',
        groups: 'groups',
        extraAttributes: {},
      },
      groupMappings: [
        {
          matchType: 'exact',
          groupPattern: 'platform-team',
          teamId: sreTeam._id,
          roleIds: ['viewer'],
        },
      ],
      defaultTeamId: null,
      defaultRoleIds: ['viewer'],
      oidc: {
        issuerUrl: idp.issuerUrl,
        clientId: 'pk-jwt-client',
        clientAuthMethod: 'private_key_jwt',
        privateKeyJwt: pemKey,
        privateKeyJwtAlg: 'RS256',
        privateKeyJwtKid: 'client-key-1',
        scopes: ['openid', 'email', 'profile'],
        fetchUserInfo: false,
        idTokenSigningAlgs: ['RS256'],
        rpInitiatedLogout: false,
      },
    });

    idp.setBehavior({
      sub: 'sub-pkjwt-1',
      email: 'pkjwt@example.com',
      emailVerified: true,
      name: 'PKJWT User',
      idTokenGroups: ['platform-team'],
    });

    const agent = request.agent(apiBaseUrl);
    const cbRes = await performOidcLoginFlow(agent, pkProvider._id);
    expect(cbRes.headers.location).toContain('/search');

    const tokenBody = idp.lastTokenBody();
    expect(tokenBody?.get('client_assertion_type')).toBe(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    );
    const assertion = tokenBody?.get('client_assertion') ?? '';
    expect(assertion.split('.')).toHaveLength(3);
  });
});
