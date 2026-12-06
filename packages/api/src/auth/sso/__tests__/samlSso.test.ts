import http from 'node:http';
import { URL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import request from 'supertest';

import app from '@/api-app';
import { refreshAllSamlProvidersMetadata } from '@/auth/sso/samlAdmin';
import { generateSamlSpKeyPair } from '@/auth/sso/samlCrypto';
import { parseSamlIdpMetadataXml } from '@/auth/sso/samlMetadata';
import { registerUser } from '@/controllers/user';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

import { type StartedMockOidcIdp, startMockOidcIdp } from './mockOidcIdp';
import {
  buildSignedRedirectLogoutRequestQuery,
  buildTestIdpMetadataXml,
  buildTestSamlResponseXml,
  createTestIdpCredentials,
} from './samlTestIdp';

function extractAuthnRequestId(authorizeLocation: string): {
  requestId: string;
  relayState: string;
} {
  const url = new URL(authorizeLocation);
  const samlReq = url.searchParams.get('SAMLRequest')!;
  const relayState = url.searchParams.get('RelayState') ?? '';
  const xml = inflateRawSync(Buffer.from(samlReq, 'base64')).toString('utf8');
  const idMatch = xml.match(/\bID="([^"]+)"/);
  if (!idMatch) {
    throw new Error(`Could not find ID in AuthnRequest XML: ${xml}`);
  }
  return { requestId: idMatch[1], relayState };
}

