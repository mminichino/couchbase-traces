import {
  keyspace as renderKeyspace,
  quoteIdent,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import type { Keyspace } from '@couchbase-traces/common-utils/dist/couchbase/types';

export const UPLOAD_TS_INDEX_NAME = 'ix_upload_ts';

export type CollectionProvisionErrorCode =
  | 'COLLECTION_NOT_VISIBLE'
  | 'INDEX_NOT_ONLINE'
  | 'PROVISION_FAILED';

export class CollectionProvisionError extends Error {
  constructor(
    readonly code: CollectionProvisionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CollectionProvisionError';
  }
}

type QueryResult = { rows: unknown[] };

/** The slice of the Couchbase SDK `Cluster` that provisioning needs. */
export type ProvisionCluster = {
  query(
    statement: string,
    options?: { parameters?: Record<string, unknown>; timeout?: number },
  ): Promise<QueryResult>;
  bucket(name: string): {
    collections(): {
      createCollection(spec: {
        name: string;
        scopeName: string;
        maxExpiry?: number;
      }): Promise<unknown>;
      getAllScopes(): Promise<
        { name: string; collections: { name: string }[] }[]
      >;
    };
  };
};

export type ProvisionUploadCollectionOptions = {
  cluster: ProvisionCluster;
  keyspace: Keyspace;
  timestampField: string;
  ttlSeconds?: number;
  timeoutMs: number;
  pollIntervalMs: number;
  /** Injected by tests so the deadline logic runs without real waiting. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const STATEMENT_TIMEOUT_MS = 20_000;

// The query service learns about a new collection from the cluster manifest a
// moment after the management API reports it, so DDL can briefly fail with
// these before succeeding.
const TRANSIENT_DDL_ERROR =
  /keyspace not found|collection not found|scope not found|unknown (collection|scope)|bucket not found|\b1200[34]\b|manifest|not yet (visible|available)/i;

function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause: unknown = (err as { cause?: unknown }).cause;
  const causeText = cause instanceof Error ? ` ${cause.message}` : '';
  return `${err.message}${causeText}`;
}

export function isTransientDdlError(err: unknown): boolean {
  return TRANSIENT_DDL_ERROR.test(errorText(err));
}

const INDEX_NOT_FOUND = /index not found|\bindex_not_found\b/i;

function isIndexNotFound(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'IndexNotFoundError') ||
    INDEX_NOT_FOUND.test(errorText(err))
  );
}

const defaultSleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Creates the upload collection and leaves it ready to query: visible to both
 * the management API and the query service, with the timestamp index online and
 * no primary index. Each step is bounded by one shared deadline, so a stuck
 * cluster fails with a clear error rather than hanging the import.
 *
 * Idempotent: an existing collection or index is reused.
 */
export async function provisionUploadCollection(
  opts: ProvisionUploadCollectionOptions,
): Promise<void> {
  const { cluster, keyspace: ks } = opts;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const deadline = now() + opts.timeoutMs;
  const path = `${ks.bucket}.${ks.scope}.${ks.collection}`;
  const ksSql = renderKeyspace(ks);

  const failIfExpired = (
    code: CollectionProvisionErrorCode,
    what: string,
    lastError: string | undefined,
  ): void => {
    if (now() < deadline) return;
    throw new CollectionProvisionError(
      code,
      `Timed out after ${opts.timeoutMs} ms waiting for ${what} (${path})${
        lastError ? `: ${lastError}` : ''
      }`,
    );
  };

  async function poll(
    code: CollectionProvisionErrorCode,
    what: string,
    check: () => Promise<boolean>,
  ): Promise<void> {
    let lastError: string | undefined;
    for (;;) {
      try {
        if (await check()) return;
        lastError = undefined;
      } catch (err) {
        lastError = errorText(err);
      }
      failIfExpired(code, what, lastError);
      await sleep(opts.pollIntervalMs);
    }
  }

  async function runDdl(statement: string): Promise<void> {
    let lastError: string | undefined;
    for (;;) {
      try {
        await cluster.query(statement, { timeout: STATEMENT_TIMEOUT_MS });
        return;
      } catch (err) {
        if (!isTransientDdlError(err)) {
          throw new CollectionProvisionError(
            'PROVISION_FAILED',
            `Could not prepare collection ${path}: ${errorText(err)}`,
          );
        }
        lastError = errorText(err);
      }
      failIfExpired('COLLECTION_NOT_VISIBLE', 'the query service', lastError);
      await sleep(opts.pollIntervalMs);
    }
  }

  try {
    await cluster
      .bucket(ks.bucket)
      .collections()
      .createCollection({
        name: ks.collection,
        scopeName: ks.scope,
        ...(opts.ttlSeconds ? { maxExpiry: opts.ttlSeconds } : {}),
      });
  } catch (err) {
    if (!(err instanceof Error && err.name === 'CollectionExistsError')) {
      throw new CollectionProvisionError(
        'PROVISION_FAILED',
        `Could not create collection ${path}: ${errorText(err)}`,
      );
    }
  }

  await poll(
    'COLLECTION_NOT_VISIBLE',
    'the collection to be listed',
    async () => {
      const scopes = await cluster
        .bucket(ks.bucket)
        .collections()
        .getAllScopes();
      return scopes.some(
        s =>
          s.name === ks.scope &&
          s.collections.some(c => c.name === ks.collection),
      );
    },
  );

  await poll(
    'COLLECTION_NOT_VISIBLE',
    'the query service to see the collection',
    async () => {
      const res = await cluster.query(
        'SELECT RAW COUNT(1) FROM system:keyspaces AS `k` WHERE `k`.`bucket` = $bucket AND `k`.`scope` = $scope AND `k`.`name` = $collection',
        {
          parameters: {
            bucket: ks.bucket,
            scope: ks.scope,
            collection: ks.collection,
          },
          timeout: STATEMENT_TIMEOUT_MS,
        },
      );
      return Number(res.rows[0]) > 0;
    },
  );

  // Create the secondary index before dropping the primary one so the
  // collection is never left without an index. Couchbase builds a plain
  // (non-deferred) index synchronously, so there is no separate build step.
  await runDdl(
    `CREATE INDEX IF NOT EXISTS ${quoteIdent(UPLOAD_TS_INDEX_NAME)} ON ${ksSql}(${quoteIdent(opts.timestampField)} DESC)`,
  );
  // A just-created collection has no primary index. On a slow cluster the index
  // service can answer "index not found" even with IF EXISTS, which already
  // means there is nothing to drop.
  try {
    await runDdl(`DROP PRIMARY INDEX IF EXISTS ON ${ksSql}`);
  } catch (err) {
    if (!isIndexNotFound(err)) throw err;
  }

  await poll(
    'INDEX_NOT_ONLINE',
    'the timestamp index to come online',
    async () => {
      const params = {
        bucket: ks.bucket,
        scope: ks.scope,
        collection: ks.collection,
        indexName: UPLOAD_TS_INDEX_NAME,
      };
      const base =
        'FROM system:indexes AS `i` WHERE `i`.`bucket_id` = $bucket AND `i`.`scope_id` = $scope AND `i`.`keyspace_id` = $collection';
      const [state, primary] = await Promise.all([
        cluster.query(
          `SELECT RAW \`i\`.\`state\` ${base} AND \`i\`.\`name\` = $indexName`,
          {
            parameters: params,
            timeout: STATEMENT_TIMEOUT_MS,
          },
        ),
        cluster.query(
          `SELECT RAW COUNT(1) ${base} AND \`i\`.\`is_primary\` = TRUE`,
          {
            parameters: params,
            timeout: STATEMENT_TIMEOUT_MS,
          },
        ),
      ]);
      return state.rows[0] === 'online' && Number(primary.rows[0]) === 0;
    },
  );
}
