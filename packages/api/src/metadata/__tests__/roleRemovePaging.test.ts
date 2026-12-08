import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { FIND_LIMIT_MAX } from '@/metadata/types';

describe('role removal visits every referencing team (H2)', () => {
  it('strips the role from more teams than one find can return', async () => {
    const store = createMemoryStore();
    const viewer = await store.roles.getById('viewer');
    const role = await store.roles.create({
      name: 'Temp role',
      description: '',
      features: viewer!.features,
      subFeatures: viewer!.subFeatures,
      teamAdmin: viewer!.teamAdmin,
      sourceGrants: [],
      systemKeyspaces: false,
    });

    const total = FIND_LIMIT_MAX + 150;
    const ids: string[] = [];
    for (let i = 0; i < total; i++) {
      const t = await store.teams.create({
        name: `team-${i}`,
        isAdminTeam: false,
        roleIds: ['viewer', role._id],
      });
      ids.push(t._id);
    }

    expect(await store.roles.remove(role._id)).toBe(true);

    let stale = 0;
    for (const id of ids) {
      const t = await store.teams.getById(id);
      if (t?.roleIds.includes(role._id)) stale++;
    }
    expect(stale).toBe(0);
  });
});
