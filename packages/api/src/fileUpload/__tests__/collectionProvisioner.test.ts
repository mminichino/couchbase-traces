import {
  CollectionProvisionError,
  type ProvisionCluster,
  provisionUploadCollection,
} from '@/fileUpload/collectionProvisioner';

/** Awaits a rejection and narrows it to the provisioner's error type. */
async function provisionError(
  promise: Promise<unknown>,
): Promise<CollectionProvisionError> {
  const err = await promise.catch((e: unknown) => e);
  if (!(err instanceof CollectionProvisionError)) {
    throw new Error(`expected CollectionProvisionError, got ${String(err)}`);
  }
  return err;
}

type Query = { sql: string; parameters?: Record<string, unknown> };

type FakeOptions = {
  /** Polls of getAllScopes that must happen before the collection is listed. */
  scopesHiddenFor?: number;
  /** Polls of system:keyspaces before the query service sees the collection. */
  keyspacesHiddenFor?: number;
  /** CREATE INDEX attempts that fail with a transient "keyspace not found". */
  createIndexTransientFailures?: number;
  createIndexError?: Error;
  dropPrimaryError?: Error;
  createCollectionError?: Error;
  /** Polls of system:indexes before the index reports online. */
  indexBuildingFor?: number;
  primaryIndexLingers?: boolean;
  queryFailsWith?: Error;
};

function createFake(opts: FakeOptions = {}) {
  const log: string[] = [];
  const queries: Query[] = [];
  const created: Record<string, unknown>[] = [];
  let scopePolls = 0;
  let keyspacePolls = 0;
  let indexPolls = 0;
  let createIndexAttempts = 0;

  const cluster: ProvisionCluster = {
    async query(sql, options) {
      queries.push({ sql, parameters: options?.parameters });
      if (opts.queryFailsWith) throw opts.queryFailsWith;
      if (sql.includes('FROM system:keyspaces')) {
        log.push('keyspaces');
        return {
          rows: [keyspacePolls++ < (opts.keyspacesHiddenFor ?? 0) ? 0 : 1],
        };
      }
      if (sql.includes('FROM system:indexes')) {
        if (sql.includes('is_primary')) {
          return { rows: [opts.primaryIndexLingers ? 1 : 0] };
        }
        log.push('indexes');
        return {
          rows: [
            indexPolls++ < (opts.indexBuildingFor ?? 0) ? 'building' : 'online',
          ],
        };
      }
      if (sql.startsWith('CREATE INDEX')) {
        log.push('create-index');
        if (opts.createIndexError) throw opts.createIndexError;
        if (createIndexAttempts++ < (opts.createIndexTransientFailures ?? 0)) {
          throw new Error(
            'Keyspace not found in CB datastore: default:otel.s.c',
          );
        }
        return { rows: [] };
      }
      if (sql.startsWith('DROP PRIMARY INDEX')) {
        log.push('drop-primary');
        if (opts.dropPrimaryError) throw opts.dropPrimaryError;
        return { rows: [] };
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
    bucket: () => ({
      collections: () => ({
        async createCollection(spec) {
          log.push('create-collection');
          created.push(spec);
          if (opts.createCollectionError) throw opts.createCollectionError;
        },
        async getAllScopes() {
          log.push('scopes');
          const visible = scopePolls++ >= (opts.scopesHiddenFor ?? 0);
          return [
            {
              name: 'default',
              collections: visible ? [{ name: 'u_team_logs' }] : [],
            },
          ];
        },
      }),
    }),
  };

  return { cluster, log, queries, created };
}

function clock() {
  let t = 0;
  let sleeps = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps++;
      t += ms;
    },
    sleeps: () => sleeps,
  };
}

const KEYSPACE = {
  bucket: 'otel',
  scope: 'default',
  collection: 'u_team_logs',
};

function run(
  fake: ReturnType<typeof createFake>,
  extra: Record<string, unknown> = {},
) {
  const c = clock();
  const promise = provisionUploadCollection({
    cluster: fake.cluster,
    keyspace: KEYSPACE,
    timestampField: 'Timestamp',
    timeoutMs: 10_000,
    pollIntervalMs: 100,
    now: c.now,
    sleep: c.sleep,
    ...extra,
  });
  return { promise, clock: c };
}

