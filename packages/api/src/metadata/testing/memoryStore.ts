import { KvLockService } from '@/metadata/lock';
import { createRepositories } from '@/metadata/repos';
import { MemoryAlertQueries } from '@/metadata/testing/memoryAlertQueries';
import { MemoryFind } from '@/metadata/testing/memoryFind';
import { MemoryKv } from '@/metadata/testing/memoryKv';
import { MemoryTransactions } from '@/metadata/testing/memoryTx';
import type { MetadataReadiness, MetadataStore } from '@/metadata/types';
import { invalidatePrivilegeCache } from '@/rbac/privilegeCache';
import { resetEpochState } from '@/rbac/privilegeEpoch';

export type MemoryStore = MetadataStore & { kv: MemoryKv; reset(): void };

/**
 * In-memory MetadataStore for unit tests. Entity repositories are added here
 * in the same phase that adds them to the Couchbase store (C1–C4), and both
 * run testing/contract.ts.
 */
export function createMemoryStore(
  o: { now?: () => Date; kv?: MemoryKv } = {},
): MemoryStore {
  // `kv` lets a second store stand in for another replica of the same data.
  const kv = o.kv ?? new MemoryKv(o.now);
  const find = new MemoryFind(kv);
  const tx = new MemoryTransactions(kv, find);
  const alertQueries = new MemoryAlertQueries(kv);
  let state: MetadataReadiness = { ready: true, state: 'ready' };
  return {
    kv,
    find,
    tx,
    alertQueries,
    ...createRepositories({ kv, find, tx, queries: alertQueries, now: o.now }),
    locks: new KvLockService(kv, o.now),
    readiness: () => state,
    close: async () => {
      state = { ready: false, state: 'closed' };
    },
    reset: () => {
      kv.clear();
      resetEpochState(kv);
      void invalidatePrivilegeCache();
      state = { ready: true, state: 'ready' };
    },
  };
}
