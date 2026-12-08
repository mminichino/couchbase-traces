import { ValidationError } from '@/metadata/errors';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { FIND_LIMIT_MAX } from '@/metadata/types';

const T0 = Date.parse('2026-12-01T00:00:00Z');

async function seed(
  store: ReturnType<typeof createMemoryStore>,
  n: number,
  teamId = 'team-a',
) {
  for (let i = 0; i < n; i++) {
    await store.auditLogs.append({
      actorType: 'user',
      actorEmail: i % 2 === 0 ? 'Even@example.com' : 'odd@example.com',
      teamId,
      action: 'role.create',
      outcome: 'allow',
      timestamp: T0 + i,
    });
  }
}

describe('audit log query paging (H2)', () => {
  it('returns rows older than the newest 1,000 by following the cursor', async () => {
    const store = createMemoryStore();
    const total = FIND_LIMIT_MAX + 250;
    await seed(store, total);

    let cursor: string | undefined;
    const stamps: number[] = [];
    let pages = 0;
    do {
      const page = await store.auditLogs.query({ limit: 200, cursor });
      stamps.push(...page.data.map(d => d.timestamp));
      cursor = page.nextCursor;
      pages++;
      expect(Boolean(page.nextCursor)).toBe(page.hasMore);
    } while (cursor);

    expect(stamps).toHaveLength(total);
    expect(new Set(stamps).size).toBe(total);
    expect(stamps[0]).toBe(T0 + total - 1);
    expect(stamps[stamps.length - 1]).toBe(T0);
    expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);
    expect(pages).toBe(Math.ceil(total / 200));
  });

  it('finds the oldest match under a time window with 1,000+ newer rows', async () => {
    const store = createMemoryStore();
    await seed(store, FIND_LIMIT_MAX + 100);
    const page = await store.auditLogs.query({
      limit: 50,
      fromMs: T0,
      toMs: T0 + 4,
    });
    expect(page.data.map(d => d.timestamp)).toEqual([
      T0 + 4,
      T0 + 3,
      T0 + 2,
      T0 + 1,
      T0,
    ]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeUndefined();
  });

  it('filters actor email case-insensitively in the store, not after the cap', async () => {
    const store = createMemoryStore();
    await seed(store, FIND_LIMIT_MAX + 100);
    const page = await store.auditLogs.query({
      limit: 200,
      actorEmail: ' EVEN@',
    });
    expect(page.data.length).toBe(200);
    expect(page.data.every(d => d.actorEmail === 'Even@example.com')).toBe(
      true,
    );
    expect(page.hasMore).toBe(true);
  });

  it('keeps pages disjoint when many rows share one timestamp', async () => {
    const store = createMemoryStore();
    for (let i = 0; i < 25; i++) {
      await store.auditLogs.append({
        actorType: 'system',
        action: 'tick',
        outcome: 'allow',
        timestamp: T0,
      });
    }
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.auditLogs.query({ limit: 10, cursor });
      ids.push(...page.data.map(d => d.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
  });

  it('rejects a malformed cursor as a validation error', async () => {
    const store = createMemoryStore();
    await expect(
      store.auditLogs.query({ limit: 10, cursor: 'not-a-cursor' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('returns an empty page for an empty store', async () => {
    const page = await createMemoryStore().auditLogs.query({ limit: 10 });
    expect(page).toEqual({ data: [], hasMore: false });
  });
});
