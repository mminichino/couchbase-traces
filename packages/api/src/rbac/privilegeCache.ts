import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';

import type { MetadataStore } from '@/metadata/types';

const DEFAULT_RBAC_CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES_PER_STORE = 2_000;

type PrivilegeCacheEntry = {
  epoch: number;
  expiresAt: number;
  value: EffectivePrivileges | null;
};

const cacheByStore = new WeakMap<
  MetadataStore,
  Map<string, PrivilegeCacheEntry>
>();
let globalCacheEpoch = 1;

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

export function getCachedPrivilege(
  store: MetadataStore,
  principalId: string,
  teamId: string,
  nowMs: number = Date.now(),
): { hit: true; value: EffectivePrivileges | null } | { hit: false } {
  if (resolveRbacCacheTtlMs() === 0) {
    return { hit: false };
  }
  const map = cacheByStore.get(store);
  if (!map) return { hit: false };

  const key = makeCacheKey(principalId, teamId);
  const entry = map.get(key);
  if (!entry) return { hit: false };

  if (entry.epoch !== globalCacheEpoch || entry.expiresAt <= nowMs) {
    map.delete(key);
    return { hit: false };
  }

  // Refresh LRU insertion order
  map.delete(key);
  map.set(key, entry);
  return { hit: true, value: entry.value };
}

export function setCachedPrivilege(
  store: MetadataStore,
  principalId: string,
  teamId: string,
  value: EffectivePrivileges | null,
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
    epoch: globalCacheEpoch,
    expiresAt: nowMs + ttlMs,
    value,
  });
}

/**
 * O(1) local cache invalidation triggered automatically whenever teams, roles,
 * memberships, or user records are mutated.
 */
export function invalidatePrivilegeCache(): void {
  globalCacheEpoch += 1;
}
