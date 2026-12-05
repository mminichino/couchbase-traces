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
  slugifySourceAlias,
  SOURCE_ALIAS_REGEX,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import * as appConfig from '@/config';
import { resolveSourcePrimaryKeyspace } from '@/dataApi/targetLeases';
import { primaryTimestampField } from '@/dataApi/timestampAndRls';
import { getCouchbaseConnectionLoader } from '@/dataClient';
import { getMetadataStore } from '@/metadata';
import type { SourceDocument } from '@/metadata/schemas/source';
import { recordAudit } from '@/rbac/audit';

export class UploadTargetError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UploadTargetError';
  }
}

export function isOtelLogSource(source: SourceDocument): boolean {
  if (source.kind !== SourceKind.Log) return false;
  if (source.from.tableName.trim() === 'otel_logs') return true;
  if (
    'bodyValueExpression' in source &&
    source.bodyValueExpression === 'Body'
  ) {
    return true;
  }
  if (
    'severityTextExpression' in source &&
    source.severityTextExpression === 'SeverityText'
  ) {
    return true;
  }
  if (
    'logAttributesExpression' in source &&
    source.logAttributesExpression === 'LogAttributes'
  ) {
    return true;
  }
  return Boolean(source.defaultTableSelectExpression?.includes('Body'));
}

export function canWriteToSource(
  eff: EffectivePrivileges,
  source: SourceDocument,
): boolean {
  if (!hasFeature(eff, 'fileUpload', 'all')) return false;
  if (eff.superuser) return true;
  const alias = source.alias ?? slugifySourceAlias(source.name);
  const access = resolveSourceAccess(eff, {
    id: source._id,
    alias,
    name: source.name,
  });
  return (
    access.privileges.has('manage') ||
    access.privileges.has('write') ||
    access.privileges.has('createDoc')
  );
}

export function canCreateSourceForUpload(
  eff: EffectivePrivileges,
  alias: string,
  name: string,
): boolean {
  if (!hasFeature(eff, 'fileUpload', 'all')) return false;
  if (eff.superuser) return true;
  const access = resolveSourceAccess(eff, {
    id: '',
    alias: alias.toLowerCase(),
    name,
  });
  return access.privileges.has('manage');
}

export type CollectionVerifier = (source: SourceDocument) => Promise<{
  exists: boolean;
  reason?: string;
}>;

let customCollectionVerifier: CollectionVerifier | null = null;

export function setUploadCollectionVerifierForTests(
  fn: CollectionVerifier | null,
): void {
  customCollectionVerifier = fn;
}

async function leaseClusterWithOptionalAdmin(connectionId: string) {
  const baseConn = await getCouchbaseConnectionLoader()(connectionId);
  const adminUser =
    process.env.CBT_COUCHBASE_ADMIN_USER ||
    process.env.CBT_TEST_COUCHBASE_RBAC_ADMIN_USER;
  const adminPassword =
    process.env.CBT_COUCHBASE_ADMIN_PASSWORD ||
    process.env.CBT_TEST_COUCHBASE_RBAC_ADMIN_PASSWORD;
  const conn =
    adminUser && adminPassword
      ? {
          ...baseConn,
          id: `${baseConn.id}:admin:${adminUser}`,
          username: adminUser,
          password: adminPassword,
        }
      : baseConn;
  return clusterCache.lease(conn);
}

async function defaultVerifySourceCollection(
  source: SourceDocument,
): Promise<{ exists: boolean; reason?: string }> {
  if (customCollectionVerifier) return customCollectionVerifier(source);
  const ks = resolveSourcePrimaryKeyspace(source);
  const lease = await leaseClusterWithOptionalAdmin(String(source.connection));
  try {
    const scopes = await lease.cluster
      .bucket(ks.bucket)
      .collections()
      .getAllScopes();
    const matchedScope = scopes.find(s => s.name === ks.scope);
    if (!matchedScope) {
      return {
        exists: false,
        reason: `Scope "${ks.scope}" does not exist in bucket "${ks.bucket}"`,
      };
    }
    const hasColl = matchedScope.collections.some(
      c => c.name === ks.collection,
    );
    if (!hasColl) {
      return {
        exists: false,
        reason: `Collection "${ks.bucket}.${ks.scope}.${ks.collection}" does not exist`,
      };
    }
    return { exists: true };
  } finally {
    lease.release();
  }
}

