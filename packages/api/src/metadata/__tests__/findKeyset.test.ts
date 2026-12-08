import { buildFind } from '@/metadata/couchbase/find';
import { pageCollection } from '@/metadata/migrations/paging';
import { MemoryFind } from '@/metadata/testing/memoryFind';
import { MemoryKv } from '@/metadata/testing/memoryKv';
import { FIND_LIMIT_MAX } from '@/metadata/types';

const target = { bucket: 'cbt_meta', scope: 'app' };

describe('find keyset and range', () => {
  it('renders a range as named-parameter bounds', () => {
    const q = buildFind(target, 'audit_logs', {
      present: ['timestamp'],
      range: [{ field: 'timestamp', gte: 10, lte: 20 }],
    });
    expect(q.statement).toContain('d.`timestamp` >= $');
    expect(q.statement).toContain('d.`timestamp` <= $');
    expect(JSON.stringify(q.parameters)).toContain('10');
    expect(q.statement).not.toContain('10');
  });

  it('renders the first keyset page with a key tie-breaker and no cursor predicate', () => {
    const q = buildFind(target, 'audit_logs', {
      present: ['timestamp'],
      orderBy: [{ field: 'timestamp', dir: 'desc' }],
      keyset: {},
      limit: 5,
    });
    expect(q.statement).toContain(
      'ORDER BY d.`timestamp` DESC, META(d).id ASC',
    );
    expect(q.statement).not.toContain('META(d).id >');
  });

  it('renders the cursor as (field <, or field = and key >), all parameterized', () => {
    const q = buildFind(target, 'audit_logs', {
      present: ['timestamp'],
      orderBy: [{ field: 'timestamp', dir: 'desc' }],
      keyset: { after: { value: 99, key: 'k-9' } },
    });
    expect(q.statement).toMatch(
      /\(d\.`timestamp` < \$\w+ OR \(d\.`timestamp` = \$\w+ AND META\(d\)\.id > \$\w+\)\)/,
    );
    expect(q.statement).not.toContain('k-9');
  });

  it('rejects keyset paging without exactly one order field', () => {
    expect(() =>
      buildFind(target, 'audit_logs', {
        present: ['timestamp'],
        keyset: {},
      }),
    ).toThrow(/exactly one orderBy/);
  });

  describe('in memory', () => {
    it('pages a descending field with ties and visits every row once', async () => {
      const kv = new MemoryKv();
      // 7 rows over 3 distinct timestamps, so each page boundary can land on a tie.
      for (let i = 0; i < 7; i++) {
        await kv.insert('audit_logs', `k${i}`, { timestamp: 100 - (i % 3) });
      }
      const find = new MemoryFind(kv);
      const seen: string[] = [];
      let after: { value: number; key: string } | undefined;
      for (;;) {
        const rows = await find.find<{ timestamp: number }>('audit_logs', {
          present: ['timestamp'],
          orderBy: [{ field: 'timestamp', dir: 'desc' }],
          keyset: { after },
          limit: 2,
        });
        seen.push(...rows.map(r => r.key));
        if (rows.length < 2) break;
        const last = rows[rows.length - 1]!;
        after = { value: last.value.timestamp, key: last.key };
      }
      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
      const stamps = seen.map(k => 100 - (Number(k.slice(1)) % 3));
      expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);
    });

    it('applies range bounds inclusively and drops rows without the field', async () => {
      const kv = new MemoryKv();
      await kv.insert('audit_logs', 'a', { timestamp: 5 });
      await kv.insert('audit_logs', 'b', { timestamp: 10 });
      await kv.insert('audit_logs', 'c', { timestamp: 20 });
      await kv.insert('audit_logs', 'd', { timestamp: 21 });
      await kv.insert('audit_logs', 'e', { other: 1 });
      const rows = await new MemoryFind(kv).find('audit_logs', {
        present: ['timestamp'],
        range: [{ field: 'timestamp', gte: 10, lte: 20 }],
      });
      expect(rows.map(r => r.key).sort()).toEqual(['b', 'c']);
    });
  });

  describe('pageCollection', () => {
    it('visits more rows than one find can return, exactly once and in order', async () => {
      const total = FIND_LIMIT_MAX * 2 + 500;
      const kv = new MemoryKv();
      for (let i = 0; i < total; i++) {
        await kv.insert('teams', `t${String(i).padStart(5, '0')}`, {
          createdAt: 'x',
        });
      }
      const keys: string[] = [];
      for await (const page of pageCollection(new MemoryFind(kv), 'teams', {
        present: ['createdAt'],
      })) {
        expect(page.length).toBeLessThanOrEqual(FIND_LIMIT_MAX);
        keys.push(...page.map(r => r.key));
      }
      expect(keys).toHaveLength(total);
      expect([...keys].sort()).toEqual(keys);
      expect(new Set(keys).size).toBe(total);
    });

    it('stops after a full final page without an extra empty read looping', async () => {
      const kv = new MemoryKv();
      for (let i = 0; i < FIND_LIMIT_MAX; i++) {
        await kv.insert('teams', `t${String(i).padStart(5, '0')}`, {
          createdAt: 'x',
        });
      }
      let n = 0;
      for await (const page of pageCollection(new MemoryFind(kv), 'teams', {
        present: ['createdAt'],
      })) {
        n += page.length;
      }
      expect(n).toBe(FIND_LIMIT_MAX);
    });
  });
});
