import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';

import { getDataApiConfig } from './config';
import { readDocWithVersion, validateDocKeyAndSize } from './kvOperations';
import {
  projectDocumentSource,
  type SourceProjectionParams,
} from './responseHelpers';
import {
  leaseSourceCollection,
  type ResolvedDataTarget,
  resolveTargetSources,
} from './targetResolver';
import { filterAllowedDocIdsByRls } from './timestampAndRls';

export async function getSingleDocumentOp(opts: {
  target: ResolvedDataTarget;
  id: string;
  projection: SourceProjectionParams;
}): Promise<{
  found: boolean;
  envelope: Record<string, unknown>;
  projectedSource?: Record<string, unknown>;
}> {
  validateDocKeyAndSize(opts.id, undefined, opts.target.alias);
  const { lease, collection } = await leaseSourceCollection(opts.target.source);
  try {
    const read = await readDocWithVersion(
      collection,
      opts.id,
      getDataApiConfig().kvTimeoutMs,
    );
    if (!read.found) {
      return {
        found: false,
        envelope: { _index: opts.target.alias, _id: opts.id, found: false },
      };
    }
    if (opts.target.securityContext.rowPredicate) {
      const allowed = await filterAllowedDocIdsByRls(opts.target, [opts.id]);
      if (!allowed.has(opts.id)) {
        return {
          found: false,
          envelope: { _index: opts.target.alias, _id: opts.id, found: false },
        };
      }
    }
    const projectedSource = projectDocumentSource(
      read.doc,
      opts.target.securityContext.fieldPolicy,
      opts.projection,
    );
    return {
      found: true,
      projectedSource,
      envelope: {
        _index: opts.target.alias,
        _id: opts.id,
        _version: read.version,
        _seq_no: read.version,
        _primary_term: 1,
        found: true,
        ...(projectedSource !== undefined ? { _source: projectedSource } : {}),
      },
    };
  } finally {
    lease.release();
  }
}

export async function executeMultiGet(opts: {
  teamId: string;
  eff: EffectivePrivileges;
  defaultTarget?: string;
  body: unknown;
  defaultProjection: SourceProjectionParams;
}): Promise<{ docs: Record<string, unknown>[] }> {
  const b = isRecord(opts.body) ? opts.body : {};
  const specs = parseMgetSpecs(b, opts.defaultTarget, opts.defaultProjection);
  const targetCache = new Map<string, ResolvedDataTarget | DataApiError>();
  const docs: Record<string, unknown>[] = [];

  for (const spec of specs) {
    let cached = targetCache.get(spec.index);
    if (!cached) {
      try {
        const list = await resolveTargetSources({
          teamId: opts.teamId,
          eff: opts.eff,
          target: spec.index,
          op: 'read',
          allowWildcard: false,
        });
        cached = list[0]!;
      } catch (err) {
        cached =
          err instanceof DataApiError
            ? err
            : new DataApiError({
                status: 500,
                type: 'internal_server_error',
                reason: 'Target resolution failed',
              });
      }
      targetCache.set(spec.index, cached);
    }
    if (cached instanceof DataApiError) {
      docs.push({ _index: spec.index, _id: spec.id, error: cached.toBody() });
      continue;
    }
    try {
      const res = await getSingleDocumentOp({
        target: cached,
        id: spec.id,
        projection: spec.projection,
      });
      docs.push(res.envelope);
    } catch (err) {
      const dErr =
        err instanceof DataApiError
          ? err
          : new DataApiError({
              status: 500,
              type: 'internal_server_error',
              reason: err instanceof Error ? err.message : 'mget read failed',
              index: spec.index,
              id: spec.id,
            });
      docs.push({ _index: spec.index, _id: spec.id, error: dErr.toBody() });
    }
  }
  return { docs };
}

function parseMgetSpecs(
  b: Record<string, unknown>,
  defaultTarget: string | undefined,
  defaultProjection: SourceProjectionParams,
): { index: string; id: string; projection: SourceProjectionParams }[] {
  if (Array.isArray(b.docs)) {
    return b.docs.map((item: unknown) => {
      const obj = isRecord(item) ? item : {};
      const idx =
        typeof obj._index === 'string' && obj._index !== ''
          ? obj._index
          : defaultTarget;
      const id = typeof obj._id === 'string' ? obj._id : '';
      if (!idx || !id) {
        throw new DataApiError({
          status: 400,
          type: 'action_request_validation_exception',
          reason: 'Validation Failed: each mget doc requires _index and _id;',
        });
      }
      return {
        index: idx,
        id,
        projection: parseItemProjection(obj._source, defaultProjection),
      };
    });
  }
  if (Array.isArray(b.ids)) {
    if (!defaultTarget) {
      throw new DataApiError({
        status: 400,
        type: 'action_request_validation_exception',
        reason:
          'Validation Failed: 1: [ids] requires a target in the URL path;',
      });
    }
    return b.ids.map(rawId => ({
      index: defaultTarget,
      id: String(rawId),
      projection: defaultProjection,
    }));
  }
  throw new DataApiError({
    status: 400,
    type: 'action_request_validation_exception',
    reason: 'Validation Failed: 1: no documents to get;',
  });
}

function parseItemProjection(
  raw: unknown,
  fallback: SourceProjectionParams,
): SourceProjectionParams {
  if (raw === undefined) return fallback;
  if (raw === false) return { enabled: false };
  if (Array.isArray(raw)) return { enabled: true, includes: raw.map(String) };
  if (raw && typeof raw === 'object') {
    const o = raw as { includes?: unknown; excludes?: unknown };
    return {
      enabled: true,
      ...(Array.isArray(o.includes)
        ? { includes: o.includes.map(String) }
        : {}),
      ...(Array.isArray(o.excludes)
        ? { excludes: o.excludes.map(String) }
        : {}),
    };
  }
  return { enabled: true };
}
