import http from 'node:http';
import { URL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import request from 'supertest';

import app from '@/api-app';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import type { MetadataStore } from '@/metadata/types';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

import {
  buildAssertionXml,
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
    throw new Error(`Missing ID in AuthnRequest: ${xml}`);
  }
  return { requestId: idMatch[1], relayState };
}

describe('Phase A10: SAML 2.0 negative security fixture suite', () => {
  let apiServer: http.Server;
  let apiBaseUrl: string;
  const idpCreds = createTestIdpCredentials('Negative Suite IdP');
  const attackerCreds = createTestIdpCredentials('Attacker Rogue IdP');
  const origAllowInternal = process.env.CBT_SSO_ALLOW_INTERNAL_IDP;

  beforeAll(async () => {
    const testKey = Buffer.from(
      'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899',
      'hex',
    );
    registerTokenEncryptionProvider(
      createAesGcmProvider('saml-neg-aes', () => testKey),
    );
    setActiveTokenEncryptionProvider('saml-neg-aes');

    apiServer = http.createServer(app);
    await new Promise<void>(resolve =>
      apiServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const addr = apiServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP port');
    }
    apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    setActiveTokenEncryptionProvider('none');
    setMetadataStoreForTests(null);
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

  async function setupSamlEnv(opts?: {
    wantAuthnResponseSigned?: boolean;
    allowIdpInitiated?: boolean;
  }) {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);
    const team = await store.teams.create({
      name: 'Security Team',
      roleIds: ['viewer'],
    });
    const provider = await store.authProviders.create({
      type: 'saml',
      name: 'Corp SAML',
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
      defaultTeamId: team._id,
      defaultRoleIds: ['viewer'],
      saml: {
        idpEntityId: 'urn:corp:idp',
        idpSsoUrl: 'https://idp.corp.example/sso',
        idpCertificatesPem: [idpCreds.certificatePem],
        spEntityId: 'urn:cbt:sp:corp',
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: opts?.wantAuthnResponseSigned ?? false,
        signAuthnRequests: false,
        spEncryptionEnabled: false,
        allowSha1Signatures: false,
        sloEnabled: false,
        allowIdpInitiated: opts?.allowIdpInitiated ?? false,
        ...(opts?.allowIdpInitiated ? { defaultRelayState: '/search' } : {}),
        acceptedClockSkewMs: 60_000,
      },
    });
    const acsUrl = `${apiBaseUrl}/auth/saml/${provider._id}/acs`;
    return { store, provider, acsUrl };
  }

  async function assertDeniedAndAudited(
    store: MetadataStore,
    agent: ReturnType<typeof request.agent>,
    acsRes: request.Response,
    expectedReasonPattern: RegExp,
  ) {
    expect(acsRes.status).toBe(302);
    expect(acsRes.headers.location).toMatch(/\/login\?err=sso/);
    await agent.get('/me').expect(401);

    const audits = await store.auditLogs.query({
      action: 'sso.login.denied',
      limit: 5,
      offset: 0,
    });
    expect(audits.data.length).toBeGreaterThanOrEqual(1);
    const latest = audits.data[0];
    expect(latest.outcome).toBe('deny');
    expect(String(latest.details?.reason ?? '')).toMatch(expectedReasonPattern);
  }

  it('refuses and audits unsigned response and unsigned assertion', async () => {
    const { store, provider, acsUrl } = await setupSamlEnv();
    const agent = request.agent(apiBaseUrl);
    const init = await agent
      .get(`/auth/saml/${provider._id}/login`)
      .expect(302);
    const { requestId, relayState } = extractAuthnRequestId(
      init.headers.location,
    );

    const xml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      inResponseTo: requestId,
      signAssertion: false,
      signResponse: false,
      attributes: { email: 'victim@example.com' },
    });

    const res = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(xml, 'utf8').toString('base64'),
        RelayState: relayState,
      });

    await assertDeniedAndAudited(store, agent, res, /signature/i);
  });

  it('refuses and audits unsigned outer response when wantAuthnResponseSigned is true', async () => {
    const { store, provider, acsUrl } = await setupSamlEnv({
      wantAuthnResponseSigned: true,
    });
    const agent = request.agent(apiBaseUrl);
    const init = await agent
      .get(`/auth/saml/${provider._id}/login`)
      .expect(302);
    const { requestId, relayState } = extractAuthnRequestId(
      init.headers.location,
    );

    const xml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      inResponseTo: requestId,
      signAssertion: true,
      signResponse: false,
      attributes: { email: 'victim@example.com' },
    });

    const res = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(xml, 'utf8').toString('base64'),
        RelayState: relayState,
      });

    await assertDeniedAndAudited(store, agent, res, /signature/i);
  });

  it('refuses and audits assertions signed by an untrusted key or tampered after signing', async () => {
    const { store, provider, acsUrl } = await setupSamlEnv();
    const agent = request.agent(apiBaseUrl);
    const init = await agent
      .get(`/auth/saml/${provider._id}/login`)
      .expect(302);
    const { requestId, relayState } = extractAuthnRequestId(
      init.headers.location,
    );

    const validXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      inResponseTo: requestId,
      nameId: 'user@example.com',
      signAssertion: true,
      attributes: { email: 'user@example.com' },
    });
    const tamperedXml = validXml.replace(
      /user@example\.com/g,
      'superuser@example.com',
    );

    const res = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(tamperedXml, 'utf8').toString('base64'),
        RelayState: relayState,
      });
    await assertDeniedAndAudited(store, agent, res, /signature/i);

    // Also test rogue IdP signing key
    const init2 = await agent
      .get(`/auth/saml/${provider._id}/login`)
      .expect(302);
    const req2 = extractAuthnRequestId(init2.headers.location);
    const rogueXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: attackerCreds.privateKeyPem,
      idpCertPem: attackerCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      inResponseTo: req2.requestId,
      signAssertion: true,
      attributes: { email: 'admin@example.com' },
    });
    const res2 = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(rogueXml, 'utf8').toString('base64'),
        RelayState: req2.relayState,
      });
    await assertDeniedAndAudited(store, agent, res2, /signature/i);
  });

  it('refuses and audits XML Signature Wrapping (XSW) variants (duplicate/wrapped evil assertions)', async () => {
    const { store, provider, acsUrl } = await setupSamlEnv({
      allowIdpInitiated: true,
    });
    const agent = request.agent(apiBaseUrl);

    const legitSigned = buildAssertionXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      nameId: 'lowpriv@example.com',
      signAssertion: true,
      attributes: { email: 'lowpriv@example.com' },
    });
    const evilUnsigned = buildAssertionXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      nameId: 'admin@example.com',
      signAssertion: false,
      attributes: { email: 'admin@example.com' },
    });

    // XSW Variant A: Evil unsigned assertion injected before signed assertion
    const xswSiblingXml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_xsw1" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${acsUrl}"><saml:Issuer>urn:corp:idp</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${evilUnsigned.xml}${legitSigned.xml}</samlp:Response>`;

    const resSibling = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(xswSiblingXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(store, agent, resSibling, /signature/i);

    // XSW Variant B: Legitimate signed assertion relocated inside an Extensions element while evil assertion sits at Response/Assertion
    const xswWrappedXml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_xsw2" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${acsUrl}"><saml:Issuer>urn:corp:idp</saml:Issuer><samlp:Extensions>${legitSigned.xml}</samlp:Extensions><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${evilUnsigned.xml}</samlp:Response>`;

    const resWrapped = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(xswWrappedXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(store, agent, resWrapped, /signature/i);
  });

  it('refuses and audits wrong Audience, wrong Recipient, and wrong Destination', async () => {
    const { store, provider, acsUrl } = await setupSamlEnv({
      allowIdpInitiated: true,
    });
    const agent = request.agent(apiBaseUrl);

    // 1. Wrong Audience
    const wrongAudXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      audience: 'urn:other-sp:evil',
      acsUrl,
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const resAud = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(wrongAudXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(store, agent, resAud, /invalid_audience/i);

    // 2. Wrong Recipient
    const wrongRecipXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      recipient: 'https://other-sp.example.com/saml/acs',
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const resRecip = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(wrongRecipXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(store, agent, resRecip, /invalid_recipient/i);

    // 3. Wrong Destination
    const wrongDestXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      destination: 'https://other-sp.example.com/saml/acs',
      signAssertion: true,
      signResponse: true,
      attributes: { email: 'alice@example.com' },
    });
    const resDest = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(wrongDestXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(store, agent, resDest, /invalid_destination/i);
  });

  it('refuses and audits expired NotOnOrAfter and future NotBefore beyond clock skew', async () => {
    const { store, provider, acsUrl } = await setupSamlEnv({
      allowIdpInitiated: true,
    });
    const agent = request.agent(apiBaseUrl);
    const now = Date.now();

    // Expired 5 minutes ago (> 60s skew)
    const expiredXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      notBefore: new Date(now - 10 * 60_000),
      notOnOrAfter: new Date(now - 5 * 60_000),
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const resExp = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(expiredXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(store, agent, resExp, /assertion_expired/i);

    // NotBefore 5 minutes in the future (> 60s skew)
    const futureXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      notBefore: new Date(now + 5 * 60_000),
      notOnOrAfter: new Date(now + 10 * 60_000),
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const resFut = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(futureXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(
      store,
      agent,
      resFut,
      /assertion_not_yet_valid/i,
    );
  });

  it('refuses and audits replayed Assertion ID, unsolicited response when IdP-initiated is off, SHA-1 signature, and XXE', async () => {
    // 1. Unsolicited response with allowIdpInitiated: false
    const { store, provider, acsUrl } = await setupSamlEnv({
      allowIdpInitiated: false,
    });
    const agent = request.agent(apiBaseUrl);

    const unsolicitedXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl,
      inResponseTo: null,
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const resUnsolicited = await agent
      .post(`/auth/saml/${provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(unsolicitedXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(
      store,
      agent,
      resUnsolicited,
      /invalid_in_response_to/i,
    );

    // 2. Replayed Assertion ID (even with IdP-initiated on!)
    const envReplay = await setupSamlEnv({ allowIdpInitiated: true });
    const replayXml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl: envReplay.acsUrl,
      assertionId: '_unique_assertion_12345',
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const encodedReplay = Buffer.from(replayXml, 'utf8').toString('base64');

    const firstUseAgent = request.agent(apiBaseUrl);
    await firstUseAgent
      .post(`/auth/saml/${envReplay.provider._id}/acs`)
      .type('form')
      .send({ SAMLResponse: encodedReplay })
      .expect(302);
    await firstUseAgent.get('/me').expect(200);

    const secondReplayAgent = request.agent(apiBaseUrl);
    const replayRes = await secondReplayAgent
      .post(`/auth/saml/${envReplay.provider._id}/acs`)
      .type('form')
      .send({ SAMLResponse: encodedReplay });
    await assertDeniedAndAudited(
      envReplay.store,
      secondReplayAgent,
      replayRes,
      /replayed_assertion/i,
    );

    // 3. SHA-1 signature under default policy (allowSha1Signatures: false)
    const sha1Xml = await buildTestSamlResponseXml({
      idpEntityId: 'urn:corp:idp',
      idpPrivateKeyPem: idpCreds.privateKeyPem,
      idpCertPem: idpCreds.certificatePem,
      spEntityId: 'urn:cbt:sp:corp',
      acsUrl: envReplay.acsUrl,
      useSha1: true,
      signAssertion: true,
      attributes: { email: 'alice@example.com' },
    });
    const sha1Agent = request.agent(apiBaseUrl);
    const sha1Res = await sha1Agent
      .post(`/auth/saml/${envReplay.provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(sha1Xml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(
      envReplay.store,
      sha1Agent,
      sha1Res,
      /weak_signature_algorithm/i,
    );

    // 4. XXE <!DOCTYPE / <!ENTITY payload
    const xxeXml = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>${replayXml}`;
    const xxeAgent = request.agent(apiBaseUrl);
    const xxeRes = await xxeAgent
      .post(`/auth/saml/${envReplay.provider._id}/acs`)
      .type('form')
      .send({
        SAMLResponse: Buffer.from(xxeXml, 'utf8').toString('base64'),
      });
    await assertDeniedAndAudited(
      envReplay.store,
      xxeAgent,
      xxeRes,
      /xxe_prohibited/i,
    );
  });
});
