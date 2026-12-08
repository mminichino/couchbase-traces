import { newId } from '@/metadata/ids';
import { FIND_LIMIT_MAX, type MetadataStore } from '@/metadata/types';

async function inBatches<T>(
  n: number,
  size: number,
  make: (i: number) => Promise<T>,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < n; i += size) {
    const batch = Array.from({ length: Math.min(size, n - i) }, (_, j) =>
      make(i + j),
    );
    out.push(...(await Promise.all(batch)));
  }
  return out;
}

/**
 * Reads that must see past the 1,000-row `find` cap (H2), on both backends.
 * Every case scopes its rows to a fresh team id, so a shared bucket never
 * mixes runs.
 */
export function describePagingRepos(
  backend: string,
  setup: () => Promise<MetadataStore>,
): void {
  describe(`paged metadata reads: ${backend}`, () => {
    let store: MetadataStore;
    beforeAll(async () => {
      store = await setup();
    });

    it('pages audit logs past the newest 1,000 with a cursor, in order', async () => {
      const teamId = newId();
      const t0 = Date.parse('2026-12-01T00:00:00Z');
      const total = FIND_LIMIT_MAX + 120;
      await inBatches(total, 50, i =>
        store.auditLogs.append({
          actorType: 'user',
          actorEmail: i % 2 === 0 ? 'Even@example.com' : 'odd@example.com',
          teamId,
          action: 'role.create',
          outcome: 'allow',
          // Pairs share a timestamp so page edges can land on a tie.
          timestamp: t0 + Math.floor(i / 2),
        }),
      );

      const ids: string[] = [];
      const stamps: number[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.auditLogs.query({
          teamId,
          limit: 200,
          cursor,
        });
        ids.push(...page.data.map(d => d.id));
        stamps.push(...page.data.map(d => d.timestamp));
        cursor = page.nextCursor;
      } while (cursor);

      expect(ids).toHaveLength(total);
      expect(new Set(ids).size).toBe(total);
      expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);

      const window = await store.auditLogs.query({
        teamId,
        limit: 50,
        fromMs: t0,
        toMs: t0 + 1,
      });
      expect(window.data).toHaveLength(4);
      expect(window.hasMore).toBe(false);

      const even = await store.auditLogs.query({
        teamId,
        limit: 200,
        actorEmail: ' even@',
      });
      expect(even.data).toHaveLength(200);
      expect(even.data.every(d => d.actorEmail === 'Even@example.com')).toBe(
        true,
      );
      expect(even.hasMore).toBe(true);
    });

    it('removes a role from every team that holds it, past 1,000 teams', async () => {
      const base = await store.roles.getById('viewer');
      const role = await store.roles.create({
        name: `Paged ${newId()}`,
        description: '',
        features: base!.features,
        subFeatures: base!.subFeatures,
        teamAdmin: base!.teamAdmin,
        sourceGrants: [],
        systemKeyspaces: false,
      });
      const teams = await inBatches(FIND_LIMIT_MAX + 80, 50, i =>
        store.teams.create({
          name: `paged-${newId()}-${i}`,
          isAdminTeam: false,
          roleIds: ['viewer', role._id],
        }),
      );

      expect(await store.roles.remove(role._id)).toBe(true);

      const ids = teams.map(t => t._id);
      let stale = 0;
      for (let i = 0; i < ids.length; i += 50) {
        const loaded = await Promise.all(
          ids.slice(i, i + 50).map(id => store.teams.getById(id)),
        );
        stale += loaded.filter(t => t?.roleIds.includes(role._id)).length;
      }
      expect(stale).toBe(0);
    });
  });
}
