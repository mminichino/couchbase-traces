import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';

import type { MetadataStore, MetaKv } from '@/metadata/types';
import { bumpSharedEpoch, currentEpoch } from '@/rbac/privilegeEpoch';
import logger from '@/utils/logger';

const DEFAULT_RBAC_CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES_PER_STORE = 2_000;

/**
 * Taken before the privilege inputs are read, so a value computed across an
 * invalidation is stored under the old token and misses on the next read.
 */
export type CacheToken = { local: number; shared: number };

type PrivilegeCacheEntry = {
  token: CacheToken;
  expiresAt: number;
  value: EffectivePrivileges | null;
};

const cacheByStore = new WeakMap<
  MetadataStore,
  Map<string, PrivilegeCacheEntry>
>();
/** Same-process invalidation, effective before the shared bump finishes. */
let localEpoch = 1;

function resolveRbacCacheTtlMs(): number {
  const raw = Number(process.env.CBT_RBAC_CACHE_TTL_MS);
  if (Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  return DEFAULT_RBAC_CACHE_TTL_MS;
}

function makeCacheKey(principalId: string, teamId: string): string {
  return `${principalId}::${teamId}`;
}

export async function getCachedPrivilege(
  store: MetadataStore,
  principalId: string,
  teamId: string,
  nowMs: number = Date.now(),
): Promise<
  | { hit: true; value: EffectivePrivileges | null; token: CacheToken }
  | { hit: false; token: CacheToken }
> {
  if (resolveRbacCacheTtlMs() === 0) {
    return { hit: false, token: { local: localEpoch, shared: 0 } };
  }
  const token: CacheToken = {
    local: localEpoch,
    shared: await currentEpoch(store.kv, nowMs),
  };
  const map = cacheByStore.get(store);
  if (!map) return { hit: false, token };

  const key = makeCacheKey(principalId, teamId);
  const entry = map.get(key);
  if (!entry) return { hit: false, token };

  if (
    entry.token.local !== token.local ||
    entry.token.shared !== token.shared ||
    entry.expiresAt <= nowMs
  ) {
    map.delete(key);
    return { hit: false, token };
  }

  // Refresh LRU insertion order
  map.delete(key);
  map.set(key, entry);
  return { hit: true, value: entry.value, token };
}

export function setCachedPrivilege(
  store: MetadataStore,
  principalId: string,
  teamId: string,
  value: EffectivePrivileges | null,
  token: CacheToken,
  nowMs: number = Date.now(),
): void {
  const ttlMs = resolveRbacCacheTtlMs();
  if (ttlMs === 0) return;

  let map = cacheByStore.get(store);
  if (!map) {
    map = new Map<string, PrivilegeCacheEntry>();
    cacheByStore.set(store, map);
  }

  const key = makeCacheKey(principalId, teamId);
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_CACHE_ENTRIES_PER_STORE) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }

  map.set(key, {
    token,
    expiresAt: nowMs + ttlMs,
    value,
  });
}

/**
 * Invalidates this process at once and every other replica through the shared
 * epoch counter (they notice within `CBT_RBAC_EPOCH_POLL_MS`). Called after
 * teams, roles, memberships, or user records change. A failed bump is logged,
 * not thrown: the write already happened, and other replicas still converge
 * when their entries expire at `CBT_RBAC_CACHE_TTL_MS`.
 */
export async function invalidatePrivilegeCache(kv?: MetaKv): Promise<void> {
  localEpoch += 1;
  if (!kv) return;
  try {
    await bumpSharedEpoch(kv);
  } catch (err) {
    logger.error(
      { err },
      'RBAC epoch bump failed; other replicas apply the change at cache expiry',
    );
  }
}
