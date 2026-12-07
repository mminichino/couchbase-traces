import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { resolveUserPrivilegesInTeam } from '@/rbac/resolve';

const now = () => new Date('2026-12-05T18:00:00.000Z');

describe('principal team ids (M10)', () => {
  it('carries team ids only, so a rename cannot change {{user.teams}}', async () => {
    const store = createMemoryStore({ now });
    const team = await store.teams.create({ name: 'Analysts' });
    const user = await store.users.register(
      { email: 'a@acme.io', team: team._id, roleIds: ['viewer'] },
      'Passw0rd!x',
    );
    // A rename must not alter the principal's team tokens.
    await store.teams.rename(team._id, 'Renamed');

    const eff = await resolveUserPrivilegesInTeam(user._id, team._id, store);

    expect(eff?.principal?.memberTeamIds).toEqual([team._id]);
    expect(eff?.principal?.memberTeamIds).not.toContain('Analysts');
    expect(eff?.principal?.activeTeamId).toBe(team._id);
  });
});
