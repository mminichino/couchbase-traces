import {
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import { v4 as uuidv4 } from 'uuid';

import { AdminTeamProtectedError } from '@/metadata/errors';
import { newId } from '@/metadata/ids';
import { WebhookService } from '@/metadata/schemas/webhook';
import { runPendingMigrations } from '@/metadata/schemaVersion';
import {
  getTeamDeleteStatus,
  initiateTeamCascadeDelete,
} from '@/metadata/teamDelete';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { claimUnique, resolveUnique } from '@/metadata/unique';

describe('Phase A1: multi-team migration & cascade delete', () => {
  it('migrates a v1.1.x snapshot cleanly and is idempotent on re-run', async () => {
    const now = () => new Date('2026-12-04T12:00:00.000Z');
    const store = createMemoryStore({ now });

    // Seed a realistic v1.1.x cluster state:
    // - meta::schema at schemaVersion 1
    // - team_singleton unique claim
    // - team named "founder@acme.io's Team" without isAdminTeam or roleIds
    // - two human users + one virtual org key without defaultTeam/isSuperuser/memberships
    await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
      schemaVersion: 1,
      provisionedAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });

    const teamId = newId();
    const apiKey = uuidv4();
    await claimUnique(store.kv, 'team_singleton', [], teamId);
    await claimUnique(store.kv, 'team_api_key', [apiKey], teamId);
    await store.kv.insert('teams', teamId, {
      name: "founder@acme.io's Team",
      allowedAuthMethods: [],
      hookId: uuidv4(),
      apiKey,
      collectorAuthenticationEnforced: true,
      isMetricsSeriesTableEnabled: false,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });

    const user1Id = newId();
    const user2Id = newId();
    const orgKeyId = newId();
    await store.kv.insert('users', user1Id, {
      email: 'founder@acme.io',
      name: 'Founder',
      team: teamId,
      accessKey: uuidv4(),
      isVirtual: false,
      onboardingData: { completedTasks: ['dashboard'], isDismissed: false },
      hash: 'scrypt$stub',
      createdAt: '2026-06-01T00:01:00.000Z',
      updatedAt: '2026-06-01T00:01:00.000Z',
    });
    await store.kv.insert('users', user2Id, {
      email: 'eng@acme.io',
      team: teamId,
      accessKey: uuidv4(),
      isVirtual: false,
      onboardingData: { completedTasks: [], isDismissed: true },
      hash: 'scrypt$stub',
      createdAt: '2026-06-01T00:02:00.000Z',
      updatedAt: '2026-06-01T00:02:00.000Z',
    });
    await store.kv.insert('users', orgKeyId, {
      email: 'sa@acme.invalid',
      name: 'CI Key',
      team: teamId,
      accessKey: 'hashed-org-key',
      isVirtual: true,
      createdBy: user1Id,
      onboardingData: { completedTasks: [], isDismissed: false },
      createdAt: '2026-06-01T00:03:00.000Z',
      updatedAt: '2026-06-01T00:03:00.000Z',
    });

    const v = await runPendingMigrations(store, { now, appVersion: '1.2.0' });
    expect(v).toBe(METADATA_SCHEMA_VERSION);

    // 1. Legacy singleton lock dropped; Admin team renamed and marked isAdminTeam.
    expect(await resolveUnique(store.kv, 'team_singleton', [])).toBeNull();
    const migratedTeam = await store.teams.getById(teamId);
    expect(migratedTeam).toMatchObject({
      _id: teamId,
      name: 'Admin',
      isAdminTeam: true,
      roleIds: ['superuser'],
    });

    // 2. Human users gained memberships, defaultTeam, and isSuperuser; virtual org key untouched.
    expect(await store.memberships.isMember(teamId, user1Id)).toBe(true);
    expect(await store.memberships.isMember(teamId, user2Id)).toBe(true);
    expect(await store.memberships.isMember(teamId, orgKeyId)).toBe(false);

    const u1 = await store.users.getById(user1Id);
    expect(u1?.defaultTeam).toBe(teamId);
    expect(u1?.isSuperuser).toBe(true);
    expect((await store.teams.listForUser(user1Id)).map(t => t._id)).toEqual([
      teamId,
    ]);

    // 3. Re-running migration (even if schemaVersion is forced back to 1) is a no-op.
    await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
      schemaVersion: 1,
      provisionedAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    await runPendingMigrations(store, { now, appVersion: '1.2.0' });
    expect(await store.memberships.countByTeam(teamId)).toBe(2);
    expect((await store.teams.getById(teamId))?.name).toBe('Admin');

    // 4. Custom team names are preserved during v1 -> v2 migration.
    const storeCustom = createMemoryStore({ now });
    await storeCustom.kv.upsert('system', METADATA_SCHEMA_KEY, {
      schemaVersion: 1,
      provisionedAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    const customTeamId = newId();
    await storeCustom.kv.insert('teams', customTeamId, {
      name: 'Acme Production',
      allowedAuthMethods: [],
      hookId: uuidv4(),
      apiKey: uuidv4(),
      collectorAuthenticationEnforced: true,
      isMetricsSeriesTableEnabled: false,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    await runPendingMigrations(storeCustom, { now });
    const customTeam = await storeCustom.teams.getById(customTeamId);
    expect(customTeam).toMatchObject({
      name: 'Acme Production',
      isAdminTeam: true,
      roleIds: ['superuser'],
    });
  });

  it('cascade-deletes all team-scoped documents without touching other teams', async () => {
    const store = createMemoryStore();
    const adminTeam = await store.teams.createInitialAdmin({ name: 'Admin' });
    const teamB = await store.teams.create({ name: 'Payments' });

    await expect(
      initiateTeamCascadeDelete(store, adminTeam._id),
    ).rejects.toBeInstanceOf(AdminTeamProtectedError);

    const user = await store.users.register(
      { email: 'alice@example.com', team: teamB._id },
      'TacoCat!2#4X',
    );
    await store.memberships.add({ teamId: adminTeam._id, userId: user._id });

    // Seed team-scoped artifacts in BOTH teams.
    const dashAdmin = await store.dashboards.create(adminTeam._id, {
      name: 'Admin Dash',
      tiles: [],
      tags: [],
    });
    const dashB = await store.dashboards.create(teamB._id, {
      name: 'Payments Dash',
      tiles: [],
      tags: [],
    });
    await store.savedSearches.create(teamB._id, {
      name: 'Errors',
      where: 'severity:error',
      whereLanguage: 'lucene',
      source: newId(),
      tags: [],
    });
    await store.webhooks.create(teamB._id, {
      name: 'Pager',
      service: WebhookService.Generic,
      url: 'https://hooks.example.com/payments',
    });
    await store.favorites.add(teamB._id, user._id, 'dashboard', dashB._id);
    await store.teamInvites.getOrCreate(teamB._id, {
      email: 'pending@example.com',
    });
    const orgKey = await store.users.createVirtual({
      teamId: teamB._id,
      name: 'payments-ci',
      email: 'sa@payments.invalid',
      createdBy: user._id,
    });

    const outcome = await initiateTeamCascadeDelete(store, teamB._id);
    expect(outcome.started).toBe(true);
    // Excluded synchronously before awaiting background completion.
    expect(await store.teams.getById(teamB._id)).toBeNull();

    const finalStatus = await outcome.background;
    expect(finalStatus.state).toBe('completed');
    expect((await getTeamDeleteStatus(store, teamB._id))?.state).toBe(
      'completed',
    );

    // Everything in teamB is gone, and user's defaultTeam re-homed to Admin.
    expect(await store.dashboards.list(teamB._id)).toHaveLength(0);
    expect(await store.savedSearches.list(teamB._id)).toHaveLength(0);
    expect(await store.webhooks.list(teamB._id)).toHaveLength(0);
    expect(await store.teamInvites.listByTeam(teamB._id)).toHaveLength(0);
    expect(await store.users.getById(orgKey._id)).toBeNull();
    expect(await store.memberships.listByTeam(teamB._id)).toHaveLength(0);
    expect((await store.users.getById(user._id))?.defaultTeam).toBe(
      adminTeam._id,
    );

    // Admin team's data is completely untouched, and "Payments" name can be reused!
    expect(
      (await store.dashboards.list(adminTeam._id)).map(d => d._id),
    ).toEqual([dashAdmin._id]);
    const recreated = await store.teams.create({ name: 'Payments' });
    expect(recreated._id).not.toBe(teamB._id);
  });
});
