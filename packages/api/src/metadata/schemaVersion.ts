import {
  isSchemaNewer,
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
  type MetadataSchemaDoc,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import { v4 as uuidv4 } from 'uuid';

import { MigrationLeaseError, SchemaVersionError } from '@/metadata/errors';
import { migrateV1ToV2MultiTeam } from '@/metadata/migrations/v2MultiTeam';
import { migrateV2ToV3RbacRoles } from '@/metadata/migrations/v3RbacRoles';
import { migrateV3ToV4SourceAliases } from '@/metadata/migrations/v4SourceAliases';
import { backfillAlertRunAs } from '@/metadata/migrations/v7AlertRunAs';
import { reencryptStoredSecrets } from '@/metadata/migrations/v7Secrets';
import { migrateRowFiltersToTeamIds } from '@/metadata/migrations/v7TeamIdFilters';
import type { Lease, MetadataStore, MetaKv } from '@/metadata/types';

export { METADATA_SCHEMA_VERSION };

const MIGRATION_LEASE_WAIT_MS = 30_000;

export async function readSchemaVersion(kv: MetaKv): Promise<number | null> {
  const doc = await kv.get<MetadataSchemaDoc>('system', METADATA_SCHEMA_KEY);
  const version = doc?.value.schemaVersion;
  return typeof version === 'number' ? version : null;
}

/**
 * Startup gate (plan D8): refuses to run against a bucket a newer release
 * wrote. Returns the stored version, or null when the marker is absent
 * (fresh bucket; provisioning writes it).
 */
export async function assertSchemaVersion(
  kv: MetaKv,
  code: number = METADATA_SCHEMA_VERSION,
): Promise<number | null> {
  const stored = await readSchemaVersion(kv);
  if (stored != null && isSchemaNewer(stored, code)) {
    throw new SchemaVersionError(stored, code);
  }
  return stored;
}

/** For the memory store and tests; production writes go through setup. */
export async function writeSchemaVersion(
  kv: MetaKv,
  now: Date = new Date(),
  appVersion?: string,
): Promise<void> {
  const prior = await kv.get<MetadataSchemaDoc>('system', METADATA_SCHEMA_KEY);
  const doc: MetadataSchemaDoc = {
    schemaVersion: METADATA_SCHEMA_VERSION,
    appVersion,
    provisionedAt: prior?.value.provisionedAt ?? now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await kv.upsert('system', METADATA_SCHEMA_KEY, doc);
}

/**
 * Runs forward schema migrations when `meta::schema` is older than
 * `METADATA_SCHEMA_VERSION`, coordinated under a cluster lease so multi-pod
 * upgrades do not step on each other.
 */
export async function runPendingMigrations(
  store: MetadataStore,
  o: {
    now?: () => Date;
    appVersion?: string;
    logger?: { info: (obj: object, msg: string) => void };
    /** How long to wait for another instance's lease before failing. */
    leaseWaitMs?: number;
  } = {},
): Promise<number> {
  const now = o.now ?? (() => new Date());
  const stored = await assertSchemaVersion(store.kv);
  if (stored === METADATA_SCHEMA_VERSION) return METADATA_SCHEMA_VERSION;
  if (stored === null) {
    await writeSchemaVersion(store.kv, now(), o.appVersion);
    return METADATA_SCHEMA_VERSION;
  }

  const owner = `mig-${uuidv4()}`;
  const waitMs = o.leaseWaitMs ?? MIGRATION_LEASE_WAIT_MS;
  const deadline = Date.now() + waitMs;
  let lease = await store.locks.acquire('schema_migration', 60_000, owner);
  while (!lease && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
    // Another instance may have finished the upgrade while we waited.
    const rechecked = await assertSchemaVersion(store.kv);
    if (rechecked === METADATA_SCHEMA_VERSION) return METADATA_SCHEMA_VERSION;
    lease = await store.locks.acquire('schema_migration', 60_000, owner);
  }
  // Running unleased would let two pods rewrite the same documents at once.
  if (!lease) throw new MigrationLeaseError(waitMs);
  let held: Lease = lease;

  // Steps page through large collections, so extend the lease between them
  // rather than trusting one 60s TTL to cover the whole upgrade.
  const renew = async () => {
    const next = await store.locks.renew(held, 60_000);
    if (!next) {
      throw new Error(
        'Lost the schema migration lease mid-upgrade; restart to resume (every step is idempotent).',
      );
    }
    held = next;
  };

  try {
    // The holder may have finished between our last check and the acquire.
    const current = (await assertSchemaVersion(store.kv)) ?? 1;
    if (current === METADATA_SCHEMA_VERSION) return METADATA_SCHEMA_VERSION;
    if (current < 2) {
      const stats = await migrateV1ToV2MultiTeam(store, now);
      o.logger?.info(
        stats,
        'Completed metadata migration v1 -> v2 (multi-team workspaces)',
      );
    }
    await renew();
    if (current < 3) {
      const stats = await migrateV2ToV3RbacRoles(store, now);
      o.logger?.info(
        stats,
        'Completed metadata migration v2 -> v3 (RBAC roles & org API keys)',
      );
    }
    await renew();
    if (current < 4) {
      const stats = await migrateV3ToV4SourceAliases(store, now);
      o.logger?.info(
        stats,
        'Completed metadata migration v3 -> v4 (source aliases)',
      );
    }
    // v7 -> v8 only added the `upload_chunks` collection (provisioning creates
    // it), so it has no data step either.
    // v4 -> v5 (reporting) and v5 -> v6 (SSO) only added collections, indexes
    // and optional fields that Zod read defaults cover; neither rewrites an
    // existing document, so they have no data step. Do not add one here
    // without a new version number.
    await renew();
    if (current < 7) {
      const runAs = await backfillAlertRunAs(store);
      o.logger?.info(
        runAs,
        'Completed metadata migration v6 -> v7 step: alert runAs backfill',
      );
      await renew();
      const filters = await migrateRowFiltersToTeamIds(store, now);
      o.logger?.info(
        filters,
        'Completed metadata migration v6 -> v7 step: row filter team ids',
      );
      await renew();
      const secrets = await reencryptStoredSecrets(store);
      o.logger?.info(
        secrets,
        'Completed metadata migration v6 -> v7 step: secret re-encryption',
      );
    }
    await writeSchemaVersion(store.kv, now(), o.appVersion);
    return METADATA_SCHEMA_VERSION;
  } finally {
    await store.locks.release(held);
  }
}
