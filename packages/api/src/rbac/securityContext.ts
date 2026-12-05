import {
  type Metadata,
  MetadataCache,
} from '@couchbase-traces/common-utils/dist/core/metadata';
import { Metadata as CouchbaseMetadata } from '@couchbase-traces/common-utils/dist/couchbase/metadata';
import type {
  DataClient as RawCouchbaseDataClient,
  Keyspace,
} from '@couchbase-traces/common-utils/dist/couchbase/types';
import {
  compileSecurityContext,
  type EffectivePrivileges,
  type FieldGrant,
  type RowFilterSpec,
  type SecurityContext,
  type StructuralSourceConfig,
  UNRESTRICTED_SECURITY_CONTEXT,
} from '@couchbase-traces/common-utils/dist/rbac';

import { withInternalMetadataBypass } from './queryAuthContext';
import {
  findSourcesMatchingKeyspace,
  getSourceAccess,
  hasSourcePrivilege,
  type SourceLike,
} from './sourceAccess';

function primaryTableForSource(
  source: SourceLike,
  tableNameOverride?: string,
): string {
  if (tableNameOverride?.trim()) return tableNameOverride.trim();
  if (source.from?.tableName?.trim()) return source.from.tableName.trim();
  for (const val of Object.values(source.metricTables ?? {})) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function asStructuralSource(source: SourceLike): StructuralSourceConfig & {
  implicitColumnExpression?: string | null;
  bodyExpression?: string | null;
} {
  return source as StructuralSourceConfig & {
    implicitColumnExpression?: string | null;
    bodyExpression?: string | null;
  };
}

/**
 * Compiles the effective `SecurityContext` for a single `Source` and `EffectivePrivileges`.
 * Uses `unrestrictedMetadata` (never scoped with a securityContext callback) so Lucene
 * row filters resolve true collection column types even when columns are hidden from the user.
 */
export async function compileSourceSecurityContext(args: {
  eff: EffectivePrivileges;
  source: SourceLike;
  unrestrictedMetadata: Metadata;
  tableNameOverride?: string;
}): Promise<SecurityContext> {
  if (args.eff.superuser) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  const access = getSourceAccess(args.eff, args.source);
  if (access.unrestrictedRows && access.unrestrictedFields) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  const tableName = primaryTableForSource(args.source, args.tableNameOverride);
  if (!tableName || !args.source.from?.databaseName) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  return withInternalMetadataBypass(() =>
    compileSecurityContext({
      unrestrictedRows: access.unrestrictedRows,
      rowFilters: access.rowFilters,
      unrestrictedFields: access.unrestrictedFields,
      fieldGrants: access.fieldGrants,
      principal: args.eff.principal,
      metadata: args.unrestrictedMetadata,
      tableConnection: {
        connectionId: String(args.source.connection),
        databaseName: args.source.from.databaseName,
        scopeName: args.source.from.scopeName ?? undefined,
        tableName,
      },
      source: asStructuralSource(args.source),
    }),
  );
}

/**
 * Compiles the union `SecurityContext` across all readable sources in `teamSources`
 * covering `(connectionId, databaseName, scopeName, tableName)`.
 */
export async function compileKeyspaceSecurityContext(args: {
  eff: EffectivePrivileges;
  teamSources: readonly SourceLike[];
  connectionId: string;
  databaseName: string;
  scopeName?: string;
  tableName: string;
  unrestrictedMetadata: Metadata;
}): Promise<SecurityContext> {
  if (args.eff.superuser) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  const ks: Keyspace = {
    bucket: args.databaseName,
    scope: args.scopeName || 'default',
    collection: args.tableName,
  };
  const readable = findSourcesMatchingKeyspace(
    args.teamSources,
    args.connectionId,
    ks,
  ).filter(s => hasSourcePrivilege(args.eff, s, 'read'));

  if (readable.length === 0) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  if (readable.length === 1) {
    return compileSourceSecurityContext({
      eff: args.eff,
      source: readable[0]!,
      unrestrictedMetadata: args.unrestrictedMetadata,
      tableNameOverride: args.tableName,
    });
  }

  const accesses = readable.map(s => getSourceAccess(args.eff, s));
  const unrestrictedRows = accesses.some(a => a.unrestrictedRows);
  const unrestrictedFields = accesses.some(a => a.unrestrictedFields);
  if (unrestrictedRows && unrestrictedFields) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }

  const rowFilters: RowFilterSpec[] = unrestrictedRows
    ? []
    : accesses.flatMap(a => a.rowFilters);
  const fieldGrants: FieldGrant[] = unrestrictedFields
    ? []
    : accesses.flatMap(a => a.fieldGrants);

  return withInternalMetadataBypass(() =>
    compileSecurityContext({
      unrestrictedRows,
      rowFilters,
      unrestrictedFields,
      fieldGrants,
      principal: args.eff.principal,
      metadata: args.unrestrictedMetadata,
      tableConnection: {
        connectionId: args.connectionId,
        databaseName: args.databaseName,
        scopeName: args.scopeName,
        tableName: args.tableName,
      },
      source: asStructuralSource(readable[0]!),
    }),
  );
}

const sharedUnrestrictedMetaCache = new MetadataCache();
const sharedScopedMetaCache = new MetadataCache();

/**
 * Creates a pair of `CouchbaseMetadata` instances:
 * - `unrestrictedMetadata`: raw schema lookup for internal RLS compilation (no FLS filtering).
 * - `scopedMetadata`: user-facing metadata lookup enforcing RLS predicates, FLS column/key
 *   omission, and `:sec_<hash>` cache segregation.
 */
export function createAuthorizedMetadataPair(args: {
  rawClient: RawCouchbaseDataClient;
  eff: EffectivePrivileges;
  teamSources: readonly SourceLike[];
  sampleSize?: number;
}): {
  unrestrictedMetadata: CouchbaseMetadata;
  scopedMetadata: CouchbaseMetadata;
} {
  const clientAdapter = {
    query: (inputs: Parameters<RawCouchbaseDataClient['query']>[0]) =>
      args.rawClient.query(inputs),
    close: () => args.rawClient.close(),
    requestTimeoutMs: args.rawClient.requestTimeoutMs,
  };
  const unrestrictedMetadata = new CouchbaseMetadata(
    clientAdapter,
    sharedUnrestrictedMetaCache,
    { sampleSize: args.sampleSize },
  );
  const scopedMetadata = new CouchbaseMetadata(
    clientAdapter,
    sharedScopedMetaCache,
    {
      sampleSize: args.sampleSize,
      securityContext: tc =>
        compileKeyspaceSecurityContext({
          eff: args.eff,
          teamSources: args.teamSources,
          connectionId: tc.connectionId,
          databaseName: tc.databaseName,
          scopeName: tc.scopeName,
          tableName: tc.tableName,
          unrestrictedMetadata,
        }),
    },
  );
  return { unrestrictedMetadata, scopedMetadata };
}
