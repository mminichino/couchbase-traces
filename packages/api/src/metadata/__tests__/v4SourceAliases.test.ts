import {
  METADATA_SCHEMA_KEY,
  METADATA_SCHEMA_VERSION,
} from '@couchbase-traces/common-utils/dist/couchbase/metadataKeyspace';
import {
  slugifySourceAlias,
  SOURCE_ALIAS_REGEX,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import { DuplicateKeyError } from '@/metadata/errors';
import { newId } from '@/metadata/ids';
import { runPendingMigrations } from '@/metadata/schemaVersion';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { resolveUnique } from '@/metadata/unique';

describe('Phase A5: schema v4 source aliases & data_tasks repository', () => {
  it('slugifies source names and validates SOURCE_ALIAS_REGEX', () => {
    expect(slugifySourceAlias('Production Logs!')).toBe('production-logs');
    expect(slugifySourceAlias('---')).toBe('source');
    expect(SOURCE_ALIAS_REGEX.test('app-logs_2026.01')).toBe(true);
    expect(SOURCE_ALIAS_REGEX.test('_leading')).toBe(false);
    expect(SOURCE_ALIAS_REGEX.test('UpperCase')).toBe(false);
  });

  it('migrates v3 -> v4 idempotently, deduplicating colliding source slugs per team', async () => {
    const now = () => new Date('2026-12-05T10:00:00.000Z');
    const store = createMemoryStore({ now });

    await store.kv.upsert('system', METADATA_SCHEMA_KEY, {
      schemaVersion: 3,
      provisionedAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    const teamA = newId();
    const teamB = newId();
    const connId = newId();

    const s1 = '000000000000000000000001';
    const s2 = '000000000000000000000002';
    const s3 = '000000000000000000000003';

    await store.kv.insert('sources', s1, {
      kind: SourceKind.Log,
      team: teamA,
      connection: connId,
      name: 'App Logs!',
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    await store.kv.insert('sources', s2, {
      kind: SourceKind.Log,
      team: teamA,
      connection: connId,
      name: 'App  Logs???', // same slug in teamA -> 'app-logs-2'
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
      createdAt: '2026-12-01T00:01:00.000Z',
      updatedAt: '2026-12-01T00:01:00.000Z',
    });
    await store.kv.insert('sources', s3, {
      kind: SourceKind.Log,
      team: teamB,
      connection: connId,
      name: 'App Logs!', // different team -> 'app-logs'
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
      createdAt: '2026-12-01T00:02:00.000Z',
      updatedAt: '2026-12-01T00:02:00.000Z',
    });

    const schemaRes = await runPendingMigrations(store, { now });
    expect(schemaRes).toBe(METADATA_SCHEMA_VERSION);
    expect(METADATA_SCHEMA_VERSION).toBe(5);

    const migrated1 = await store.sources.getByAlias(teamA, 'app-logs');
    const migrated2 = await store.sources.getByAlias(teamA, 'app-logs-2');
    const migrated3 = await store.sources.getByAlias(teamB, 'app-logs');
    expect(migrated1?._id).toBe(s1);
    expect(migrated2?._id).toBe(s2);
    expect(migrated3?._id).toBe(s3);
    expect(
      await resolveUnique(store.kv, 'source_alias', [teamA, 'app-logs']),
    ).toBe(s1);
    expect(
      await resolveUnique(store.kv, 'source_alias', [teamA, 'app-logs-2']),
    ).toBe(s2);

    // Re-running is a no-op
    const rerun = await runPendingMigrations(store, { now });
    expect(rerun).toBe(METADATA_SCHEMA_VERSION);
  });

  it('enforces per-team source alias uniqueness on create/replace/delete', async () => {
    const store = createMemoryStore();
    const teamA = newId();
    const teamB = newId();
    const connId = newId();

    const baseSource = {
      kind: SourceKind.Log as const,
      name: 'Primary Logs',
      alias: 'primary-logs',
      connection: connId,
      from: {
        databaseName: 'otel',
        scopeName: 'default',
        tableName: 'otel_logs',
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, Body',
    };

    const createdA = await store.sources.create(teamA, baseSource);
    expect(createdA.alias).toBe('primary-logs');

    // Duplicate alias in same team fails with DuplicateKeyError
    await expect(
      store.sources.create(teamA, { ...baseSource, name: 'Other Name' }),
    ).rejects.toBeInstanceOf(DuplicateKeyError);

    // Same alias in another team succeeds
    const createdB = await store.sources.create(teamB, baseSource);
    expect(createdB.alias).toBe('primary-logs');

    // Renaming alias releases old unique lock
    await store.sources.replace(teamA, createdA._id, {
      ...baseSource,
      alias: 'renamed-logs',
    });
    expect(await store.sources.getByAlias(teamA, 'primary-logs')).toBeNull();
    expect((await store.sources.getByAlias(teamA, 'renamed-logs'))?._id).toBe(
      createdA._id,
    );

    // Deleting source releases alias lock so it can be reused
    await store.sources.delete(teamA, createdA._id);
    const recreated = await store.sources.create(teamA, {
      ...baseSource,
      alias: 'renamed-logs',
    });
    expect(recreated.alias).toBe('renamed-logs');
  });

  it('manages async Data API tasks lifecycle (create, progress, cancel, team isolation)', async () => {
    const store = createMemoryStore();
    const teamA = newId();
    const teamB = newId();
    const userId = newId();

    const task = await store.dataTasks.create({
      team: teamA,
      createdBy: userId,
      action: 'indices:data/write/delete/byquery',
      description: 'delete_by_query [app-logs]',
      targets: ['app-logs'],
    });
    expect(task.completed).toBe(false);
    expect(task.cancelRequested).toBe(false);
    expect(await store.dataTasks.get(teamB, task._id)).toBeNull();

    const updated = await store.dataTasks.updateProgress(teamA, task._id, {
      runningTimeNanos: 5_000_000,
      status: {
        total: 100,
        updated: 0,
        created: 0,
        deleted: 40,
        batches: 1,
        version_conflicts: 0,
        noops: 0,
        retries: { bulk: 0, search: 0 },
      },
    });
    expect(updated?.status.deleted).toBe(40);

    const cancelled = await store.dataTasks.requestCancel(teamA, task._id);
    expect(cancelled?.cancelRequested).toBe(true);

    const listed = await store.dataTasks.listByTeam(teamA);
    expect(listed).toHaveLength(1);
  });
});
