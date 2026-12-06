import http from 'node:http';

import request from 'supertest';

import app from '@/api-app';
import { generateSamlSpKeyPair } from '@/auth/sso/samlCrypto';
import { registerUser } from '@/controllers/user';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

import {
  buildTestIdpMetadataXml,
  buildTestSamlResponseXml,
  createTestIdpCredentials,
} from './samlTestIdp';

describe('Phase A10: SAML admin endpoints and encrypted SHA-1 inner-assertion rejection', () => {
  let apiServer: http.Server;
  let apiBaseUrl: string;
  let metaServer: http.Server;
  let metaUrl: string;
  const idpCreds = createTestIdpCredentials('Admin Route IdP');
  const origAllowInternal = process.env.CBT_SSO_ALLOW_INTERNAL_IDP;
  const savedFetch = global.fetch;

  beforeAll(async () => {
    const realFetch: unknown = Reflect.get(globalThis, 'realFetch');
    if (typeof realFetch === 'function') {
      Reflect.set(global, 'fetch', realFetch);
    }
    const testKey = Buffer.from(
      '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
      'hex',
    );
    registerTokenEncryptionProvider(
      createAesGcmProvider('saml-admin-aes', () => testKey),
    );
    setActiveTokenEncryptionProvider('saml-admin-aes');

    const metadataXml = buildTestIdpMetadataXml({
      idpEntityId: 'urn:admin-test:idp',
      ssoUrl: 'https://idp.admin.example/sso',
      sloUrl: 'https://idp.admin.example/slo',
      certPems: [idpCreds.certificatePem],
    });
    metaServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(metadataXml);
    });
    await new Promise<void>(resolve =>
      metaServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const mAddr = metaServer.address();
    if (!mAddr || typeof mAddr === 'string') throw new Error('No meta port');
    metaUrl = `http://127.0.0.1:${mAddr.port}/metadata.xml`;

    apiServer = http.createServer(app);
    await new Promise<void>(resolve =>
      apiServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const addr = apiServer.address();
    if (!addr || typeof addr === 'string') throw new Error('No api port');
    apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    global.fetch = savedFetch;
    setActiveTokenEncryptionProvider('none');
    setMetadataStoreForTests(null);
    await new Promise<void>(resolve => metaServer.close(() => resolve()));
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

  it('exercises generate-keypair, parse-metadata (XML & URL), CRUD, test, and refresh-metadata via HTTP', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);
    const team = await store.teams.create({
      name: 'Org Admins',
      roleIds: ['team-admin'],
    });
    await registerUser(
      {
        email: 'root@example.com',
        name: 'Root Admin',
        team: team._id,
        isSuperuser: true,
      },
      'SuperPassword123!',
    );

    const adminAgent = request.agent(apiBaseUrl);
    await adminAgent
      .post('/login/password')
      .type('form')
      .send({ email: 'root@example.com', password: 'SuperPassword123!' })
      .expect(303);

    // 1. Generate SP keypair
    const kpRes = await adminAgent
      .post('/security/sso/saml/generate-keypair')
      .send({ commonName: 'CBT Enterprise SP', validityDays: 730 })
      .expect(200);
    const kp = kpRes.body.data;
    expect(kp.privateKeyPem).toContain('BEGIN PRIVATE KEY');
    expect(kp.certificatePem).toContain('BEGIN CERTIFICATE');
    expect(kp.fingerprintSha256).toHaveLength(95);
    expect(kp.fingerprintSha256.split(':')).toHaveLength(32);

    // 2. Parse metadata by URL
    const parsedRes = await adminAgent
      .post('/security/sso/saml/parse-metadata')
      .send({ metadataUrl: metaUrl })
      .expect(200);
    const parsed = parsedRes.body.data;
    expect(parsed.idpEntityId).toBe('urn:admin-test:idp');
    expect(parsed.idpSsoUrl).toBe('https://idp.admin.example/sso');

    // 3. Create SAML provider via admin REST endpoint
    const createRes = await adminAgent
      .post('/security/sso/providers')
      .send({
        type: 'saml',
        name: 'Enterprise SAML',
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
          name: 'name',
          groups: 'groups',
          extraAttributes: {},
        },
        groupMappings: [],
        defaultTeamId: team._id,
        defaultRoleIds: ['viewer'],
        saml: {
          idpEntityId: parsed.idpEntityId,
          idpSsoUrl: parsed.idpSsoUrl,
          idpSloUrl: parsed.idpSloUrl,
          idpMetadataUrl: metaUrl,
          idpCertificatesPem: parsed.idpCertificatesPem,
          spEntityId: 'urn:cbt:sp:enterprise',
          spSigningKeyPem: kp.privateKeyPem,
          spSigningCertPem: kp.certificatePem,
          nameIdFormat:
            'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
          wantAssertionsSigned: true,
          wantAuthnResponseSigned: false,
          signAuthnRequests: true,
          spEncryptionEnabled: true,
          allowSha1Signatures: false,
          sloEnabled: true,
          allowIdpInitiated: true,
          defaultRelayState: '/search',
          acceptedClockSkewMs: 60_000,
        },
      })
      .expect(201);

    const createdProvider = createRes.body.data ?? createRes.body.provider;
    const createdId = String(createdProvider.id);
    expect(createdProvider.saml.hasSpSigningKey).toBe(true);
    expect(createdProvider.saml.spSigningKeyPem).toBeUndefined();

    // 4. Test provider health check
    const testRes = await adminAgent
      .post(`/security/sso/providers/${createdId}/test`)
      .expect(200);
    const testData = testRes.body.data ?? testRes.body;
    expect(testData.ok).toBe(true);
    expect(testData.idpCertCount).toBe(1);

    // 5. Refresh metadata endpoint
    const refreshRes = await adminAgent
      .post(`/security/sso/providers/${createdId}/refresh-metadata`)
      .expect(200);
    expect(refreshRes.body.data.saml.idpMetadataLastRefreshedAt).toBeTruthy();

    // 6. Reject an EncryptedAssertion whose inner decrypted Assertion used SHA-1 signature
    const spKey = generateSamlSpKeyPair({ commonName: 'Inner SHA1 Check' });
    await adminAgent
      .patch(`/security/sso/providers/${createdId}`)
      .send({
        saml: {
          spSigningKeyPem: spKey.privateKeyPem,
          spSigningCertPem: spKey.certificatePem,
        },
      })
      .expect(200);

    const encryptedInnerSha1Xml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:admin-test:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:enterprise',
      acsUrl: `${apiBaseUrl}/auth/saml/${createdId}/acs`,
      useSha1: true,
      signAssertion: true,
      encryptAssertionWithCertPem: spKey.certificatePem,
      attributes: { email: 'attacker@example.com' },
    });

    const userAgent = request.agent(apiBaseUrl);
    const acsRes = await userAgent
      .post(`/auth/saml/${createdId}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(encryptedInnerSha1Xml, 'utf8').toString(
          'base64',
        ),
      })
      .expect(302);
    expect(acsRes.headers.location).toContain('/login?err=sso');
    await userAgent.get('/me').expect(401);
  });
});
