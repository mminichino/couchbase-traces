import http from 'node:http';
import { URL } from 'node:url';

import request from 'supertest';

import app from '@/api-app';
import { invalidateOidcProviderCache } from '@/auth/sso/oidcProvider';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

const KEYCLOAK_BASE_URL = process.env.CBT_KEYCLOAK_URL?.replace(/\/+$/, '');
const describeKeycloak = KEYCLOAK_BASE_URL ? describe : describe.skip;

/**
 * Extracts cookies from `Set-Cookie` headers into a simple `k=v` map.
 */
function mergeSetCookies(jar: Map<string, string>, headers: Headers): string {
  const rawList =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') ?? '').split(/,(?=\s*[^;=]+=[^;=]+)/);
  for (const cookieStr of rawList) {
    const firstPair = cookieStr.split(';')[0]?.trim();
    if (!firstPair) continue;
    const eqIdx = firstPair.indexOf('=');
    if (eqIdx > 0) {
      jar.set(firstPair.slice(0, eqIdx), firstPair.slice(eqIdx + 1));
    }
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

describeKeycloak(
  'Keycloak 26 live OIDC Authorization Code + PKCE integration',
  () => {
    let apiServer: http.Server;
    let apiBaseUrl: string;
    const savedFetch = global.fetch;
    const origAllowInternal = process.env.CBT_SSO_ALLOW_INTERNAL_IDP;

    beforeAll(async () => {
      const realFetch: unknown = Reflect.get(globalThis, 'realFetch');
      if (typeof realFetch === 'function') {
        Reflect.set(global, 'fetch', realFetch);
      }

      process.env.CBT_SSO_ALLOW_INTERNAL_IDP = 'true';
      const testKey = Buffer.from(
        'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        'hex',
      );
      registerTokenEncryptionProvider(
        createAesGcmProvider('kc-aes', () => testKey),
      );
      setActiveTokenEncryptionProvider('kc-aes');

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
      await new Promise<void>(resolve => apiServer.close(() => resolve()));
      if (origAllowInternal === undefined) {
        delete process.env.CBT_SSO_ALLOW_INTERNAL_IDP;
      } else {
        process.env.CBT_SSO_ALLOW_INTERNAL_IDP = origAllowInternal;
      }
    });

    it('authenticates against real Keycloak realm, verifies JWKS + PKCE + UserInfo, and reconciles groups', async () => {
      const store = createMemoryStore();
      setMetadataStoreForTests(store);
      invalidateOidcProviderCache();

      const sreTeam = await store.teams.create({
        name: 'SRE',
        roleIds: ['viewer'],
      });
      const devTeam = await store.teams.create({
        name: 'Developers',
        roleIds: ['viewer'],
      });

      const issuerUrl = `${KEYCLOAK_BASE_URL}/realms/cbt-test`;
      const provider = await store.authProviders.create({
        type: 'oidc',
        name: 'Keycloak SSO',
        enabled: true,
        order: 0,
        jitProvisioning: true,
        linkByVerifiedEmail: true,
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
            matchType: 'exact',
            groupPattern: 'sre-admins',
            teamId: sreTeam._id,
            roleIds: ['team-admin'],
          },
          {
            matchType: 'exact',
            groupPattern: 'dev-editors',
            teamId: devTeam._id,
            roleIds: ['editor'],
          },
        ],
        defaultTeamId: null,
        defaultRoleIds: ['viewer'],
        oidc: {
          issuerUrl,
          clientId: 'cbt-rp',
          clientAuthMethod: 'client_secret_basic',
          clientSecret: 'cbt-rp-secret',
          privateKeyJwtAlg: 'RS256',
          scopes: ['openid', 'email', 'profile'],
          fetchUserInfo: true,
          idTokenSigningAlgs: ['RS256'],
          rpInitiatedLogout: true,
        },
      });

      const cbtAgent = request.agent(apiBaseUrl);
      const loginInit = await cbtAgent
        .get(`/auth/oidc/${provider._id}/login?returnTo=/dashboards`)
        .expect(302);

      const authorizeUrl = loginInit.headers.location;
      expect(authorizeUrl).toContain(
        '/realms/cbt-test/protocol/openid-connect/auth',
      );
      expect(authorizeUrl).toContain('code_challenge_method=S256');

      // Step 1: GET Keycloak login page & capture session cookies + form action URL
      const kcCookieJar = new Map<string, string>();
      const kcPageRes = await fetch(authorizeUrl, { redirect: 'manual' });
      expect(kcPageRes.status).toBe(200);
      const cookieHeader = mergeSetCookies(kcCookieJar, kcPageRes.headers);
      const html = await kcPageRes.text();
      const actionMatch = html.match(/action="([^"]+)"/);
      expect(actionMatch).not.toBeNull();
      const formActionUrl = actionMatch![1].replace(/&amp;/g, '&');

      // Step 2: POST credentials to Keycloak login form
      const kcPostRes = await fetch(formActionUrl, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: cookieHeader,
        },
        body: new URLSearchParams({
          username: 'alice',
          password: 'AlicePass123!',
          credentialId: '',
        }).toString(),
      });
      expect(kcPostRes.status).toBe(302);
      const callbackLocation = kcPostRes.headers.get('location')!;
      expect(callbackLocation).toContain(`/auth/oidc/${provider._id}/callback`);

      // Step 3: Follow callback to Couchbase Traces API
      const cbUrl = new URL(callbackLocation);
      const cbRes = await cbtAgent
        .get(`${cbUrl.pathname}${cbUrl.search}`)
        .expect(302);
      expect(cbRes.headers.location).toContain('/dashboards');

      // Step 4: Verify authenticated session, JIT user, and group-mapped memberships
      const meRes = await cbtAgent.get('/me').expect(200);
      expect(meRes.body.email).toBe('alice@example.com');
      expect(meRes.body.name).toBe('Alice SRE');
      expect(meRes.body.hasPasswordAuth).toBe(false);
      expect(meRes.body.teams.map((t: { id: string }) => t.id).sort()).toEqual(
        [sreTeam._id, devTeam._id].sort(),
      );

      // Step 5: Verify RP-initiated logout redirects to Keycloak end_session_endpoint
      const logoutRes = await cbtAgent.get('/logout').expect(302);
      expect(logoutRes.headers.location).toContain(
        '/realms/cbt-test/protocol/openid-connect/logout',
      );
      expect(logoutRes.headers.location).toContain('id_token_hint=');
    });
  },
);
