import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import { generateDataApiId } from '@couchbase-traces/common-utils/dist/ingest/keys';
import {
  type CasInput,
  type Collection,
  LookupInSpec,
  MutateInSpec,
  StoreSemantics,
} from 'couchbase';

import { getDataApiConfig } from './config';
import {
  type ConcurrencyGuard,
  mapKvError,
  validateDocKeyAndSize,
  verifyGuardAgainstExisting,
} from './kvGuards';
import type { ResolvedDataTarget } from './targetResolver';
import { prepareDocumentForWrite } from './timestampAndRls';

export type { ConcurrencyGuard };
export { mapKvError, validateDocKeyAndSize, verifyGuardAgainstExisting };

export const SHARDS_OK = { total: 1, successful: 1, failed: 0 };

const LOOKUP_VERSION_AND_DOC_SPECS = [
  LookupInSpec.get('cbt.v', { xattr: true }),
  LookupInSpec.get(''),
];
const CREATE_VERSION_SPEC = MutateInSpec.upsert('cbt.v', 1, {
  createPath: true,
  xattr: true,
});
const INCREMENT_VERSION_SPEC = MutateInSpec.increment('cbt.v', 1, {
  createPath: true,
  xattr: true,
});

export type WriteDocResponse = {
  _index: string;
  _id: string;
  _version: number;
  result: 'created' | 'updated' | 'deleted' | 'noop' | 'not_found';
  _shards: typeof SHARDS_OK;
  _seq_no: number;
  _primary_term: number;
};

export async function readDocWithVersion(
  collection: Collection,
  id: string,
  timeoutMs: number,
): Promise<
  | {
      found: true;
      doc: Record<string, unknown>;
      version: number;
      cas: CasInput;
    }
  | { found: false }
> {
  try {
    const res = await collection.lookupIn(id, LOOKUP_VERSION_AND_DOC_SPECS, {
      timeout: timeoutMs,
    });
    let version = 1;
    const vEntry = res.content[0];
    if (
      vEntry &&
      !vEntry.error &&
      typeof vEntry.value === 'number' &&
      Number.isFinite(vEntry.value) &&
      vEntry.value >= 1
    ) {
      version = Math.trunc(vEntry.value);
    }
    const rawDoc: unknown = res.content[1]?.value;
    return {
      found: true,
      doc: isRecord(rawDoc) ? rawDoc : {},
      version,
      cas: res.cas,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'DocumentNotFoundError') {
      return { found: false };
    }
    throw mapKvError(err);
  }
}

type CommonWriteOpts = {
  collection: Collection;
  target: ResolvedDataTarget;
  rawDoc: Record<string, unknown>;
  preValidatedDocSize?: boolean;
  nowMs?: number;
  kvTimeoutMs?: number;
  precomputedWriteMeta?: { tsField: string; ttlMs: number };
};

function prepareValidatedDocWrite(id: string, opts: CommonWriteOpts) {
  validateDocKeyAndSize(
    id,
    opts.preValidatedDocSize ? undefined : opts.rawDoc,
    opts.target.alias,
  );
  const { doc, expiry } = prepareDocumentForWrite(
    opts.rawDoc,
    opts.target.source,
    opts.target.alias,
    opts.nowMs ?? Date.now(),
    Boolean(opts.preValidatedDocSize),
    opts.precomputedWriteMeta,
  );
  const timeout = opts.kvTimeoutMs ?? getDataApiConfig().kvTimeoutMs;
  return { doc, expiry, timeout };
}

export async function createDocInCollection(
  opts: CommonWriteOpts & { id?: string },
): Promise<{ status: 201; body: WriteDocResponse }> {
  const id = opts.id ?? generateDataApiId();
  const { doc, expiry, timeout } = prepareValidatedDocWrite(id, opts);
  try {
    await opts.collection.mutateIn(
      id,
      [CREATE_VERSION_SPEC, MutateInSpec.replace('', doc)],
      {
        storeSemantics: StoreSemantics.Insert,
        ...(expiry ? { expiry } : {}),
        timeout,
      },
    );
    return {
      status: 201,
      body: {
        _index: opts.target.alias,
        _id: id,
        _version: 1,
        result: 'created',
        _shards: SHARDS_OK,
        _seq_no: 1,
        _primary_term: 1,
      },
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'DocumentExistsError') {
      throw new DataApiError({
        status: 409,
        type: 'version_conflict_engine_exception',
        reason: `[${id}]: version conflict, document already exists`,
        index: opts.target.alias,
        id,
      });
    }
    throw mapKvError(err, opts.target.alias, id);
  }
}

