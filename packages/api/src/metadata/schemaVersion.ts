import {
  isSchemaNewer,
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
  type MetadataSchemaDoc,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import { v4 as uuidv4 } from 'uuid';

import { SchemaVersionError } from '@/metadata/errors';
import { migrateV1ToV2MultiTeam } from '@/metadata/migrations/v2MultiTeam';
import { migrateV2ToV3RbacRoles } from '@/metadata/migrations/v3RbacRoles';
import { migrateV3ToV4SourceAliases } from '@/metadata/migrations/v4SourceAliases';
import type { MetadataStore, MetaKv } from '@/metadata/types';

export { METADATA_SCHEMA_VERSION };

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
  const deadline = Date.now() + 30_000;
  let lease = await store.locks.acquire('schema_migration', 60_000, owner);
  while (!lease && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
    const rechecked = await assertSchemaVersion(store.kv);
    if (rechecked === METADATA_SCHEMA_VERSION) return METADATA_SCHEMA_VERSION;
    lease = await store.locks.acquire('schema_migration', 60_000, owner);
  }

  try {
    const current = (await assertSchemaVersion(store.kv)) ?? 1;
    if (current < 2) {
      const stats = await migrateV1ToV2MultiTeam(store, now);
      o.logger?.info(
        stats,
        'Completed metadata migration v1 -> v2 (multi-team workspaces)',
      );
    }
    if (current < 3) {
      const stats = await migrateV2ToV3RbacRoles(store, now);
      o.logger?.info(
        stats,
        'Completed metadata migration v2 -> v3 (RBAC roles & org API keys)',
      );
    }
    if (current < 4) {
      const stats = await migrateV3ToV4SourceAliases(store, now);
      o.logger?.info(
        stats,
        'Completed metadata migration v3 -> v4 (source aliases)',
      );
    }
    await writeSchemaVersion(store.kv, now(), o.appVersion);
    return METADATA_SCHEMA_VERSION;
  } finally {
    if (lease) await store.locks.release(lease);
  }
}