export async function validateExistingUploadTarget(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  sourceId: string;
  skipClusterCheck?: boolean;
}): Promise<{
  source: SourceDocument;
  alias: string;
  timestampField: string;
  otelLogShape: boolean;
}> {
  if (!hasFeature(opts.eff, 'fileUpload', 'all')) {
    throw new UploadTargetError(
      403,
      'FORBIDDEN',
      'Missing fileUpload privilege',
    );
  }
  const store = getMetadataStore();
  const source = await store.sources.get(opts.teamId, opts.sourceId);
  if (!source || source.disabled || source.kind === SourceKind.Promql) {
    throw new UploadTargetError(
      404,
      'SOURCE_NOT_FOUND',
      'Target source not found',
    );
  }
  if (!canWriteToSource(opts.eff, source)) {
    throw new UploadTargetError(
      403,
      'FORBIDDEN',
      `Insufficient privileges to upload into source "${source.name}" (requires createDoc or write)`,
    );
  }
  const tsField = primaryTimestampField(source);
  if (!tsField) {
    throw new UploadTargetError(
      400,
      'MISSING_TIMESTAMP_EXPR',
      `Source "${source.name}" has no timestamp expression configured`,
    );
  }
  if (!opts.skipClusterCheck) {
    const check = await defaultVerifySourceCollection(source);
    if (!check.exists) {
      throw new UploadTargetError(
        400,
        'COLLECTION_NOT_FOUND',
        check.reason ?? 'Target collection does not exist',
      );
    }
  }
  return {
    source,
    alias: source.alias ?? slugifySourceAlias(source.name),
    timestampField: tsField,
    otelLogShape: isOtelLogSource(source),
  };
}

export type NewUploadSourceSpec = {
  name: string;
  alias: string;
  connectionId?: string;
  collectionName?: string;
  timestampField?: string;
  ttlSeconds?: number;
  otelLogShape?: boolean;
};

let skipNewSourceClusterProvisionForTests = false;

export function setSkipNewSourceClusterProvisionForTests(skip: boolean): void {
  skipNewSourceClusterProvisionForTests = skip;
}

export async function validateNewUploadSourceSpec(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  spec: NewUploadSourceSpec;
}): Promise<{
  name: string;
  alias: string;
  connectionId: string;
  bucketName: string;
  scopeName: string;
  collectionName: string;
  timestampField: string;
  ttlSeconds?: number;
  otelLogShape: boolean;
}> {
  const alias = opts.spec.alias.trim().toLowerCase();
  const name = opts.spec.name.trim() || alias;
  if (!SOURCE_ALIAS_REGEX.test(alias)) {
    throw new UploadTargetError(
      400,
      'INVALID_ALIAS',
      `Invalid source alias "${alias}"; must match ${SOURCE_ALIAS_REGEX.source}`,
    );
  }
  if (!canCreateSourceForUpload(opts.eff, alias, name)) {
    throw new UploadTargetError(
      403,
      'FORBIDDEN',
      `Creating source "${alias}" requires manage privilege on the target pattern`,
    );
  }
  const store = getMetadataStore();
  const existing = await store.sources.getByAlias(opts.teamId, alias);
  if (existing) {
    throw new UploadTargetError(
      409,
      'ALIAS_EXISTS',
      `A source with alias "${alias}" already exists`,
    );
  }
  const conns = await store.connections.list(opts.teamId);
  const chosenConn = opts.spec.connectionId
    ? conns.find(c => String(c._id) === opts.spec.connectionId)
    : conns.at(0);
  if (!chosenConn) {
    throw new UploadTargetError(
      400,
      'CONNECTION_NOT_FOUND',
      'No Couchbase connection available for team',
    );
  }

  const cleanTeam = opts.teamId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
  const defaultColl =
    `u_${cleanTeam}_${alias.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 18)}`.slice(
      0,
      30,
    );
  const collectionName = (
    opts.spec.collectionName?.trim() || defaultColl
  ).slice(0, 30);
  if (!/^[A-Za-z0-9_%-]{1,30}$/.test(collectionName)) {
    throw new UploadTargetError(
      400,
      'INVALID_COLLECTION',
      `Invalid collection name "${collectionName}"`,
    );
  }
  const otelLogShape = Boolean(opts.spec.otelLogShape);
  const timestampField = otelLogShape
    ? 'Timestamp'
    : opts.spec.timestampField?.trim() || 'Timestamp';

  return {
    name,
    alias,
    connectionId: String(chosenConn._id),
    bucketName: appConfig.COUCHBASE_BUCKET,
    scopeName: appConfig.COUCHBASE_SCOPE || 'default',
    collectionName,
    timestampField,
    ttlSeconds: opts.spec.ttlSeconds,
    otelLogShape,
  };
}

