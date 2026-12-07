import {
  type MetaCollection,
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import {
  BUILT_IN_ROLE_IDS,
  resolveSourceAccess,
} from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import app from '@/api-app';
import { setMetadataStoreForTests } from '@/metadata';
import {
  SCALE_COUNT,
  SCALE_PLAINTEXT,
  scaleId,
  seedScaleSnapshot,
} from '@/metadata/__tests__/fixtures/scaleSeed';
import v11Fixture from '@/metadata/__tests__/fixtures/v1_1_cbt_meta.json';
import { hashPassword } from '@/metadata/auth/password';
import { AlertSource, AlertThresholdType } from '@/metadata/schemas/alert';
import { WebhookService } from '@/metadata/schemas/webhook';
import {
  readSchemaVersion,
  runPendingMigrations,
} from '@/metadata/schemaVersion';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { claimUnique, resolveUnique } from '@/metadata/unique';
import { resolvePrincipalPrivilegesInTeam } from '@/rbac/resolve';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

describe('Phase A11: v1.1.x cbt_meta snapshot upgrade to v1.2.0', () => {
  afterEach(() => {
    setMetadataStoreForTests(null);
  });

  it('upgrades a full v1.1.x snapshot cleanly once, preserves dashboards/alerts/keys/sources, and elevates legacy users to Admin superusers', async () => {
    const now = () => new Date('2026-12-05T18:00:00.000Z');
    const store = createMemoryStore({ now });
    setMetadataStoreForTests(store);

    const teamId = '665a8f000000000000000001';
    const founderId = '665a8f000000000000000011';
    const engId = '665a8f000000000000000012';
    const orgKeyId = '665a8f000000000000000013';
    const dashboardId = '665a8f000000000000000021';
    const connId = '665a8f000000000000000031';
    const logSourceId = '665a8f000000000000000041';
    const traceSourceId = '665a8f000000000000000042';
    const savedSearchId = '665a8f000000000000000051';
    const webhookId = '665a8f000000000000000061';
    const alertId = '665a8f000000000000000071';

    // 1. Load baseline v1.1.x fixture documents + legacy unique locks
    await store.kv.upsert(
      'system',
      METADATA_SCHEMA_KEY,
      v11Fixture.system['meta::schema'],
    );
    const rawTeam = v11Fixture.teams['665a8f000000000000000001'];
    await claimUnique(store.kv, 'team_singleton', [], teamId);
    await claimUnique(store.kv, 'team_api_key', [rawTeam.apiKey], teamId);
    await store.kv.insert('teams', teamId, rawTeam);

    const realHash = await hashPassword('LegacyPass123!');
    for (const [uid, rawUser] of Object.entries(v11Fixture.users)) {
      await claimUnique(store.kv, 'user_email', [rawUser.email], uid);
      await claimUnique(store.kv, 'user_access_key', [rawUser.accessKey], uid);
      await store.kv.insert('users', uid, {
        ...rawUser,
        ...('hash' in rawUser ? { hash: realHash } : {}),
      });
    }

    await store.kv.insert(
      'dashboards',
      dashboardId,
      v11Fixture.dashboards['665a8f000000000000000021'],
    );

    // 2. Seed v1.1.x connection, un-aliased sources, saved search, webhook, and alert
    await store.kv.insert('connections', connId, {
      team: teamId,
      name: 'Prod Couchbase',
      host: 'couchbase://127.0.0.1',
      username: 'cbt_query',
      password: 'super-secret-cb-password',
      kind: 'couchbase',
      createdAt: '2026-06-01T00:04:00.000Z',
      updatedAt: '2026-06-01T00:04:00.000Z',
    });

    await store.kv.insert('sources', logSourceId, {
      kind: SourceKind.Log,
      team: teamId,
      connection: connId,
      name: 'Production Logs',
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body, SeverityText',
      createdAt: '2026-06-01T00:04:10.000Z',
      updatedAt: '2026-06-01T00:04:10.000Z',
    });

    await store.kv.insert('sources', traceSourceId, {
      kind: SourceKind.Trace,
      team: teamId,
      connection: connId,
      name: 'Production Traces',
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_traces',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, SpanName, Duration',
      createdAt: '2026-06-01T00:04:20.000Z',
      updatedAt: '2026-06-01T00:04:20.000Z',
    });

    await store.kv.insert('saved_searches', savedSearchId, {
      team: teamId,
      name: 'Legacy Error Logs',
      select: 'Timestamp, Body',
      where: "SeverityText = 'ERROR'",
      whereLanguage: 'sql',
      source: logSourceId,
      tags: ['ops'],
      createdAt: '2026-06-01T00:05:30.000Z',
      updatedAt: '2026-06-01T00:05:30.000Z',
    });

    await store.kv.insert('webhooks', webhookId, {
      team: teamId,
      service: WebhookService.Generic,
      name: 'Legacy Ops Pager',
      url: 'https://hooks.acme.example/pager',
      secret: 'whsec_legacy_1234567890abcdef',
      createdAt: '2026-06-01T00:06:00.000Z',
      updatedAt: '2026-06-01T00:06:00.000Z',
    });

    await store.kv.insert('alerts', alertId, {
      team: teamId,
      threshold: 5,
      interval: '5m',
      thresholdType: AlertThresholdType.ABOVE,
      source: AlertSource.SAVED_SEARCH,
      savedSearch: savedSearchId,
      channel: { type: 'webhook', webhookId },
      state: 'OK',
      createdBy: founderId,
      createdAt: '2026-06-01T00:07:00.000Z',
      updatedAt: '2026-06-01T00:07:00.000Z',
    });

    expect(await readSchemaVersion(store.kv)).toBe(1);

    // 3. Run release-candidate forward migrations
    const migrationLogs: string[] = [];
    const upgradedVersion = await runPendingMigrations(store, {
      now,
      appVersion: '1.2.0',
      logger: { info: (_obj, msg) => migrationLogs.push(msg) },
    });

    expect(upgradedVersion).toBe(METADATA_SCHEMA_VERSION);
    expect(await readSchemaVersion(store.kv)).toBe(METADATA_SCHEMA_VERSION);
    expect(migrationLogs.length).toBeGreaterThanOrEqual(3);

    // 4. Re-running migrations is strictly idempotent (zero migrations re-applied)
    const rerunLogs: string[] = [];
    const rerunVersion = await runPendingMigrations(store, {
      now,
      appVersion: '1.2.0',
      logger: { info: (_obj, msg) => rerunLogs.push(msg) },
    });
    expect(rerunVersion).toBe(METADATA_SCHEMA_VERSION);
    expect(rerunLogs).toHaveLength(0);

    // 5. Verify Admin team, built-in roles, memberships, and superuser elevation
    expect(await resolveUnique(store.kv, 'team_singleton', [])).toBeNull();
    const adminTeam = await store.teams.getById(teamId);
    expect(adminTeam).toMatchObject({
      _id: teamId,
      name: 'Admin',
      isAdminTeam: true,
      roleIds: ['superuser'],
      apiKey: rawTeam.apiKey,
    });

    const resolvedBuiltIns = await store.roles.resolveMany(BUILT_IN_ROLE_IDS);
    expect(resolvedBuiltIns.missingIds).toEqual([]);
    expect(resolvedBuiltIns.roles).toHaveLength(BUILT_IN_ROLE_IDS.length);

    for (const humanId of [founderId, engId]) {
      const u = await store.users.getById(humanId);
      expect(u?.isSuperuser).toBe(true);
      expect(u?.defaultTeam).toBe(teamId);
      const memberships = await store.memberships.listByUser(humanId);
      expect(memberships).toEqual([
        expect.objectContaining({
          teamId,
          userId: humanId,
          roleIds: [],
        }),
      ]);
    }

    const orgKey = await store.users.getById(orgKeyId);
    expect(orgKey?.isVirtual).toBe(true);
    expect(orgKey?.roleIds).toEqual(['superuser']);

    // 6. Verify source aliases backfilled for Data API compatibility
    const logsByAlias = await store.sources.getByAlias(
      teamId,
      'production-logs',
    );
    const tracesByAlias = await store.sources.getByAlias(
      teamId,
      'production-traces',
    );
    expect(logsByAlias?._id).toBe(logSourceId);
    expect(tracesByAlias?._id).toBe(traceSourceId);

    // 7. Verify HTTP API access works with legacy personal access keys & password login
    const founderKey = v11Fixture.users['665a8f000000000000000011'].accessKey;

    const dashRes = await request(app)
      .get('/api/v2/dashboards')
      .set('Authorization', `Bearer ${founderKey}`)
      .expect(200);
    expect(dashRes.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: dashboardId,
          name: 'v1.1 Legacy Dashboard',
        }),
      ]),
    );

    const alertsRes = await request(app)
      .get('/api/v2/alerts')
      .set('Authorization', `Bearer ${founderKey}`)
      .expect(200);
    expect(alertsRes.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: alertId })]),
    );

    const agent = request.agent(app);
    await agent
      .post('/login/password')
      .send({ email: 'founder@acme.io', password: 'LegacyPass123!' })
      .expect(303);

    const meRes = await agent.get('/me').expect(200);
    expect(meRes.body).toMatchObject({
      email: 'founder@acme.io',
      isSuperuser: true,
    });

    const rolesRes = await agent.get('/security/roles').expect(200);
    expect(rolesRes.body.data.length).toBeGreaterThanOrEqual(
      BUILT_IN_ROLE_IDS.length,
    );
  });
});

