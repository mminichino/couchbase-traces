import { isDeepStrictEqual } from 'node:util';

import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import {
  DataApiError,
  evaluateScriptOnDoc,
  parseScript,
  type ScriptSpec,
} from '@couchbase-traces/common-utils/dist/dataApi';
import { canonicalJson } from '@couchbase-traces/common-utils/dist/ingest/keys';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import { resolveSourceAccess } from '@couchbase-traces/common-utils/dist/rbac';
import { type Collection, MutateInSpec, StoreSemantics } from 'couchbase';

import { getDataApiConfig } from './config';
import {
  type ConcurrencyGuard,
  hasConcurrencyGuard,
  mapKvError,
  verifyGuardAgainstExisting,
} from './kvGuards';
import {
  createDocInCollection,
  deleteDocInCollection,
  readDocWithVersion,
  SHARDS_OK,
  validateDocKeyAndSize,
  type WriteDocResponse,
} from './kvOperations';
import type { ResolvedDataTarget } from './targetResolver';

export function mergePartialDoc(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(patch)) {
    const existing = Object.hasOwn(out, k) ? Reflect.get(out, k) : undefined;
    if (isRecord(v) && isRecord(existing)) {
      Reflect.set(out, k, mergePartialDoc(existing, v));
    } else {
      Reflect.set(out, k, structuredClone(v));
    }
  }
  return out;
}

export async function updateDocInCollection(opts: {
  collection: Collection;
  target: ResolvedDataTarget;
  eff: EffectivePrivileges;
  id: string;
  body: {
    doc?: Record<string, unknown>;
    upsert?: Record<string, unknown>;
    doc_as_upsert?: boolean;
    detect_noop?: boolean;
    script?: ScriptSpec;
    scripted_upsert?: boolean;
  };
  guard?: ConcurrencyGuard;
  retryOnConflict?: number;
}): Promise<{ status: 200 | 201; body: WriteDocResponse }> {
  validateDocKeyAndSize(opts.id, undefined, opts.target.alias);
  if (!opts.body.doc && !opts.body.script) {
    throw new DataApiError({
      status: 400,
      type: 'action_request_validation_exception',
      reason: 'Validation Failed: 1: script or doc is missing;',
      index: opts.target.alias,
      id: opts.id,
    });
  }
  const compiledScript = opts.body.script
    ? parseScript(opts.body.script)
    : null;
  const maxRetries = Math.max(0, Math.min(opts.retryOnConflict ?? 0, 20));
  const timeout = getDataApiConfig().kvTimeoutMs;
  const guarded = hasConcurrencyGuard(opts.guard);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const existing = await readDocWithVersion(
      opts.collection,
      opts.id,
      timeout,
    );
    if (!existing.found) {
      verifyGuardAgainstExisting(
        opts.guard,
        existing,
        opts.target.alias,
        opts.id,
      );
      const canUpsert =
        opts.body.upsert !== undefined ||
        (opts.body.doc_as_upsert === true && opts.body.doc !== undefined) ||
        (opts.body.scripted_upsert === true && compiledScript !== null);
      if (!canUpsert) {
        throw new DataApiError({
          status: 404,
          type: 'document_missing_exception',
          reason: `[${opts.id}]: document missing`,
          index: opts.target.alias,
          id: opts.id,
        });
      }
      let upsertSeed: Record<string, unknown> = structuredClone(
        opts.body.upsert ?? opts.body.doc ?? {},
      );
      if (opts.body.scripted_upsert && compiledScript) {
        const evalRes = evaluateScriptOnDoc(
          compiledScript,
          upsertSeed,
          opts.body.script?.params ?? {},
        );
        if (evalRes.op === 'noop' || evalRes.op === 'delete') {
          return {
            status: 200,
            body: {
              _index: opts.target.alias,
              _id: opts.id,
              _version: 1,
              result: 'noop',
              _shards: SHARDS_OK,
              _seq_no: 0,
              _primary_term: 1,
            },
          };
        }
        upsertSeed = evalRes.doc;
      }
      try {
        return await createDocInCollection({
          collection: opts.collection,
          target: opts.target,
          id: opts.id,
          rawDoc: upsertSeed,
        });
      } catch (err) {
        if (
          err instanceof DataApiError &&
          err.status === 409 &&
          attempt < maxRetries
        ) {
          continue;
        }
        throw err;
      }
    }

    verifyGuardAgainstExisting(
      opts.guard,
      existing,
      opts.target.alias,
      opts.id,
    );

    let nextDoc: Record<string, unknown>;
    let opAction: 'index' | 'noop' | 'delete' = 'index';
    if (compiledScript) {
      const evalRes = evaluateScriptOnDoc(
        compiledScript,
        existing.doc,
        opts.body.script?.params ?? {},
      );
      opAction = evalRes.op;
      nextDoc = evalRes.doc;
    } else {
      nextDoc = mergePartialDoc(existing.doc, opts.body.doc!);
    }

    const detectNoop = opts.body.detect_noop !== false;
    if (
      opAction === 'noop' ||
      (!compiledScript &&
        detectNoop &&
        (isDeepStrictEqual(existing.doc, nextDoc) ||
          canonicalJson(existing.doc) === canonicalJson(nextDoc)))
    ) {
      return {
        status: 200,
        body: {
          _index: opts.target.alias,
          _id: opts.id,
          _version: existing.version,
          result: 'noop',
          _shards: SHARDS_OK,
          _seq_no: existing.version,
          _primary_term: 1,
        },
      };
    }

    if (opAction === 'delete') {
      const access = resolveSourceAccess(opts.eff, {
        id: opts.target.source._id,
        alias: opts.target.alias,
        name: opts.target.source.name,
      });
      if (
        !opts.eff.superuser &&
        !access.privileges.has('delete') &&
        !access.privileges.has('manage')
      ) {
        throw new DataApiError({
          status: 403,
          type: 'security_exception',
          reason: `no permissions for [delete] via script ctx.op on [${opts.target.alias}]`,
          index: opts.target.alias,
        });
      }
      const delRes = await deleteDocInCollection({
        collection: opts.collection,
        target: opts.target,
        id: opts.id,
        guard: { cas: String(existing.cas) },
      });
      return { status: 200, body: delRes.body };
    }

    validateDocKeyAndSize(opts.id, nextDoc, opts.target.alias);
    try {
      const nextVer = existing.version + 1;
      await opts.collection.mutateIn(
        opts.id,
        [
          MutateInSpec.upsert('cbt.v', nextVer, {
            createPath: true,
            xattr: true,
          }),
          MutateInSpec.replace('', nextDoc),
        ],
        {
          storeSemantics: StoreSemantics.Replace,
          cas: existing.cas,
          preserveExpiry: true,
          timeout,
        },
      );
      return {
        status: 200,
        body: {
          _index: opts.target.alias,
          _id: opts.id,
          _version: nextVer,
          result: 'updated',
          _shards: SHARDS_OK,
          _seq_no: nextVer,
          _primary_term: 1,
        },
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'CasMismatchError') {
        if (!guarded && attempt < maxRetries) {
          continue;
        }
        throw new DataApiError({
          status: 409,
          type: 'version_conflict_engine_exception',
          reason: `[${opts.id}]: version conflict on update`,
          index: opts.target.alias,
          id: opts.id,
        });
      }
      throw mapKvError(err, opts.target.alias, opts.id);
    }
  }

  throw new DataApiError({
    status: 409,
    type: 'version_conflict_engine_exception',
    reason: `[${opts.id}]: version conflict after ${maxRetries} retries`,
    index: opts.target.alias,
    id: opts.id,
  });
}