describe('Phase A10: SAML 2.0 SP, metadata, certificate rollover, encrypted assertions, SLO, and mixed teams', () => {
  let apiServer: http.Server;
  let apiBaseUrl: string;
  let metadataServer: http.Server;
  let metadataBaseUrl: string;
  let currentServedMetadataXml = '';
  let oidcIdp: StartedMockOidcIdp;

  const idpCreds = createTestIdpCredentials('Acme Corp SAML IdP');
  const idpRotatedCreds = createTestIdpCredentials('Acme Corp SAML IdP v2');
  const origAllowInternal = process.env.CBT_SSO_ALLOW_INTERNAL_IDP;
  const savedFetch = global.fetch;

  beforeAll(async () => {
    const realFetch: unknown = Reflect.get(globalThis, 'realFetch');
    if (typeof realFetch === 'function') {
      Reflect.set(global, 'fetch', realFetch);
    }
    const testKey = Buffer.from(
      '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
      'hex',
    );
    registerTokenEncryptionProvider(
      createAesGcmProvider('saml-aes', () => testKey),
    );
    setActiveTokenEncryptionProvider('saml-aes');

    oidcIdp = await startMockOidcIdp();

    metadataServer = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/samlmetadata+xml; charset=utf-8',
      });
      res.end(currentServedMetadataXml);
    });
    await new Promise<void>(resolve =>
      metadataServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const metaAddr = metadataServer.address();
    if (!metaAddr || typeof metaAddr === 'string') {
      throw new Error('Expected metadataServer port');
    }
    metadataBaseUrl = `http://127.0.0.1:${metaAddr.port}`;

    apiServer = http.createServer(app);
    await new Promise<void>(resolve =>
      apiServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const addr = apiServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected apiServer port');
    }
    apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    global.fetch = savedFetch;
    setActiveTokenEncryptionProvider('none');
    setMetadataStoreForTests(null);
    await oidcIdp.close();
    await new Promise<void>(resolve => metadataServer.close(() => resolve()));
    await new Promise<void>(resolve => apiServer.close(() => resolve()));
    if (origAllowInternal === undefined) {
      delete process.env.CBT_SSO_ALLOW_INTERNAL_IDP;
    } else {
      process.env.CBT_SSO_ALLOW_INTERNAL_IDP = origAllowInternal;
    }
  });

  beforeEach(() => {
    process.env.CBT_SSO_ALLOW_INTERNAL_IDP = 'true';
  });

  it('parses IdP metadata XML, refreshes metadata by URL, and advertises two active SP certs during rollover', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    currentServedMetadataXml = buildTestIdpMetadataXml({
      idpEntityId: 'urn:acme:idp',
      ssoUrl: 'https://idp.acme.example/sso',
      sloUrl: 'https://idp.acme.example/slo',
      certPems: [idpCreds.certificatePem],
    });

    const parsed = parseSamlIdpMetadataXml(currentServedMetadataXml);
    expect(parsed.idpEntityId).toBe('urn:acme:idp');
    expect(parsed.idpSsoUrl).toBe('https://idp.acme.example/sso');
    expect(parsed.idpSloUrl).toBe('https://idp.acme.example/slo');
    expect(parsed.idpCertificatesPem).toHaveLength(1);

    const spPrimary = generateSamlSpKeyPair({ commonName: 'SP Primary' });
    const spSecondary = generateSamlSpKeyPair({ commonName: 'SP Secondary' });

    const provider = await store.authProviders.create({
      type: 'saml',
      name: 'Acme SAML',
      enabled: true,
      order: 0,
      jitProvisioning: true,
      linkByVerifiedEmail: false,
      trustUnverifiedEmail: false,
      allowedEmailDomains: [],
      claimMapping: {
        subject: 'NameID',
        email: 'email',
        emailVerified: 'email_verified',
        name: 'displayName',
        groups: 'groups',
        extraAttributes: {},
      },
      groupMappings: [],
      defaultTeamId: null,
      defaultRoleIds: [],
      saml: {
        idpEntityId: parsed.idpEntityId,
        idpSsoUrl: parsed.idpSsoUrl,
        idpSloUrl: parsed.idpSloUrl,
        idpMetadataUrl: `${metadataBaseUrl}/metadata.xml`,
        idpCertificatesPem: parsed.idpCertificatesPem,
        spEntityId: 'urn:cbt:sp:acme',
        spSigningKeyPem: spPrimary.privateKeyPem,
        spSigningCertPem: spPrimary.certificatePem,
        spSecondarySigningKeyPem: spSecondary.privateKeyPem,
        spSecondarySigningCertPem: spSecondary.certificatePem,
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: false,
        signAuthnRequests: true,
        spEncryptionEnabled: true,
        allowSha1Signatures: false,
        sloEnabled: true,
        allowIdpInitiated: false,
        acceptedClockSkewMs: 60_000,
      },
    });

    const metaRes = await request(apiBaseUrl)
      .get(`/auth/saml/${provider._id}/metadata`)
      .expect(200);
    expect(metaRes.headers['content-type']).toContain(
      'application/samlmetadata+xml',
    );
    expect(metaRes.text).toContain('entityID="urn:cbt:sp:acme"');
    expect(metaRes.text).toContain('AuthnRequestsSigned="true"');
    expect(metaRes.text).toContain('SingleLogoutService');
    const certMatches = metaRes.text.match(/X509Certificate>/g) ?? [];
    // 2 signing descriptors (primary + secondary) + 1 encryption descriptor = 3 opening/closing pairs (6 occurrences)
    expect(certMatches.length).toBeGreaterThanOrEqual(6);

    // Rotate IdP cert on metadata server and run periodic refresh task
    currentServedMetadataXml = buildTestIdpMetadataXml({
      idpEntityId: 'urn:acme:idp',
      ssoUrl: 'https://idp.acme.example/sso-v2',
      sloUrl: 'https://idp.acme.example/slo-v2',
      certPems: [idpCreds.certificatePem, idpRotatedCreds.certificatePem],
    });

    const refreshSummary = await refreshAllSamlProvidersMetadata(store);
    expect(refreshSummary.refreshed).toEqual([provider._id]);
    expect(refreshSummary.errors).toEqual([]);

    const updated = await store.authProviders.getById(provider._id);
    expect(updated?.saml?.idpSsoUrl).toBe('https://idp.acme.example/sso-v2');
    expect(updated?.saml?.idpCertificatesPem).toHaveLength(2);
    expect(updated?.saml?.idpMetadataLastRefreshedAt).toBeTruthy();
  });

  it('completes SP-initiated login, decrypts assertions with both primary and secondary rollover keys, and supports SP + IdP SLO', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const engTeam = await store.teams.create({
      name: 'Engineering',
      roleIds: ['viewer'],
    });
    const spNew = generateSamlSpKeyPair({ commonName: 'SP New Key' });
    const spOld = generateSamlSpKeyPair({ commonName: 'SP Old Rollover Key' });

    const provider = await store.authProviders.create({
      type: 'saml',
      name: 'Encrypted SAML IdP',
      enabled: true,
      order: 0,
      jitProvisioning: true,
      linkByVerifiedEmail: false,
      trustUnverifiedEmail: false,
      allowedEmailDomains: ['example.com'],
      claimMapping: {
        subject: 'uid',
        email: 'email',
        emailVerified: 'email_verified',
        name: 'displayName',
        groups: 'groups',
        extraAttributes: { department: 'dept' },
      },
      groupMappings: [
        {
          matchType: 'exact',
          groupPattern: 'eng-*',
          teamId: engTeam._id,
          roleIds: ['viewer'],
        },
        {
          matchType: 'glob',
          groupPattern: 'eng-*',
          teamId: engTeam._id,
          roleIds: ['editor'],
        },
      ],
      defaultTeamId: null,
      defaultRoleIds: [],
      saml: {
        idpEntityId: 'urn:idp:encrypted',
        idpSsoUrl: 'https://idp.example.com/saml/sso',
        idpSloUrl: 'https://idp.example.com/saml/slo',
        idpCertificatesPem: [idpCreds.certificatePem],
        spEntityId: 'urn:cbt:sp:encrypted',
        spSigningKeyPem: spNew.privateKeyPem,
        spSigningCertPem: spNew.certificatePem,
        spSecondarySigningKeyPem: spOld.privateKeyPem,
        spSecondarySigningCertPem: spOld.certificatePem,
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: true,
        signAuthnRequests: true,
        spEncryptionEnabled: true,
        allowSha1Signatures: false,
        sloEnabled: true,
        allowIdpInitiated: false,
        acceptedClockSkewMs: 60_000,
      },
    });

    const acsUrl = `${apiBaseUrl}/auth/saml/${provider._id}/acs`;
    const sloUrl = `${apiBaseUrl}/auth/saml/${provider._id}/slo`;
    const agent = request.agent(apiBaseUrl);

    // 1. Initiate SP login (signed AuthnRequest) and encrypt assertion with OLD secondary SP certificate (rollover!)
    const initRes = await agent
      .get(`/auth/saml/${provider._id}/login?returnTo=/dashboards`)
      .expect(302);
    expect(initRes.headers.location).toContain('Signature=');
    const { requestId, relayState } = extractAuthnRequestId(
      initRes.headers.location,
    );

    const encryptedWithSecondaryXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:idp:encrypted',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:encrypted',
      acsUrl,
      inResponseTo: requestId,
      nameId: 'alice@example.com',
      sessionIndex: 'sess-rollover-1',
      signAssertion: true,
      signResponse: true,
      encryptAssertionWithCertPem: spOld.certificatePem,
      attributes: {
        uid: 'emp-42',
        email: 'alice@example.com',
        displayName: 'Alice SAML',
        groups: ['eng-platform'],
        dept: 'observability',
      },
    });

    const acsRes = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(encryptedWithSecondaryXml, 'utf8').toString(
          'base64',
        ),
        RelayState: relayState,
      })
      .expect(302);
    expect(acsRes.headers.location).toContain('/dashboards');

    const meRes = await agent.get('/me').expect(200);
    expect(meRes.body.email).toBe('alice@example.com');
    expect(meRes.body.name).toBe('Alice SAML');
    expect(meRes.body.teams.map((t: { id: string }) => t.id)).toEqual([
      engTeam._id,
    ]);

    // Verify custom attribute `uid` was used as identity subject
    const boundIdentity = await store.identities.get(provider._id, 'emp-42');
    expect(boundIdentity?.userId).toBe(meRes.body.id);

    // 2. SP-initiated Single Logout redirects to IdP SLO URL with SAMLRequest
    const spLogoutRes = await agent.get('/logout').expect(302);
    expect(spLogoutRes.headers.location).toContain(
      'https://idp.example.com/saml/slo',
    );
    expect(spLogoutRes.headers.location).toContain('SAMLRequest=');
    await agent.get('/me').expect(401);

    // 3. Log back in (encrypted with NEW primary SP certificate) and exercise IdP-initiated Single Logout
    const init2 = await agent
      .get(`/auth/saml/${provider._id}/login`)
      .expect(302);
    const req2 = extractAuthnRequestId(init2.headers.location);
    const encryptedWithPrimaryXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:idp:encrypted',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:encrypted',
      acsUrl,
      inResponseTo: req2.requestId,
      nameId: 'alice@example.com',
      sessionIndex: 'sess-primary-2',
      signAssertion: true,
      signResponse: true,
      encryptAssertionWithCertPem: spNew.certificatePem,
      attributes: {
        uid: 'emp-42',
        email: 'alice@example.com',
        displayName: 'Alice SAML',
        groups: ['eng-platform'],
      },
    });
    await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(encryptedWithPrimaryXml, 'utf8').toString(
          'base64',
        ),
        RelayState: req2.relayState,
      })
      .expect(302);
    await agent.get('/me').expect(200);

    const idpLogoutQuery = buildSignedRedirectLogoutRequestQuery({
      idpEntityId: 'urn:idp:encrypted',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      sloDestinationUrl: sloUrl,
      nameId: 'alice@example.com',
      sessionIndex: 'sess-primary-2',
      relayState: 'idp-logout-state',
    });
    const idpSloRes = await agent
      .get(`/auth/saml/${provider._id}/slo?${idpLogoutQuery}`)
      .expect(302);
    expect(idpSloRes.headers.location).toContain(
      'https://idp.example.com/saml/slo',
    );
    expect(idpSloRes.headers.location).toContain('SAMLResponse=');
    await agent.get('/me').expect(401);
  });

  it('supports IdP-initiated login when enabled and coexists with OIDC and local users in one team', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const sharedTeam = await store.teams.create({
      name: 'Unified Platform',
      roleIds: ['viewer'],
    });

    // 1) Local user in sharedTeam
    const localUser = await registerUser(
      {
        email: 'local@example.com',
        name: 'Local Engineer',
        team: sharedTeam._id,
        isSuperuser: false,
      },
      'LocalPassword123!',
    );

    // 2) OIDC provider + user in sharedTeam
    const oidcProvider = await store.authProviders.create({
      type: 'oidc',
      name: 'Mock OIDC',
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
      groupMappings: [],
      defaultTeamId: sharedTeam._id,
      defaultRoleIds: ['editor'],
      oidc: {
        issuerUrl: oidcIdp.issuerUrl,
        clientId: 'cbt-rp',
        clientAuthMethod: 'client_secret_basic',
        clientSecret: 'cbt-rp-secret',
        privateKeyJwtAlg: 'RS256',
        scopes: ['openid', 'email', 'profile'],
        fetchUserInfo: true,
        idTokenSigningAlgs: ['RS256'],
        rpInitiatedLogout: false,
      },
    });
    oidcIdp.setBehavior({
      sub: 'oidc-u1',
      email: 'oidc@example.com',
      emailVerified: true,
      name: 'OIDC Engineer',
      idTokenGroups: [],
    });
    const oidcAgent = request.agent(apiBaseUrl);
    const oidcInit = await oidcAgent
      .get(`/auth/oidc/${oidcProvider._id}/login`)
      .expect(302);
    const oidcIdpRes = await fetch(oidcInit.headers.location, {
      redirect: 'manual',
    });
    const oidcCbUrl = new URL(oidcIdpRes.headers.get('location')!);
    await oidcAgent.get(`${oidcCbUrl.pathname}${oidcCbUrl.search}`).expect(302);

    // 3) SAML provider (IdP-initiated enabled with defaultRelayState) + user in sharedTeam
    const samlProvider = await store.authProviders.create({
      type: 'saml',
      name: 'IdP-Initiated SAML',
      enabled: true,
      order: 1,
      jitProvisioning: true,
      linkByVerifiedEmail: false,
      trustUnverifiedEmail: false,
      allowedEmailDomains: [],
      claimMapping: {
        subject: 'NameID',
        email: 'email',
        emailVerified: 'email_verified',
        name: 'displayName',
        groups: 'groups',
        extraAttributes: {},
      },
      groupMappings: [],
      defaultTeamId: sharedTeam._id,
      defaultRoleIds: ['viewer'],
      saml: {
        idpEntityId: 'urn:idp:unsolicited',
        idpSsoUrl: 'https://idp.example.com/sso',
        idpCertificatesPem: [idpCreds.certificatePem],
        spEntityId: 'urn:cbt:sp:unsolicited',
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: false,
        signAuthnRequests: false,
        spEncryptionEnabled: false,
        allowSha1Signatures: false,
        sloEnabled: false,
        allowIdpInitiated: true,
        defaultRelayState: '/alerts',
        acceptedClockSkewMs: 60_000,
      },
    });

    const acsUrl = `${apiBaseUrl}/auth/saml/${samlProvider._id}/acs`;
    const unsolicitedXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:idp:unsolicited',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:unsolicited',
      acsUrl,
      inResponseTo: null,
      nameId: 'saml@example.com',
      signAssertion: true,
      attributes: {
        email: 'saml@example.com',
        displayName: 'SAML Engineer',
      },
    });

    const samlAgent = request.agent(apiBaseUrl);
    const samlRes = await samlAgent
      .post(`/auth/saml/${samlProvider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(unsolicitedXml, 'utf8').toString('base64'),
      })
      .expect(302);
    expect(samlRes.headers.location).toContain('/alerts');

    // Verify all 3 users (local, OIDC, SAML) belong to sharedTeam with distinct origins
    const teamMembers = await store.memberships.listByTeam(sharedTeam._id);
    expect(teamMembers).toHaveLength(3);
    const originsByUser = new Map(teamMembers.map(m => [m.userId, m.origin]));
    expect(originsByUser.get(localUser._id)).toBe('local');
    expect([...originsByUser.values()].sort()).toEqual(
      ['local', `sso:${oidcProvider._id}`, `sso:${samlProvider._id}`].sort(),
    );
  });
});
