import http from 'node:http';

import request from 'supertest';

import app from '@/api-app';
import { fetchAndParseSamlIdpMetadataUrl } from '@/auth/sso/samlMetadata';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

const KEYCLOAK_BASE_URL = process.env.CBT_KEYCLOAK_URL?.replace(/\/+$/, '');
const describeKeycloak = KEYCLOAK_BASE_URL ? describe : describe.skip;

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

function extractHiddenInput(
  html: string,
  fieldName: 'SAMLResponse' | 'RelayState',
): string | null {
  const regex =
    fieldName === 'SAMLResponse'
      ? /<input[^>]*name=["']SAMLResponse["'][^>]*value=["']([^"']*)["']/i
      : /<input[^>]*name=["']RelayState["'][^>]*value=["']([^"']*)["']/i;
  const altRegex =
    fieldName === 'SAMLResponse'
      ? /<input[^>]*value=["']([^"']*)["'][^>]*name=["']SAMLResponse["']/i
      : /<input[^>]*value=["']([^"']*)["'][^>]*name=["']RelayState["']/i;
  const m = html.match(regex) ?? html.match(altRegex);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&#x3d;/gi, '=') : null;
}

describeKeycloak(
  'Keycloak 26 live SAML 2.0 SP-initiated login, metadata import, group mapping, and SLO',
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
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        'hex',
      );
      registerTokenEncryptionProvider(
        createAesGcmProvider('kc-saml-aes', () => testKey),
      );
      setActiveTokenEncryptionProvider('kc-saml-aes');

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

    it('imports Keycloak SAML descriptor XML, authenticates via HTTP-Redirect/HTTP-POST, reconciles groups, and initiates SLO', async () => {
      const store = createMemoryStore();
      setMetadataStoreForTests(store);

      const sreTeam = await store.teams.create({
        name: 'SRE',
        roleIds: ['viewer'],
      });
      const devTeam = await store.teams.create({
        name: 'Developers',
        roleIds: ['viewer'],
      });

      const descriptorUrl = `${KEYCLOAK_BASE_URL}/realms/cbt-test/protocol/saml/descriptor`;
      const parsedMeta = await fetchAndParseSamlIdpMetadataUrl(descriptorUrl);
      expect(parsedMeta.idpEntityId).toContain('/realms/cbt-test');
      expect(parsedMeta.idpSsoUrl).toContain('/realms/cbt-test/protocol/saml');
      expect(parsedMeta.idpCertificatesPem.length).toBeGreaterThanOrEqual(1);

      const provider = await store.authProviders.create({
        type: 'saml',
        name: 'Keycloak SAML',
        enabled: true,
        order: 0,
        jitProvisioning: true,
        linkByVerifiedEmail: true,
        trustUnverifiedEmail: false,
        allowedEmailDomains: ['example.com'],
        claimMapping: {
          subject: 'NameID',
          email: 'email',
          emailVerified: 'email_verified',
          name: 'displayName',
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
        saml: {
          idpEntityId: parsedMeta.idpEntityId,
          idpSsoUrl: parsedMeta.idpSsoUrl,
          idpSloUrl: parsedMeta.idpSloUrl ?? parsedMeta.idpSsoUrl,
          idpMetadataUrl: descriptorUrl,
          idpCertificatesPem: parsedMeta.idpCertificatesPem,
          spEntityId: 'urn:cbt:sp:keycloak',
          nameIdFormat:
            'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
          wantAssertionsSigned: true,
          wantAuthnResponseSigned: true,
          signAuthnRequests: false,
          spEncryptionEnabled: false,
          allowSha1Signatures: false,
          sloEnabled: true,
          allowIdpInitiated: false,
          acceptedClockSkewMs: 60_000,
        },
      });

      // Verify SP metadata XML endpoint renders valid XML
      const spMetaRes = await request(apiBaseUrl)
        .get(`/auth/saml/${provider._id}/metadata`)
        .expect(200);
      expect(spMetaRes.text).toContain('entityID="urn:cbt:sp:keycloak"');

      // Step 1: Initiate SAML login from Couchbase Traces SP
      const cbtAgent = request.agent(apiBaseUrl);
      const loginInit = await cbtAgent
        .get(`/auth/saml/${provider._id}/login?returnTo=/dashboards`)
        .expect(302);
      const samlRedirectUrl = loginInit.headers.location;
      expect(samlRedirectUrl).toContain('/realms/cbt-test/protocol/saml');
      expect(samlRedirectUrl).toContain('SAMLRequest=');

      // Step 2: Follow AuthnRequest to Keycloak login page
      const kcCookieJar = new Map<string, string>();
      const kcPageRes = await fetch(samlRedirectUrl, { redirect: 'manual' });
      expect(kcPageRes.status).toBe(200);
      const cookieHeader = mergeSetCookies(kcCookieJar, kcPageRes.headers);
      const loginHtml = await kcPageRes.text();
      const actionMatch = loginHtml.match(/action="([^"]+)"/);
      expect(actionMatch).not.toBeNull();
      const formActionUrl = actionMatch![1].replace(/&amp;/g, '&');

      // Step 3: Submit Alice credentials to Keycloak -> receive SAML HTTP-POST binding HTML form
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
      expect(kcPostRes.status).toBe(200);
      const samlPostHtml = await kcPostRes.text();
      const samlResponseB64 = extractHiddenInput(samlPostHtml, 'SAMLResponse');
      const relayState = extractHiddenInput(samlPostHtml, 'RelayState');
      expect(samlResponseB64).toBeTruthy();

      // Step 4: Submit SAMLResponse to Couchbase Traces ACS endpoint
      const acsRes = await cbtAgent
        .post(`/auth/saml/${provider._id}/acs`)
        .type('form')
        .send({
          SAMLResponse: samlResponseB64!,
          ...(relayState ? { RelayState: relayState } : {}),
        })
        .expect(302);
      expect(acsRes.headers.location).toContain('/dashboards');

      // Step 5: Verify JIT-provisioned user + group-mapped teams
      const meRes = await cbtAgent.get('/me').expect(200);
      expect(meRes.body.email).toBe('alice@example.com');
      expect(meRes.body.name).toBe('Alice');
      expect(meRes.body.hasPasswordAuth).toBe(false);
      expect(meRes.body.teams.map((t: { id: string }) => t.id).sort()).toEqual(
        [sreTeam._id, devTeam._id].sort(),
      );

      // Step 6: Verify replay of the exact same Keycloak SAMLResponse is rejected
      const replayAgent = request.agent(apiBaseUrl);
      const replayRes = await replayAgent
        .post(`/auth/saml/${provider._id}/acs`)
        .type('form')
        .send({
          SAMLResponse: samlResponseB64!,
          ...(relayState ? { RelayState: relayState } : {}),
        })
        .expect(302);
      expect(replayRes.headers.location).toContain('/login?err=sso');
      await replayAgent.get('/me').expect(401);

      // Step 7: Verify SP-initiated Single Logout redirects to Keycloak SAML endpoint
      const logoutRes = await cbtAgent.get('/logout').expect(302);
      expect(logoutRes.headers.location).toContain(
        '/realms/cbt-test/protocol/saml',
      );
      expect(logoutRes.headers.location).toContain('SAMLRequest=');
    });
  },
);
