import type { Keyspace } from '@couchbase-traces/common-utils/dist/couchbase/types';

import { getMetadataStore } from '@/metadata';

import { executeAuthorizedMetadataOp } from './authorizeMetadata';
import { withInternalMetadataBypass } from './queryAuthContext';
import {
  getSourceKeyspaces,
  isMetaBucketName,
  type SourceLike,
} from './sourceAccess';

export function evaluateCredentialScopeWarning(args: {
  accessibleKeyspaces: readonly Keyspace[] | undefined;
  teamSources: readonly SourceLike[];
  connectionId?: string;
}): string | undefined {
  const { accessibleKeyspaces, teamSources, connectionId } = args;
  if (!accessibleKeyspaces || accessibleKeyspaces.length === 0) {
    return undefined;
  }

  const touchesMeta = accessibleKeyspaces.some(k => isMetaBucketName(k.bucket));
  const nonMeta = accessibleKeyspaces.filter(k => !isMetaBucketName(k.bucket));

  const relevantSources = connectionId
    ? teamSources.filter(s => String(s.connection) === String(connectionId))
    : teamSources;

  if (touchesMeta) {
    return 'These credentials can access the application metadata bucket. Use a dedicated Couchbase user granted only query_select and data_reader on your telemetry collections.';
  }

  if (relevantSources.length > 0) {
    const allowedSet = new Set(
      relevantSources.flatMap(s =>
        getSourceKeyspaces(s).map(
          k => `${k.bucket}\0${k.scope}\0${k.collection}`,
        ),
      ),
    );
    const extra = nonMeta.filter(
      k => !allowedSet.has(`${k.bucket}\0${k.scope}\0${k.collection}`),
    );
    if (extra.length > 0) {
      return `These credentials can access ${extra.length} collection${extra.length === 1 ? '' : 's'} outside this connection's configured sources. Prefer a least-privilege Couchbase user granted only query_select and data_reader on your source collections.`;
    }
    return undefined;
  }

  const buckets = new Set(nonMeta.map(k => k.bucket));
  if (buckets.size > 1) {
    return `These credentials span ${buckets.size} buckets (${nonMeta.length} collections). Prefer a least-privilege Couchbase user granted only query_select and data_reader on your telemetry collections.`;
  }

  return undefined;
}

export async function computeScopeWarningForTestResult(args: {
  teamId: string;
  connectionId?: string;
  accessibleKeyspaces?: readonly Keyspace[];
}): Promise<string | undefined> {
  if (!args.accessibleKeyspaces || args.accessibleKeyspaces.length === 0) {
    return undefined;
  }
  const teamSources = await getMetadataStore().sources.list(args.teamId);
  return evaluateCredentialScopeWarning({
    accessibleKeyspaces: args.accessibleKeyspaces,
    teamSources,
    connectionId: args.connectionId,
  });
}

export { executeAuthorizedMetadataOp, withInternalMetadataBypass };
