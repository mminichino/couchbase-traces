import { clusterCache } from '@couchbase-traces/common-utils/dist/couchbase/node';
import {
  keyspace as renderKeyspace,
  quoteIdent,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import {
  type EffectivePrivileges,
  hasFeature,
  resolveSourceAccess,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  SOURCE_ALIAS_REGEX,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import * as appConfig from '@/config';
import { getCouchbaseConnectionLoader } from '@/dataClient';
import { getMetadataStore } from '@/metadata';
import type { SourceDocument } from '@/metadata/schemas/source';
import { recordAudit } from '@/rbac/audit';

import { getDataApiConfig } from './config';
import type { TargetOperationKind } from './targetResolver';

function collectionNameForAutoSource(teamId: string, alias: string): string {
  const cleanTeam = teamId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
  const cleanAlias = alias
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .slice(0, 20);
  // Couchbase collection names are capped at 30 bytes
  return `d_${cleanTeam}_${cleanAlias}`.slice(0, 30);
}

export async function maybeAutoCreateSource(
  teamId: string,
  eff: EffectivePrivileges,
  rawTarget: string,
  op: TargetOperationKind,
): Promise<SourceDocument | null> {
  const cfg = getDataApiConfig();
  if (!cfg.autoCreateSources) return null;
  if (op !== 'createDoc' && op !== 'write') return null;
  const alias = rawTarget.trim().toLowerCase();
  if (!SOURCE_ALIAS_REGEX.test(alias)) return null;

  const access = resolveSourceAccess(eff, { id: '', alias, name: alias });
  const canManageTarget =
    eff.superuser ||
    (hasFeature(eff, 'sources', 'all') && access.privileges.has('manage'));
  if (!canManageTarget) return null;

  const store = getMetadataStore();
  const existing = await store.sources.getByAlias(teamId, alias);
  if (existing) return existing;

  const conns = await store.connections.list(teamId);
  const firstConn = conns[0];
  if (!firstConn) return null;

  const bucketName = appConfig.COUCHBASE_BUCKET;
  const scopeName = appConfig.COUCHBASE_SCOPE || 'default';
  const collectionName = collectionNameForAutoSource(teamId, alias);

  const baseConn = await getCouchbaseConnectionLoader()(String(firstConn._id));
  const adminUser = process.env.CBT_COUCHBASE_ADMIN_USER;
  const adminPassword = process.env.CBT_COUCHBASE_ADMIN_PASSWORD;
  const queryUser = process.env.CBT_COUCHBASE_QUERY_USER || 'cbt_query';
  const cbConn =
    adminUser &&
    adminPassword &&
    (baseConn.username === queryUser || baseConn.username.endsWith('_query'))
      ? {
          ...baseConn,
          id: `${baseConn.id}:admin:${adminUser}`,
          username: adminUser,
          password: adminPassword,
        }
      : baseConn;
  const lease = await clusterCache.lease(cbConn);
  try {
    const bucket = lease.cluster.bucket(bucketName);
    try {
      await bucket.collections().createCollection({
        name: collectionName,
        scopeName,
      });
    } catch (err) {
      if (!(err instanceof Error && err.name === 'CollectionExistsError')) {
        throw err;
      }
    }
    const ksSql = renderKeyspace({
      bucket: bucketName,
      scope: scopeName,
      collection: collectionName,
    });
    const tsField = cfg.defaultTimestampField;
    await lease.cluster.query(
      `CREATE INDEX IF NOT EXISTS \`ix_data_api_ts\` ON ${ksSql}(${quoteIdent(tsField)} DESC)`,
      { timeout: cfg.queryTimeoutMs },
    );
  } finally {
    lease.release();
  }

  const tsField = cfg.defaultTimestampField;
  const quotedTs = /^[A-Za-z_][A-Za-z0-9_]*$/.test(tsField)
    ? tsField
    : quoteIdent(tsField);

  const created = await store.sources.create(teamId, {
    kind: SourceKind.Log,
    name: alias,
    alias,
    allowMissingTimestamp: true,
    connection: firstConn._id,
    from: {
      databaseName: bucketName,
      scopeName,
      tableName: collectionName,
    },
    timestampValueExpression: quotedTs,
    defaultTableSelectExpression: `${quotedTs}`,
  });

  await recordAudit({
    action: 'data_api.source.auto_create',
    outcome: 'allow',
    actorType: 'user',
    actorEmail: eff.principal?.email ?? null,
    teamId,
    targetType: 'source',
    targetId: created._id,
    details: { alias, collection: collectionName },
  });

  return created;
}