describe('v1.2.1: v1.1.x upgrade at scale (secrets, team ids, runAs)', () => {
  const KEY = Buffer.alloc(32, 7);
  const founderId = '665a8f000000000000000011';
  const teamId = '665a8f000000000000000001';
  const analystsTeamId = '665a8f000000000000000002';
  const analystId = '665a8f000000000000000014';
  const now = () => new Date('2026-12-05T18:00:00.000Z');

  beforeAll(() => {
    registerTokenEncryptionProvider(
      createAesGcmProvider('upgrade-aes', () => KEY),
    );
  });
  beforeEach(() => setActiveTokenEncryptionProvider('upgrade-aes'));
  afterEach(() => {
    setActiveTokenEncryptionProvider('none');
    setMetadataStoreForTests(null);
  });

  async function seed() {
    const store = createMemoryStore({ now });
    setMetadataStoreForTests(store);
    await store.kv.upsert(
      'system',
      METADATA_SCHEMA_KEY,
      v11Fixture.system['meta::schema'],
    );
    const rawTeam = v11Fixture.teams[teamId as keyof typeof v11Fixture.teams];
    await claimUnique(store.kv, 'team_singleton', [], teamId);
    await store.kv.insert('teams', teamId, rawTeam);
    await store.kv.insert('teams', analystsTeamId, {
      ...rawTeam,
      name: 'Analysts',
      hookId: '22222222-2222-4333-8444-555555555555',
      apiKey: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      createdAt: '2026-06-01T00:00:30.000Z',
    });
    await store.kv.insert('users', founderId, {
      ...v11Fixture.users[founderId as keyof typeof v11Fixture.users],
    });
    await store.kv.insert('users', analystId, {
      email: 'analyst@acme.io',
      team: analystsTeamId,
      accessKey: '99999999-4444-4555-8666-777777777777',
      isVirtual: false,
      createdAt: '2026-06-01T00:03:00.000Z',
      updatedAt: '2026-06-01T00:03:00.000Z',
    });
    const viewer = (await store.roles.getById('viewer'))!;
    const grantFor = (expression: string) => ({
      sourcePatterns: ['*'],
      privileges: ['read' as const],
      rowFilter: { language: 'sqlpp' as const, expression },
      fieldGrant: { allow: ['Timestamp', 'Body'] },
    });
    const byName = await store.roles.create({
      name: 'Analysts by name',
      description: '',
      features: viewer.features,
      subFeatures: viewer.subFeatures,
      teamAdmin: viewer.teamAdmin,
      sourceGrants: [grantFor("ResourceAttributes.`team` = 'Analysts'")],
      systemKeyspaces: false,
    });
    const byMacro = await store.roles.create({
      name: 'Analysts by macro',
      description: '',
      features: viewer.features,
      subFeatures: viewer.subFeatures,
      teamAdmin: viewer.teamAdmin,
      sourceGrants: [grantFor('ResourceAttributes.`team` IN {{user.teams}}')],
      systemKeyspaces: false,
    });
    await seedScaleSnapshot(store, {
      teamId,
      analystsTeamId,
      analystId,
      creatorId: founderId,
    });
    return { store, byName, byMacro };
  }

  it('pages every collection past 1,000 documents and migrates once', async () => {
    const { store, byName, byMacro } = await seed();
    const logs: string[] = [];
    await runPendingMigrations(store, {
      now,
      logger: { info: (_o, m) => logs.push(m) },
    });

    expect(await readSchemaVersion(store.kv)).toBe(METADATA_SCHEMA_VERSION);
    // v2 paged: every bulk human user got a membership, not just the first 1,000.
    const members =
      (await store.memberships.countByTeam(teamId)) +
      (await store.memberships.countByTeam(analystsTeamId));
    expect(members).toBeGreaterThanOrEqual(SCALE_COUNT + 2);
    // v4 paged: the last source still got an alias.
    const last = await store.kv.get<{ alias?: string }>(
      'sources',
      scaleId(2, SCALE_COUNT - 1),
    );
    expect(last?.value.alias).toBeTruthy();

    // C3: nothing plain or `v1:none:` is left, and repositories still read plain text.
    for (const [c, field] of [
      ['connections', 'password'],
      ['webhooks', 'secret'],
    ] as const) {
      const kind = c === 'connections' ? 3 : 4;
      for (const n of [0, 1, 999, 1000, SCALE_COUNT - 1]) {
        const raw = await store.kv.get<Record<string, string>>(
          c,
          scaleId(kind, n),
        );
        const stored: unknown = Reflect.get(raw?.value ?? {}, field);
        expect(stored).toMatch(/^v1:upgrade-aes:/);
        expect(stored).not.toContain(SCALE_PLAINTEXT(n));
      }
    }
    const conn = await store.connections.getWithSecrets(
      scaleId(3, SCALE_COUNT - 1),
    );
    expect(conn?.password).toBe(SCALE_PLAINTEXT(SCALE_COUNT - 1));
    const hook = await store.webhooks.get(teamId, scaleId(4, 1000));
    expect(hook?.secret).toBe(SCALE_PLAINTEXT(1000));

    // N2: every alert gained runAs, so scheduled runs use the creator's privileges.
    const alertTotal = await store.alerts.listAll();
    expect(alertTotal.length).toBeGreaterThanOrEqual(SCALE_COUNT);
    expect(alertTotal.every(a => Boolean(a.runAs))).toBe(true);

    // M10: the name literal became the team id; the macro role is flagged, not edited.
    const rewritten = await store.roles.getById(byName._id);
    expect(rewritten?.sourceGrants[0].rowFilter?.expression).toBe(
      `ResourceAttributes.\`team\` = '${analystsTeamId}'`,
    );
    const macro = await store.roles.getById(byMacro._id);
    expect(macro?.sourceGrants[0].rowFilter?.expression).toContain(
      '{{user.teams}}',
    );
    const audit = await store.auditLogs.query({ limit: 50, offset: 0 });
    expect(audit.data.map(a => a.action)).toEqual(
      expect.arrayContaining([
        'rbac.role.row_filter.team_ids_rewritten',
        'rbac.role.row_filter.needs_review',
      ]),
    );

    // Alerts evaluate under the analyst's row and field security.
    await store.memberships.setRoles(analystsTeamId, analystId, [byName._id]);
    const analystAlert = alertTotal.find(a => a.team === analystsTeamId)!;
    expect(analystAlert.runAs).toBe(analystId);
    const eff = await resolvePrincipalPrivilegesInTeam(
      analystAlert.runAs!,
      analystsTeamId,
      store,
    );
    const access = resolveSourceAccess(eff!, { id: 'any', name: 'Any Source' });
    expect(access.unrestrictedRows).toBe(false);
    expect(access.rowFilters).toHaveLength(1);
    expect(access.unrestrictedFields).toBe(false);
    expect(access.fieldGrants).toHaveLength(1);

    // Rerunning is a no-op: nothing logged, no document changes.
    const untouchedDocs: Array<[MetaCollection, string]> = [
      ['connections', scaleId(3, 5)],
      ['alerts', scaleId(5, 5)],
    ];
    const snapshot = async () =>
      JSON.stringify(
        await Promise.all(
          untouchedDocs.map(([c, k]) => store.kv.get<unknown>(c, k)),
        ),
      );
    const before = await snapshot();
    const rerun: string[] = [];
    await runPendingMigrations(store, {
      now,
      logger: { info: (_o, m) => rerun.push(m) },
    });
    expect(rerun).toHaveLength(0);
    const after = await snapshot();
    expect(after).toBe(before);
    expect(logs.length).toBeGreaterThanOrEqual(3);
  }, 120_000);

  it('fails loudly when the migration lease is held past the deadline', async () => {
    const { store } = await seed();
    await store.locks.acquire('schema_migration', 60_000, 'other-pod');

    await expect(
      runPendingMigrations(store, { now, leaseWaitMs: 300 }),
    ).rejects.toThrow(/migration lease/i);
    expect(await readSchemaVersion(store.kv)).toBe(1);
  }, 60_000);
});
