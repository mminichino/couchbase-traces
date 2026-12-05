import type { Keyspace } from '@couchbase-traces/common-utils/dist/couchbase/types';
import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import {
  type DataPrivilege,
  type EffectivePrivileges,
  isRestrictedSecurityContext,
  matchLinearWildcard,
  resolveSourceAccess,
  type SecurityContext,
  UNRESTRICTED_SECURITY_CONTEXT,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  slugifySourceAlias,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import { DataClient } from '@/dataClient';
import { getMetadataStore } from '@/metadata';
import type { SourceDocument } from '@/metadata/schemas/source';
import { compileSourceSecurityContext } from '@/rbac/securityContext';

import { maybeAutoCreateSource } from './autoCreateSource';
import {
  leaseSourceCollection,
  leaseSourceQueryCluster,
  refreshKeyspaceIfRequested,
  resolveSourcePrimaryKeyspace,
} from './targetLeases';

export {
  leaseSourceCollection,
  leaseSourceQueryCluster,
  refreshKeyspaceIfRequested,
  resolveSourcePrimaryKeyspace,
};

export type ResolvedDataTarget = {
  source: SourceDocument;
  alias: string;
  keyspace: Keyspace;
  securityContext: SecurityContext;
  isRestricted: boolean;
};

export function effectiveSourceAlias(source: SourceDocument): string {
  return source.alias ?? slugifySourceAlias(source.name);
}

async function buildSourceSecurityContext(
  eff: EffectivePrivileges,
  source: SourceDocument,
): Promise<SecurityContext> {
  if (eff.superuser) return UNRESTRICTED_SECURITY_CONTEXT;
  const access = resolveSourceAccess(eff, {
    id: source._id,
    alias: effectiveSourceAlias(source),
    name: source.name,
  });
  if (access.unrestrictedRows && access.unrestrictedFields) {
    return UNRESTRICTED_SECURITY_CONTEXT;
  }
  return compileSourceSecurityContext({
    eff,
    source,
    unrestrictedMetadata: getMetadata(new DataClient({})),
  });
}

export type TargetOperationKind =
  | 'read'
  | 'createDoc'
  | 'write'
  | 'delete'
  | 'deleteByQuery'
  | 'updateByQuery';

function requiredPrivilegesForOp(op: TargetOperationKind): DataPrivilege[] {
  switch (op) {
    case 'read':
      return ['read'];
    case 'createDoc':
      return ['createDoc'];
    case 'write':
      return ['write'];
    case 'delete':
      return ['delete'];
    case 'deleteByQuery':
      return ['read', 'delete'];
    case 'updateByQuery':
      return ['read', 'write'];
  }
}

function satisfiesPrivilege(
  granted: ReadonlySet<DataPrivilege>,
  required: DataPrivilege,
): boolean {
  if (granted.has('manage')) return true;
  if (required === 'createDoc' && granted.has('write')) return true;
  return granted.has(required);
}

export async function resolveTargetSources(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  target: string;
  op: TargetOperationKind;
  allowWildcard: boolean;
}): Promise<ResolvedDataTarget[]> {
  const { teamId, eff, op, allowWildcard } = opts;
  const rawTarget = opts.target.trim();
  if (!rawTarget || rawTarget.startsWith('_')) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Invalid target name [${rawTarget}]`,
    });
  }

  const store = getMetadataStore();
  const allSources = (await store.sources.list(teamId)).filter(
    s => !s.disabled && s.kind !== SourceKind.Promql,
  );

  const hasWildcard = rawTarget.includes('*');
  if (hasWildcard && !allowWildcard) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Wildcard target [${rawTarget}] is not allowed for single-target write operations`,
    });
  }

  const patterns = rawTarget
    .split(',')
    .map(p => p.trim().toLowerCase())
    .filter(Boolean);

  let matched: SourceDocument[];
  if (!hasWildcard && patterns.length === 1) {
    const t = patterns[0]!;
    const exactAlias = allSources.filter(s => s.alias?.toLowerCase() === t);
    if (exactAlias.length > 0) {
      matched = exactAlias;
    } else {
      const bySlug = allSources.filter(
        s => !s.alias && slugifySourceAlias(s.name) === t,
      );
      if (bySlug.length > 1) {
        throw new DataApiError({
          status: 400,
          type: 'illegal_argument_exception',
          reason: `Target [${rawTarget}] is ambiguous across ${bySlug.length} sources without explicit aliases; assign distinct source aliases`,
        });
      }
      matched = bySlug;
    }
  } else {
    matched = allSources.filter(s => {
      const alias = effectiveSourceAlias(s);
      return patterns.some(
        pat =>
          matchLinearWildcard(pat, alias) ||
          matchLinearWildcard(pat, s.name.toLowerCase()),
      );
    });
  }

  if (matched.length === 0) {
    const autoCreated = await maybeAutoCreateSource(teamId, eff, rawTarget, op);
    if (autoCreated) {
      matched = [autoCreated];
    } else {
      const hypotheticalAccess = resolveSourceAccess(eff, {
        id: '',
        alias: rawTarget.toLowerCase(),
        name: rawTarget,
      });
      const reqPrivs = requiredPrivilegesForOp(op);
      const allowedIfExisted =
        eff.superuser ||
        reqPrivs.every(p =>
          satisfiesPrivilege(hypotheticalAccess.privileges, p),
        );
      if (!allowedIfExisted) {
        throw new DataApiError({
          status: 403,
          type: 'security_exception',
          reason: `no permissions for [${op}] on target [${rawTarget}]`,
          index: rawTarget,
        });
      }
      throw new DataApiError({
        status: 404,
        type: 'index_not_found_exception',
        reason: `no such target [${rawTarget}]`,
        index: rawTarget,
      });
    }
  }

  const reqPrivs = requiredPrivilegesForOp(op);
  const resolved: ResolvedDataTarget[] = [];
  for (const source of matched) {
    const alias = effectiveSourceAlias(source);
    const access = resolveSourceAccess(eff, {
      id: source._id,
      alias,
      name: source.name,
    });
    const hasAll =
      eff.superuser ||
      reqPrivs.every(p => satisfiesPrivilege(access.privileges, p));
    if (!hasAll) {
      if (hasWildcard) continue;
      throw new DataApiError({
        status: 403,
        type: 'security_exception',
        reason: `no permissions for [${op}] on source [${alias}]`,
        index: alias,
      });
    }

    const secCtx = await buildSourceSecurityContext(eff, source);
    const restricted = isRestrictedSecurityContext(secCtx);
    if (restricted && op !== 'read' && op !== 'createDoc') {
      throw new DataApiError({
        status: 403,
        type: 'security_exception',
        reason: `restricted roles (with row filter or field grant) may only perform append-only createDoc or read operations on [${alias}]`,
        index: alias,
      });
    }

    resolved.push({
      source,
      alias,
      keyspace: resolveSourcePrimaryKeyspace(source),
      securityContext: secCtx,
      isRestricted: restricted,
    });
  }

  if (resolved.length === 0) {
    throw new DataApiError({
      status: 403,
      type: 'security_exception',
      reason: `no accessible sources matched [${rawTarget}] for [${op}]`,
      index: rawTarget,
    });
  }

  return resolved;
}

export async function resolveSingleTargetSource(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  target: string;
  op: TargetOperationKind;
}): Promise<ResolvedDataTarget> {
  const list = await resolveTargetSources({ ...opts, allowWildcard: false });
  if (list.length !== 1) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Target [${opts.target}] matched ${list.length} sources; write operations require a single target`,
    });
  }
  return list[0]!;
}
