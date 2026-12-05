import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import { AsyncLocalStorage } from 'async_hooks';

import type { AuditLogInput } from '@/metadata/schemas/auditLog';

export interface QueryAuthContext {
  teamId: string;
  effectivePrivileges: EffectivePrivileges;
  actorId?: string | null;
  actorEmail?: string | null;
  actorType?: AuditLogInput['actorType'];
  ip?: string | null;
  userAgent?: string | null;
  internalMetadataBypass?: boolean;
}

const storage = new AsyncLocalStorage<QueryAuthContext>();

export function getQueryAuthContext(): QueryAuthContext | undefined {
  return storage.getStore();
}

export function withQueryAuthContext<T>(ctx: QueryAuthContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * Runs internal metadata/schema introspection (`INFER`, `sampledValues`,
 * `describeTable`) inside a trusted scope after the outer endpoint or query
 * authorizer has already verified the caller's source/feature privileges.
 */
export function withInternalMetadataBypass<T>(fn: () => T): T {
  const current = storage.getStore();
  if (!current) {
    return fn();
  }
  return storage.run({ ...current, internalMetadataBypass: true }, fn);
}
