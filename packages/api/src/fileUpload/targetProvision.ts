import { clusterCache } from '@couchbase-traces/common-utils/dist/couchbase/node';
import {
  type EffectivePrivileges,
  hasFeature,
  resolveSourceAccess,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  slugifySourceAlias,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import { resolveSourcePrimaryKeyspace } from '@/dataApi/targetLeases';
import { primaryTimestampField } from '@/dataApi/timestampAndRls';
import { getCouchbaseConnectionLoader } from '@/dataClient';
import { getMetadataStore } from '@/metadata';
import type { SourceDocument } from '@/metadata/schemas/source';

import {
  getProvisioningCredential,
  withProvisioningCredential,
} from './provisioningCredential';
import { UploadTargetError } from './uploadTargetError';

export { UploadTargetError };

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

async function leaseVerifierCluster(connectionId: string) {
  const baseConn = await getCouchbaseConnectionLoader()(connectionId);
  const cred = getProvisioningCredential();
  return clusterCache.lease(
    cred ? withProvisioningCredential(baseConn, cred) : baseConn,
  );
}

async function defaultVerifySourceCollection(
  source: SourceDocument,
): Promise<{ exists: boolean; reason?: string }> {
  if (customCollectionVerifier) return customCollectionVerifier(source);
  const ks = resolveSourcePrimaryKeyspace(source);
  const lease = await leaseVerifierCluster(String(source.connection));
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