export async function indexDocInCollection(
  opts: CommonWriteOpts & { id: string; guard?: ConcurrencyGuard },
): Promise<{ status: 200 | 201; body: WriteDocResponse }> {
  const { doc, expiry, timeout } = prepareValidatedDocWrite(opts.id, opts);
  const needsPreRead = Boolean(
    opts.guard &&
      (opts.guard.ifSeqNo !== undefined ||
        opts.guard.ifPrimaryTerm !== undefined ||
        opts.guard.expectedVersion !== undefined),
  );
  let effectiveCas = opts.guard?.cas;
  if (needsPreRead) {
    const cur = await readDocWithVersion(opts.collection, opts.id, timeout);
    effectiveCas = verifyGuardAgainstExisting(
      opts.guard,
      cur,
      opts.target.alias,
      opts.id,
    );
  }
  try {
    const res = await opts.collection.mutateIn(
      opts.id,
      [INCREMENT_VERSION_SPEC, MutateInSpec.replace('', doc)],
      effectiveCas
        ? {
            storeSemantics: StoreSemantics.Replace,
            cas: effectiveCas,
            preserveExpiry: true,
            timeout,
          }
        : {
            storeSemantics: StoreSemantics.Upsert,
            ...(expiry ? { expiry } : {}),
            timeout,
          },
    );
    const version = Number(res.content[0]?.value ?? 1) || 1;
    const created = !effectiveCas && version === 1;
    return {
      status: created ? 201 : 200,
      body: {
        _index: opts.target.alias,
        _id: opts.id,
        _version: version,
        result: created ? 'created' : 'updated',
        _shards: SHARDS_OK,
        _seq_no: version,
        _primary_term: 1,
      },
    };
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === 'CasMismatchError' ||
        (effectiveCas && err.name === 'DocumentNotFoundError'))
    ) {
      throw new DataApiError({
        status: 409,
        type: 'version_conflict_engine_exception',
        reason: `[${opts.id}]: version conflict, optimistic concurrency CAS mismatch`,
        index: opts.target.alias,
        id: opts.id,
      });
    }
    throw mapKvError(err, opts.target.alias, opts.id);
  }
}

export async function deleteDocInCollection(opts: {
  collection: Collection;
  target: ResolvedDataTarget;
  id: string;
  guard?: ConcurrencyGuard;
}): Promise<{ status: 200 | 404; body: WriteDocResponse }> {
  validateDocKeyAndSize(opts.id, undefined, opts.target.alias);
  const timeout = getDataApiConfig().kvTimeoutMs;
  const existing = await readDocWithVersion(opts.collection, opts.id, timeout);
  const guardedCas = verifyGuardAgainstExisting(
    opts.guard,
    existing,
    opts.target.alias,
    opts.id,
  );
  if (!existing.found) {
    return {
      status: 404,
      body: {
        _index: opts.target.alias,
        _id: opts.id,
        _version: 1,
        result: 'not_found',
        _shards: SHARDS_OK,
        _seq_no: 0,
        _primary_term: 1,
      },
    };
  }
  try {
    await opts.collection.remove(opts.id, {
      cas: guardedCas ?? existing.cas,
      timeout,
    });
    const nextVer = existing.version + 1;
    return {
      status: 200,
      body: {
        _index: opts.target.alias,
        _id: opts.id,
        _version: nextVer,
        result: 'deleted',
        _shards: SHARDS_OK,
        _seq_no: nextVer,
        _primary_term: 1,
      },
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'CasMismatchError') {
      throw new DataApiError({
        status: 409,
        type: 'version_conflict_engine_exception',
        reason: `[${opts.id}]: version conflict on delete`,
        index: opts.target.alias,
        id: opts.id,
      });
    }
    if (
      err instanceof Error &&
      err.name === 'DocumentNotFoundError' &&
      !guardedCas
    ) {
      return {
        status: 404,
        body: {
          _index: opts.target.alias,
          _id: opts.id,
          _version: 1,
          result: 'not_found',
          _shards: SHARDS_OK,
          _seq_no: 0,
          _primary_term: 1,
        },
      };
    }
    throw mapKvError(err, opts.target.alias, opts.id);
  }
}