describe('provisionUploadCollection', () => {
  it('creates, waits for visibility, indexes, drops the primary index and verifies', async () => {
    const fake = createFake();
    await run(fake).promise;

    expect(fake.log).toEqual([
      'create-collection',
      'scopes',
      'keyspaces',
      'create-index',
      'drop-primary',
      'indexes',
    ]);
    const statements = fake.queries.map(q => q.sql);
    expect(statements).toContain(
      'CREATE INDEX IF NOT EXISTS `ix_upload_ts` ON `otel`.`default`.`u_team_logs`(`Timestamp` DESC)',
    );
    expect(statements).toContain(
      'DROP PRIMARY INDEX IF EXISTS ON `otel`.`default`.`u_team_logs`',
    );
    expect(statements.some(s => s.includes('CREATE PRIMARY INDEX'))).toBe(
      false,
    );
  });

  it('passes values as named parameters, never inline', async () => {
    const fake = createFake();
    await run(fake).promise;
    const catalog = fake.queries.filter(q => q.sql.includes('system:'));
    expect(catalog.length).toBeGreaterThanOrEqual(3);
    for (const q of catalog) {
      expect(q.sql).not.toContain('u_team_logs');
      expect(q.parameters).toMatchObject({
        bucket: 'otel',
        scope: 'default',
        collection: 'u_team_logs',
      });
    }
  });

  it('forwards the collection TTL as maxExpiry', async () => {
    const fake = createFake();
    await run(fake, { ttlSeconds: 3600 }).promise;
    expect(fake.created).toEqual([
      { name: 'u_team_logs', scopeName: 'default', maxExpiry: 3600 },
    ]);
  });

  it('polls until the management API lists the collection', async () => {
    const fake = createFake({ scopesHiddenFor: 3 });
    const { promise, clock: c } = run(fake);
    await promise;
    expect(fake.log.filter(e => e === 'scopes')).toHaveLength(4);
    expect(c.sleeps()).toBe(3);
    expect(fake.log.indexOf('create-index')).toBeGreaterThan(
      fake.log.lastIndexOf('scopes'),
    );
  });

  it('polls until the query service sees the collection before creating the index', async () => {
    const fake = createFake({ keyspacesHiddenFor: 2 });
    await run(fake).promise;
    expect(fake.log.filter(e => e === 'keyspaces')).toHaveLength(3);
    expect(fake.log.indexOf('create-index')).toBeGreaterThan(
      fake.log.lastIndexOf('keyspaces'),
    );
  });

  it('retries CREATE INDEX while the keyspace is not yet known', async () => {
    const fake = createFake({ createIndexTransientFailures: 2 });
    await run(fake).promise;
    expect(fake.log.filter(e => e === 'create-index')).toHaveLength(3);
    expect(fake.log.indexOf('drop-primary')).toBeGreaterThan(
      fake.log.lastIndexOf('create-index'),
    );
  });

  it('waits for the index to come online', async () => {
    const fake = createFake({ indexBuildingFor: 4 });
    await run(fake).promise;
    expect(fake.log.filter(e => e === 'indexes')).toHaveLength(5);
  });

  it('tolerates an existing collection so a retry is idempotent', async () => {
    const fake = createFake({
      createCollectionError: Object.assign(new Error('exists'), {
        name: 'CollectionExistsError',
      }),
    });
    await expect(run(fake).promise).resolves.toBeUndefined();
  });

  it('fails fast on a non-transient create error', async () => {
    const fake = createFake({
      createCollectionError: new Error('no permission'),
    });
    const err = await provisionError(run(fake).promise);
    expect(err.code).toBe('PROVISION_FAILED');
    expect(err.message).toContain('no permission');
    expect(fake.queries).toHaveLength(0);
  });

  it('treats "index not found" on the primary drop as nothing to drop', async () => {
    const fake = createFake({
      dropPrimaryError: new Error('index not found index_not_found (17)'),
    });
    await expect(run(fake).promise).resolves.toBeUndefined();
    expect(fake.log).toContain('indexes');
  });

  it('fails fast on a non-transient DDL error without retrying', async () => {
    const fake = createFake({ createIndexError: new Error('Access denied') });
    const { promise, clock: c } = run(fake);
    const err = await provisionError(promise);
    expect(err.code).toBe('PROVISION_FAILED');
    expect(fake.log.filter(e => e === 'create-index')).toHaveLength(1);
    expect(fake.log).not.toContain('drop-primary');
    expect(c.sleeps()).toBe(0);
  });

  it('times out with a clear error when the collection never becomes visible', async () => {
    const fake = createFake({ scopesHiddenFor: Number.POSITIVE_INFINITY });
    const { promise, clock: c } = run(fake, { timeoutMs: 1000 });
    const err = await provisionError(promise);
    expect(err.code).toBe('COLLECTION_NOT_VISIBLE');
    expect(err.message).toContain('Timed out after 1000 ms');
    expect(err.message).toContain('otel.default.u_team_logs');
    expect(c.sleeps()).toBeLessThanOrEqual(11);
    expect(fake.queries).toHaveLength(0);
  });

  it('times out when the query service never sees the collection and reports the last error', async () => {
    const fake = createFake({
      queryFailsWith: new Error('service unavailable'),
    });
    const err = await provisionError(run(fake, { timeoutMs: 500 }).promise);
    expect(err.code).toBe('COLLECTION_NOT_VISIBLE');
    expect(err.message).toContain('service unavailable');
  });

  it('times out when the index never comes online', async () => {
    const fake = createFake({ indexBuildingFor: Number.POSITIVE_INFINITY });
    const err = await provisionError(run(fake, { timeoutMs: 500 }).promise);
    expect(err.code).toBe('INDEX_NOT_ONLINE');
  });

  it('fails when a primary index is still present after the drop', async () => {
    const fake = createFake({ primaryIndexLingers: true });
    const err = await provisionError(run(fake, { timeoutMs: 500 }).promise);
    expect(err.code).toBe('INDEX_NOT_ONLINE');
  });

  it('rejects an identifier containing a backtick before issuing DDL', async () => {
    const fake = createFake();
    await expect(
      run(fake, { timestampField: 'ts`; DROP' }).promise,
    ).rejects.toThrow(/backtick/);
    expect(fake.log).not.toContain('create-index');
  });
});