export async function provisionNewUploadSource(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  spec: NewUploadSourceSpec;
}): Promise<SourceDocument> {
  const validated = await validateNewUploadSourceSpec(opts);

  if (!skipNewSourceClusterProvisionForTests) {
    const lease = await leaseClusterWithOptionalAdmin(validated.connectionId);
    try {
      const bucket = lease.cluster.bucket(validated.bucketName);
      try {
        await bucket.collections().createCollection({
          name: validated.collectionName,
          scopeName: validated.scopeName,
          ...(validated.ttlSeconds ? { maxExpiry: validated.ttlSeconds } : {}),
        });
      } catch (err) {
        if (!(err instanceof Error && err.name === 'CollectionExistsError')) {
          throw err;
        }
      }
      const ksSql = renderKeyspace({
        bucket: validated.bucketName,
        scope: validated.scopeName,
        collection: validated.collectionName,
      });
      await lease.cluster.query(
        `CREATE PRIMARY INDEX IF NOT EXISTS ON ${ksSql}`,
        { timeout: 20_000 },
      );
      await lease.cluster.query(
        `CREATE INDEX IF NOT EXISTS \`ix_upload_ts\` ON ${ksSql}(${quoteIdent(validated.timestampField)} DESC)`,
        { timeout: 20_000 },
      );
    } finally {
      lease.release();
    }
  }

  const quotedTs = /^[A-Za-z_][A-Za-z0-9_]*$/.test(validated.timestampField)
    ? validated.timestampField
    : quoteIdent(validated.timestampField);

  const store = getMetadataStore();
  const created = await store.sources.create(opts.teamId, {
    kind: SourceKind.Log,
    name: validated.name,
    alias: validated.alias,
    allowMissingTimestamp: true,
    connection: validated.connectionId,
    from: {
      databaseName: validated.bucketName,
      scopeName: validated.scopeName,
      tableName: validated.collectionName,
    },
    timestampValueExpression: quotedTs,
    defaultTableSelectExpression: validated.otelLogShape
      ? 'Timestamp, ServiceName, SeverityText, Body'
      : '*',
    ...(validated.otelLogShape
      ? {
          bodyValueExpression: 'Body',
          severityTextExpression: 'SeverityText',
          serviceNameExpression: 'ServiceName',
          logAttributesExpression: 'LogAttributes',
          resourceAttributesExpression: 'ResourceAttributes',
          traceIdExpression: 'TraceId',
          spanIdExpression: 'SpanId',
        }
      : {}),
  });

  await recordAudit({
    action: 'file_upload.source.create',
    outcome: 'allow',
    actorType: 'user',
    actorEmail: opts.eff.principal?.email ?? null,
    teamId: opts.teamId,
    targetType: 'source',
    targetId: created._id,
    details: {
      alias: validated.alias,
      collection: validated.collectionName,
      ttlSeconds: validated.ttlSeconds ?? null,
    },
  });

  return created;
}
