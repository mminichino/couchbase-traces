import { UploadMappingSchema } from '@couchbase-traces/common-utils/dist/fileUpload';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import app from '@/api-app';
import { generateSamlSpKeyPair } from '@/auth/sso/samlCrypto';
import { createOrgApiKey } from '@/controllers/orgApiKey';
import { setMetadataStoreForTests } from '@/metadata';
import { AlertSource, AlertThresholdType } from '@/metadata/schemas/alert';
import { WebhookService } from '@/metadata/schemas/webhook';
import { createMemoryStore } from '@/metadata/testing/memoryStore';

describe('Phase A11 security checklist: cross-team ID isolation & zero secret exposure', () => {
  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('denies cross-team object access by ID across dashboards, saved searches, alerts, webhooks, sources, connections, uploads, and reports', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const teamA = await store.teams.create({
      name: 'Team Alpha',
      roleIds: ['admin'],
    });
    const teamB = await store.teams.create({
      name: 'Team Bravo',
      roleIds: ['admin'],
    });

    const userA = await store.users.register(
      { email: 'alpha@acme.io', team: teamA._id, isSuperuser: false },
      'StrongPass123!',
    );
    await store.memberships.add({
      teamId: teamA._id,
      userId: userA._id,
      roleIds: ['admin'],
    });

    const userB = await store.users.register(
      { email: 'bravo@acme.io', team: teamB._id, isSuperuser: false },
      'StrongPass123!',
    );
    await store.memberships.add({
      teamId: teamB._id,
      userId: userB._id,
      roleIds: ['admin'],
    });

    // Seed Team A objects
    const connA = await store.connections.create(teamA._id, {
      name: 'Alpha CB',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: 'alpha-db-secret-password',
      kind: 'couchbase',
    });
    const sourceA = await store.sources.create(teamA._id, {
      kind: SourceKind.Log,
      name: 'Alpha Logs',
      connection: connA._id,
      from: { databaseName: 'otel', scopeName: 'default', tableName: 'logs' },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
    });
    const dashA = await store.dashboards.create(teamA._id, {
      name: 'Alpha Confidential Dash',
      tiles: [],
      tags: [],
    });
    const searchA = await store.savedSearches.create(teamA._id, {
      name: 'Alpha Secret Search',
      select: 'Timestamp, Body',
      where: "ServiceName = 'alpha'",
      whereLanguage: 'sql',
      source: sourceA._id,
      tags: [],
    });
    const hookA = await store.webhooks.create(teamA._id, {
      name: 'Alpha Hook',
      service: WebhookService.Generic,
      url: 'https://hooks.alpha.example/notify',
      secret: 'whsec_alpha_top_secret_123456',
    });
    const alertA = await store.alerts.create(teamA._id, {
      threshold: 1,
      interval: '5m',
      thresholdType: AlertThresholdType.ABOVE,
      source: AlertSource.SAVED_SEARCH,
      savedSearch: searchA._id,
      channel: { type: 'webhook', webhookId: hookA._id },
      createdBy: userA._id,
    });
    const reportJobA = await store.reportJobs.create({
      team: teamA._id,
      ownerId: userA._id,
      ownerEmail: userA.email,
      ownerName: 'Alpha Admin',
      type: 'csv',
      sourceObject: {
        kind: 'search',
        sourceId: sourceA._id,
        select: 'Timestamp, Body',
        where: '',
        whereLanguage: 'lucene',
        orderBy: '',
        filters: [],
        dateRange: ['2026-12-05T00:00:00.000Z', '2026-12-05T01:00:00.000Z'],
      },
      fileName: 'alpha.csv',
      contentType: 'text/csv; charset=utf-8',
    });
    const uploadJobA = await store.uploadJobs.create({
      team: teamA._id,
      createdBy: userA._id,
      sessionId: 'sess_alpha_12345678',
      fileName: 'alpha.ndjson',
      fileBytes: 128,
      gzipped: false,
      targetSourceId: sourceA._id,
      targetSourceName: sourceA.name,
      targetSourceAlias: 'alpha-logs',
      createdNewSource: false,
      ttlSeconds: 86_400,
      mapping: UploadMappingSchema.parse({ format: 'ndjson' }),
    });

    // Authenticate as Team B admin (both session and Bearer v2)
    const agentB = request.agent(app);
    await agentB
      .post('/login/password')
      .send({ email: 'bravo@acme.io', password: 'StrongPass123!' })
      .expect(303);

    // Internal session routes must hide Team A objects and reject cross-team reads/mutations
    const dashListB = await agentB.get('/dashboards').expect(200);
    expect(
      dashListB.body.some((d: { _id: string }) => d._id === dashA._id),
    ).toBe(false);
    await agentB.delete(`/dashboards/${dashA._id}`);
    await agentB.delete(`/saved-search/${searchA._id}`);
    await agentB.get(`/alerts/${alertA._id}`).expect(404);
    await agentB.delete(`/alerts/${alertA._id}`);
    await agentB.delete(`/webhooks/${hookA._id}`);
    await agentB.delete(`/sources/${sourceA._id}`);
    await agentB.delete(`/connections/${connA._id}`);
    await agentB.get(`/reports/${reportJobA._id}`).expect(404);
    await agentB.get(`/reports/${reportJobA._id}/download`).expect(404);
    await agentB.get(`/uploads/jobs/${uploadJobA._id}`).expect(404);

    // Every Team A document remains completely intact after Team B's delete attempts
    expect(await store.dashboards.get(teamA._id, dashA._id)).not.toBeNull();
    expect(
      await store.savedSearches.get(teamA._id, searchA._id),
    ).not.toBeNull();
    expect(await store.alerts.get(teamA._id, alertA._id)).not.toBeNull();
    expect(await store.webhooks.get(teamA._id, hookA._id)).not.toBeNull();
    expect(await store.sources.get(teamA._id, sourceA._id)).not.toBeNull();
    expect(await store.connections.get(teamA._id, connA._id)).not.toBeNull();

    // External API v2 routes with Team B Bearer key must also return 404
    const bearerB = `Bearer ${userB.accessKey}`;
    await request(app)
      .get(`/api/v2/dashboards/${dashA._id}`)
      .set('Authorization', bearerB)
      .expect(404);
    await request(app)
      .get(`/api/v2/alerts/${alertA._id}`)
      .set('Authorization', bearerB)
      .expect(404);
    await request(app)
      .get(`/api/v2/saved-searches/${searchA._id}`)
      .set('Authorization', bearerB)
      .expect(404);
    await request(app)
      .delete(`/api/v2/webhooks/${hookA._id}`)
      .set('Authorization', bearerB)
      .expect(404);
  });

  it('never returns plaintext or ciphertext secrets from connections, webhooks, SSO providers, users, org keys, or team endpoints', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.createInitialAdmin({ name: 'Admin' });
    const superuser = await store.users.register(
      {
        email: 'root@acme.io',
        team: team._id,
        isSuperuser: true,
      },
      'UltraSecretUserPass99!',
    );

    const CANARY_CB_PW = 'CANARY_CB_PASS_998877';
    const CANARY_MON_PW = 'CANARY_MONITOR_PASS_665544';
    const CANARY_WH_SECRET = 'CANARY_WEBHOOK_HMAC_SECRET_112233445566';
    const CANARY_OIDC_SECRET = 'CANARY_OIDC_CLIENT_SECRET_AABBCCDDEE';
    const spKeys = generateSamlSpKeyPair({ commonName: 'urn:cbt:canary' });

    await store.connections.create(team._id, {
      name: 'Canary CB',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: CANARY_CB_PW,
      monitorPassword: CANARY_MON_PW,
      kind: 'couchbase',
    });

    await store.webhooks.create(team._id, {
      name: 'Canary Signed Webhook',
      service: WebhookService.Generic,
      url: 'https://hooks.acme.example/canary',
      secret: CANARY_WH_SECRET,
      previousSecret: 'CANARY_PREV_WH_SECRET_778899001122',
    });

    await store.authProviders.create({
      type: 'oidc',
      name: 'Canary OIDC',
      enabled: true,
      order: 1,
      buttonLabel: 'Sign in with Canary OIDC',
      jitProvisioning: true,
      defaultTeamId: null,
      defaultRoleIds: ['viewer'],
      linkByVerifiedEmail: true,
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
      oidc: {
        issuerUrl: 'https://idp.acme.example',
        clientId: 'cbt-client',
        clientAuthMethod: 'client_secret_basic',
        clientSecret: CANARY_OIDC_SECRET,
        privateKeyJwtAlg: 'RS256',
        scopes: ['openid', 'profile', 'email'],
        fetchUserInfo: true,
        idTokenSigningAlgs: ['RS256'],
        rpInitiatedLogout: false,
      },
    });

    await store.authProviders.create({
      type: 'saml',
      name: 'Canary SAML',
      enabled: true,
      order: 2,
      buttonLabel: 'Sign in with Canary SAML',
      jitProvisioning: true,
      defaultTeamId: null,
      defaultRoleIds: ['viewer'],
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
      saml: {
        spEntityId: 'urn:cbt:canary',
        idpEntityId: 'urn:idp:canary',
        idpSsoUrl: 'https://idp.acme.example/saml/sso',
        idpCertificatesPem: [spKeys.certificatePem],
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        spSigningKeyPem: spKeys.privateKeyPem,
        spSigningCertPem: spKeys.certificatePem,
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: false,
        signAuthnRequests: true,
        spEncryptionEnabled: false,
        sloEnabled: false,
        allowIdpInitiated: false,
        allowSha1Signatures: false,
        acceptedClockSkewMs: 60_000,
      },
    });

    const createdOrgKey = await createOrgApiKey(team._id, superuser._id, {
      description: 'Canary CI Key',
      expiry: 'never',
      roleIds: ['viewer'],
    });

    const agent = request.agent(app);
    await agent
      .post('/login/password')
      .send({ email: 'root@acme.io', password: 'UltraSecretUserPass99!' })
      .expect(303);

    const endpointsToInspect = [
      '/connections',
      '/webhooks?service=generic',
      '/security/sso/providers',
      '/auth/providers',
      '/security/users',
      '/team/api-keys',
      '/me',
      '/team',
    ];

    const forbiddenSubstrings = [
      CANARY_CB_PW,
      CANARY_MON_PW,
      CANARY_WH_SECRET,
      'CANARY_PREV_WH_SECRET_778899001122',
      CANARY_OIDC_SECRET,
      'clientSecretCiphertext',
      'spSigningKeyCiphertext',
      'spSecondarySigningKeyCiphertext',
      'BEGIN PRIVATE KEY',
      'UltraSecretUserPass99!',
      createdOrgKey.key,
    ];

    for (const ep of endpointsToInspect) {
      const resp = await agent.get(ep).expect(200);
      const serialized = JSON.stringify(resp.body);
      for (const secretMarker of forbiddenSubstrings) {
        expect(serialized).not.toContain(secretMarker);
      }
    }

    const v2Hooks = await request(app)
      .get('/api/v2/webhooks')
      .set('Authorization', `Bearer ${superuser.accessKey}`)
      .expect(200);
    const v2HooksStr = JSON.stringify(v2Hooks.body);
    expect(v2HooksStr).not.toContain(CANARY_WH_SECRET);
  });
});
