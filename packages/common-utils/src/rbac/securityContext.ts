import type { Metadata, TableConnection } from '@/core/metadata';
import { type SqlPP, sqlpp } from '@/couchbase/sqlpp';

import {
  compileFieldPolicy,
  extractStructuralSourceFields,
  type FieldPolicy,
  intersectFieldPolicies,
  type StructuralSourceConfig,
  UNRESTRICTED_FIELD_POLICY,
} from './fieldPolicy';
import type { FieldGrant, PrincipalContext, RowFilterSpec } from './privileges';
import { compileRowPolicy } from './rowPolicy';

export interface SecurityContext {
  readonly unrestrictedRows: boolean;
  readonly unrestrictedFields: boolean;
  /** Compiled SQL++ predicate to AND onto every scan of this source, or `null` when `unrestrictedRows` is true. */
  readonly rowPredicate: SqlPP | null;
  /** Compiled union field policy. */
  readonly fieldPolicy: FieldPolicy;
  /** Deterministic fingerprint of effective row + field security for metadata caches. */
  readonly cacheKeyHash: string;
}

export const UNRESTRICTED_SECURITY_CONTEXT: SecurityContext = {
  unrestrictedRows: true,
  unrestrictedFields: true,
  rowPredicate: null,
  fieldPolicy: UNRESTRICTED_FIELD_POLICY,
  cacheKeyHash: 'unrestricted',
};

export function isRestrictedSecurityContext(
  ctx?: SecurityContext | null,
): boolean {
  return Boolean(ctx && (!ctx.unrestrictedRows || !ctx.unrestrictedFields));
}

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function buildSecurityContextCacheHash(args: {
  unrestrictedRows: boolean;
  unrestrictedFields: boolean;
  rowPredicate: SqlPP | null;
  fieldPolicy: FieldPolicy;
}): string {
  if (args.unrestrictedRows && args.unrestrictedFields) {
    return 'unrestricted';
  }
  const canonical = JSON.stringify({
    ur: args.unrestrictedRows,
    uf: args.unrestrictedFields,
    rp: args.rowPredicate
      ? {
          s: args.rowPredicate.statement,
          p: Object.keys(args.rowPredicate.parameters)
            .sort()
            .map(k => [
              k,
              Object.entries(args.rowPredicate!.parameters).find(
                ([pk]) => pk === k,
              )?.[1],
            ]),
        }
      : null,
    fg: args.fieldPolicy.grants,
    aa: [...args.fieldPolicy.alwaysAllowed].sort(),
  });
  return `sec_${fnv1aHex(canonical)}_${canonical.length}`;
}

export interface CompileSecurityContextArgs {
  unrestrictedRows: boolean;
  rowFilters: readonly RowFilterSpec[];
  unrestrictedFields: boolean;
  fieldGrants: readonly FieldGrant[];
  principal?: PrincipalContext | null;
  metadata: Metadata;
  tableConnection: TableConnection;
  source?:
    | (StructuralSourceConfig & {
        implicitColumnExpression?: string | null;
        bodyExpression?: string | null;
      })
    | null;
}

export async function compileSecurityContext(
  args: CompileSecurityContextArgs,
): Promise<SecurityContext> {
  if (args.unrestrictedRows && args.unrestrictedFields) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }

  const structuralFields = extractStructuralSourceFields(args.source);
  const fieldPolicy = compileFieldPolicy(
    args.fieldGrants,
    args.unrestrictedFields,
    structuralFields,
  );
  const rowPredicate = await compileRowPolicy(
    args.rowFilters,
    args.unrestrictedRows,
    {
      principal: args.principal,
      metadata: args.metadata,
      tableConnection: args.tableConnection,
      implicitColumnExpression:
        args.source?.implicitColumnExpression ?? undefined,
      bodyExpression: args.source?.bodyExpression ?? undefined,
    },
  );
  const cacheKeyHash = buildSecurityContextCacheHash({
    unrestrictedRows: args.unrestrictedRows,
    unrestrictedFields: args.unrestrictedFields,
    rowPredicate,
    fieldPolicy,
  });

  return {
    unrestrictedRows: args.unrestrictedRows,
    unrestrictedFields: args.unrestrictedFields,
    rowPredicate,
    fieldPolicy,
    cacheKeyHash,
  };
}

export function intersectSecurityContexts(
  a: SecurityContext,
  b: SecurityContext,
): SecurityContext {
  if (
    a.unrestrictedRows &&
    a.unrestrictedFields &&
    b.unrestrictedRows &&
    b.unrestrictedFields
  ) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  const unrestrictedRows = a.unrestrictedRows && b.unrestrictedRows;
  const unrestrictedFields = a.unrestrictedFields && b.unrestrictedFields;
  const rowPredicate: SqlPP | null = unrestrictedRows
    ? null
    : a.rowPredicate && b.rowPredicate
      ? sqlpp`((${a.rowPredicate}) AND (${b.rowPredicate}))`
      : (a.rowPredicate ?? b.rowPredicate ?? sqlpp`(1 = 0)`);
  const fieldPolicy = intersectFieldPolicies(a.fieldPolicy, b.fieldPolicy);
  return {
    unrestrictedRows,
    unrestrictedFields,
    rowPredicate,
    fieldPolicy,
    cacheKeyHash: buildSecurityContextCacheHash({
      unrestrictedRows,
      unrestrictedFields,
      rowPredicate,
      fieldPolicy,
    }),
  };
}
