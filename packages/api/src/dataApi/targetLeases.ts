import {
  clusterCache,
  type ClusterLease,
} from '@couchbase-traces/common-utils/dist/couchbase/node';
import {
  keyspace as renderKeyspace,
  quoteIdent,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import type { Keyspace } from '@couchbase-traces/common-utils/dist/couchbase/types';
import { type Collection, QueryScanConsistency } from 'couchbase';

import { getCouchbaseConnectionLoader } from '@/dataClient';
import type { SourceDocument } from '@/metadata/schemas/source';

import { primaryTimestampField } from './timestampAndRls';

export function resolveSourcePrimaryKeyspace(source: SourceDocument): Keyspace {
  const bucket = source.from.databaseName.trim();
  const rawTable = source.from.tableName.trim();
  if (!source.from.scopeName && rawTable.includes('.')) {
    const [s, c] = rawTable.split('.', 2);
    if (s && c) return { bucket, scope: s, collection: c };
  }
  return {
    bucket,
    scope: source.from.scopeName?.trim() || 'default',
    collection: rawTable,
  };
}

export async function leaseSourceQueryCluster(
  source: SourceDocument,
): Promise<ClusterLease> {
  const conn = await getCouchbaseConnectionLoader()(String(source.connection));
  return clusterCache.lease(conn);
}

export async function leaseSourceCollection(source: SourceDocument): Promise<{
  lease: ClusterLease;
  collection: Collection;
  keyspace: Keyspace;
}> {
  const baseConn = await getCouchbaseConnectionLoader()(
    String(source.connection),
  );
  const kvUser =
    process.env.CBT_DATA_API_KV_USER ||
    process.env.CBT_COUCHBASE_INGEST_USER ||
    process.env.CBT_TEST_COUCHBASE_RBAC_ADMIN_USER ||
    process.env.CBT_COUCHBASE_ADMIN_USER;
  const kvPassword =
    process.env.CBT_DATA_API_KV_PASSWORD ||
    process.env.CBT_COUCHBASE_INGEST_PASSWORD ||
    process.env.CBT_TEST_COUCHBASE_RBAC_ADMIN_PASSWORD ||
    process.env.CBT_COUCHBASE_ADMIN_PASSWORD;
  const queryUser = process.env.CBT_COUCHBASE_QUERY_USER || 'cbt_query';
  const useKvCreds =
    Boolean(kvUser && kvPassword) &&
    (baseConn.username === queryUser || baseConn.username.endsWith('_query'));
  const conn = useKvCreds
    ? {
        ...baseConn,
        id: `${baseConn.id}:kv:${kvUser}`,
        username: kvUser!,
        password: kvPassword!,
      }
    : baseConn;
  const lease = await clusterCache.lease(conn);
  const ks = resolveSourcePrimaryKeyspace(source);
  const collection = lease.cluster
    .bucket(ks.bucket)
    .scope(ks.scope)
    .collection(ks.collection);
  return { lease, collection, keyspace: ks };
}

export async function refreshKeyspaceIfRequested(
  source: SourceDocument,
  refreshParam: unknown,
): Promise<void> {
  if (
    refreshParam !== 'true' &&
    refreshParam !== true &&
    refreshParam !== 'wait_for' &&
    refreshParam !== ''
  ) {
    return;
  }
  const conn = await getCouchbaseConnectionLoader()(String(source.connection));
  const lease = await clusterCache.lease(conn);
  try {
    const ks = resolveSourcePrimaryKeyspace(source);
    const tsField = primaryTimestampField(source);
    await lease.cluster.query(
      `SELECT RAW COUNT(1) FROM ${renderKeyspace(ks)} AS \`d\` WHERE \`d\`.${quoteIdent(tsField)} IS NOT MISSING`,
      {
        scanConsistency: QueryScanConsistency.RequestPlus,
        timeout: 15_000,
      },
    );
  } finally {
    lease.release();
  }
}
