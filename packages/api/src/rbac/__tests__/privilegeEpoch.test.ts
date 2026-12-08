import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';

import { MemoryKv } from '@/metadata/testing/memoryKv';
import type { MetadataStore, MetaKv } from '@/metadata/types';

type CacheModule = typeof import('@/rbac/privilegeCache');
type EpochModule = typeof import('@/rbac/privilegeEpoch');

/** One API replica: its own module registry, so its caches are its own. */
function replica(): { cache: CacheModule; epoch: EpochModule } {
  let out: { cache: CacheModule; epoch: EpochModule } | undefined;
  jest.isolateModules(() => {
    out = {
      cache: jest.requireActual<CacheModule>('@/rbac/privilegeCache'),
      epoch: jest.requireActual<EpochModule>('@/rbac/privilegeEpoch'),
    };
  });
  if (!out) throw new Error('replica did not load');
  return out;
}

// Only identity matters to the cache, so a stub stands in for the full shape.
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
const PRIV = { tag: 'priv' } as unknown as EffectivePrivileges;
const POLL = 1000;

function storeOf(kv: MetaKv): MetadataStore {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only `kv` is read
  return { kv } as unknown as MetadataStore;
}

describe('shared privilege epoch', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.CBT_RBAC_EPOCH_POLL_MS = String(POLL);
    process.env.CBT_RBAC_CACHE_TTL_MS = '60000';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('bounds the poll interval', () => {
    const { epoch } = replica();
    expect(epoch.resolveEpochPollMs({})).toBe(1000);
    expect(epoch.resolveEpochPollMs({ CBT_RBAC_EPOCH_POLL_MS: '5' })).toBe(100);
    expect(epoch.resolveEpochPollMs({ CBT_RBAC_EPOCH_POLL_MS: '999999' })).toBe(
      60_000,
    );
    expect(epoch.resolveEpochPollMs({ CBT_RBAC_EPOCH_POLL_MS: 'abc' })).toBe(
      1000,
    );
  });

  it('reads KV at most once per poll interval', async () => {
    const kv = new MemoryKv();
    const { epoch } = replica();
    const spy = jest.spyOn(kv, 'getBinary');
    await epoch.currentEpoch(kv, 10_000);
    await epoch.currentEpoch(kv, 10_000 + POLL - 1);
    expect(spy).toHaveBeenCalledTimes(1);
    await epoch.currentEpoch(kv, 10_000 + POLL);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('starts at 0 when the counter does not exist and sees later bumps', async () => {
    const kv = new MemoryKv();
    const a = replica();
    const b = replica();
    expect(await b.epoch.currentEpoch(kv, 0 + 1)).toBe(0);
    await a.epoch.bumpSharedEpoch(kv);
    expect(await b.epoch.currentEpoch(kv, 2)).toBe(0); // still inside the poll
    expect(await b.epoch.currentEpoch(kv, POLL + 2)).toBe(1);
  });

  it('keeps the last value while KV reads fail', async () => {
    const kv = new MemoryKv();
    const { epoch } = replica();
    await epoch.bumpSharedEpoch(kv);
    expect(await epoch.currentEpoch(kv, Date.now() + 5 * POLL)).toBe(1);
    jest.spyOn(kv, 'getBinary').mockRejectedValue(new Error('kv down'));
    expect(await epoch.currentEpoch(kv, Date.now() + 10 * POLL)).toBe(1);
  });

  it('retries a failed bump and gives up after three attempts', async () => {
    const kv = new MemoryKv();
    const { epoch } = replica();
    const real = kv.increment.bind(kv);
    const spy = jest
      .spyOn(kv, 'increment')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockImplementation(real);
    expect(await epoch.bumpSharedEpoch(kv)).toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockReset().mockRejectedValue(new Error('down'));
    await expect(epoch.bumpSharedEpoch(kv)).rejects.toThrow('down');
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('applies a revoke on replica B within one poll interval', async () => {
    const kv = new MemoryKv();
    const storeA = storeOf(kv);
    const storeB = storeOf(kv);
    const a = replica();
    const b = replica();
    const t0 = 1_000_000;

    const first = await b.cache.getCachedPrivilege(storeB, 'u', 't', t0);
    expect(first.hit).toBe(false);
    b.cache.setCachedPrivilege(storeB, 'u', 't', PRIV, first.token, t0);
    const warm = await b.cache.getCachedPrivilege(storeB, 'u', 't', t0 + 10);
    expect(warm.hit).toBe(true);

    await a.cache.invalidatePrivilegeCache(kv); // the revoke on replica A
    void storeA;

    // Inside the poll window B may still serve the old value ...
    const stale = await b.cache.getCachedPrivilege(storeB, 'u', 't', t0 + 20);
    expect(stale.hit).toBe(true);
    // ... and past it, B misses and re-resolves.
    const after = await b.cache.getCachedPrivilege(
      storeB,
      'u',
      't',
      t0 + POLL + 20,
    );
    expect(after.hit).toBe(false);
  });

  it('invalidates the writing replica immediately', async () => {
    const kv = new MemoryKv();
    const store = storeOf(kv);
    const a = replica();
    const t0 = 5_000_000;
    const miss = await a.cache.getCachedPrivilege(store, 'u', 't', t0);
    a.cache.setCachedPrivilege(store, 'u', 't', PRIV, miss.token, t0);
    expect(
      (await a.cache.getCachedPrivilege(store, 'u', 't', t0 + 1)).hit,
    ).toBe(true);
    await a.cache.invalidatePrivilegeCache(kv);
    expect(
      (await a.cache.getCachedPrivilege(store, 'u', 't', t0 + 2)).hit,
    ).toBe(false);
  });

  it('does not cache a value resolved across an invalidation', async () => {
    const kv = new MemoryKv();
    const store = storeOf(kv);
    const a = replica();
    const t0 = 7_000_000;
    const miss = await a.cache.getCachedPrivilege(store, 'u', 't', t0);
    await a.cache.invalidatePrivilegeCache(kv); // lands while resolving
    a.cache.setCachedPrivilege(store, 'u', 't', PRIV, miss.token, t0 + 1);
    expect(
      (await a.cache.getCachedPrivilege(store, 'u', 't', t0 + 2)).hit,
    ).toBe(false);
  });

  it('falls back to the TTL when the epoch cannot be bumped', async () => {
    const kv = new MemoryKv();
    const store = storeOf(kv);
    process.env.CBT_RBAC_CACHE_TTL_MS = '3000';
    const b = replica();
    const t0 = 9_000_000;
    const miss = await b.cache.getCachedPrivilege(store, 't', 'u', t0);
    b.cache.setCachedPrivilege(store, 't', 'u', PRIV, miss.token, t0);
    jest.spyOn(kv, 'getBinary').mockRejectedValue(new Error('kv down'));
    expect(
      (await b.cache.getCachedPrivilege(store, 't', 'u', t0 + 2000)).hit,
    ).toBe(true);
    expect(
      (await b.cache.getCachedPrivilege(store, 't', 'u', t0 + 3000)).hit,
    ).toBe(false);
  });

  it('does not read the epoch when the cache is off', async () => {
    const kv = new MemoryKv();
    process.env.CBT_RBAC_CACHE_TTL_MS = '0';
    const { cache } = replica();
    const spy = jest.spyOn(kv, 'getBinary');
    expect((await cache.getCachedPrivilege(storeOf(kv), 'u', 't')).hit).toBe(
      false,
    );
    expect(spy).not.toHaveBeenCalled();
  });
});
