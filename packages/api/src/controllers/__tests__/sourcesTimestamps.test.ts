import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import { createSource, updateSource } from '@/controllers/sources';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';

describe('source timestamp expression validation on save (v1.2.1 C2)', () => {
  afterEach(() => setMetadataStoreForTests(null));

  async function setup() {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);
    await store.teams.createInitialAdmin({ name: 'Root' });
    const team = await store.teams.create({ name: 'Acme', roleIds: [] });
    const conn = await store.connections.create(team._id, {
      name: 'CB',
      host: 'couchbase://cb.internal',
      username: 'reader',
      password: 'pw',
    });
    const input = (timestampValueExpression: string) => ({
      kind: SourceKind.Log as const,
      name: 'Logs',
      connection: conn._id,
      from: { databaseName: 'otel', scopeName: 'default', tableName: 'logs' },
      timestampValueExpression,
      defaultTableSelectExpression: 'Timestamp',
    });
    return { team, input };
  }

  it.each([
    'Timestamp',
    'TimestampTime, Timestamp',
    'toDate(Timestamp)',
    '`Event-Time`',
    'resource.ts',
  ])('accepts %j', async expr => {
    const { team, input } = await setup();
    await expect(createSource(team._id, input(expr))).resolves.toBeTruthy();
  });

  it.each([
    'Timestamp) OR (1=1',
    'Timestamp; DROP KEYSPACE `a`.`b`.`c`',
    'Timestamp -- c',
    '(SELECT RAW 1)',
    'Timestamp, x y',
    "Timestamp'",
    '`ts` ) OR (`1',
  ])('rejects %j on create and update', async expr => {
    const { team, input } = await setup();
    await expect(createSource(team._id, input(expr))).rejects.toMatchObject({
      statusCode: 400,
    });
    const ok = await createSource(team._id, input('Timestamp'));
    await expect(
      updateSource(team._id, String(ok.id ?? ok._id), input(expr)),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
