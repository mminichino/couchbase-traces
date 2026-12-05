import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import { isInvalidKvKey } from '@couchbase-traces/common-utils/dist/ingest/writer';

import { getDataApiConfig } from './config';

export type ConcurrencyGuard = {
  cas?: string;
  ifSeqNo?: number;
  ifPrimaryTerm?: number;
  expectedVersion?: number;
};

export function validateDocKeyAndSize(
  id: string,
  doc: Record<string, unknown> | undefined,
  indexAlias: string,
): void {
  if (isInvalidKvKey(id)) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Document _id [${id.slice(0, 64)}] must be 1..250 UTF-8 bytes with no NUL characters`,
      index: indexAlias,
      id,
    });
  }
  if (doc !== undefined) {
    const maxBytes = getDataApiConfig().maxDocBytes;
    const bytes = Buffer.byteLength(JSON.stringify(doc), 'utf8');
    if (bytes > maxBytes) {
      throw new DataApiError({
        status: 413,
        type: 'payload_too_large_exception',
        reason: `Document size [${bytes}] exceeds max [${maxBytes}] bytes`,
        index: indexAlias,
        id,
      });
    }
  }
}

export function hasConcurrencyGuard(
  guard: ConcurrencyGuard | undefined,
): boolean {
  return Boolean(
    guard &&
      (guard.cas !== undefined ||
        guard.ifSeqNo !== undefined ||
        guard.ifPrimaryTerm !== undefined ||
        guard.expectedVersion !== undefined),
  );
}

export function verifyGuardAgainstExisting(
  guard: ConcurrencyGuard | undefined,
  existing: { found: true; version: number; cas: unknown } | { found: false },
  indexAlias: string,
  id: string,
): string | undefined {
  if (!guard || !hasConcurrencyGuard(guard)) return undefined;

  if (guard.ifPrimaryTerm !== undefined && guard.ifPrimaryTerm !== 1) {
    throw new DataApiError({
      status: 409,
      type: 'version_conflict_engine_exception',
      reason: `[${id}]: version conflict, required seqNo [${guard.ifSeqNo ?? 0}], primary term [${guard.ifPrimaryTerm}]. current document has primary term [1]`,
      index: indexAlias,
      id,
    });
  }
  if (!existing.found) {
    throw new DataApiError({
      status: 409,
      type: 'version_conflict_engine_exception',
      reason: `[${id}]: version conflict, document missing`,
      index: indexAlias,
      id,
    });
  }
  if (guard.ifSeqNo !== undefined && existing.version !== guard.ifSeqNo) {
    throw new DataApiError({
      status: 409,
      type: 'version_conflict_engine_exception',
      reason: `[${id}]: version conflict, required seqNo [${guard.ifSeqNo}], primary term [1]. current document has seqNo [${existing.version}] and primary term [1]`,
      index: indexAlias,
      id,
    });
  }
  if (
    guard.expectedVersion !== undefined &&
    existing.version !== guard.expectedVersion
  ) {
    throw new DataApiError({
      status: 409,
      type: 'version_conflict_engine_exception',
      reason: `[${id}]: version conflict, current version [${existing.version}] is different than [${guard.expectedVersion}]`,
      index: indexAlias,
      id,
    });
  }
  if (guard.cas !== undefined && String(existing.cas) !== guard.cas) {
    throw new DataApiError({
      status: 409,
      type: 'version_conflict_engine_exception',
      reason: `[${id}]: version conflict, CAS mismatch`,
      index: indexAlias,
      id,
    });
  }
  return String(existing.cas);
}

export function mapKvError(
  err: unknown,
  index?: string,
  id?: string,
): DataApiError {
  if (err instanceof DataApiError) return err;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : 'KV operation failed';
  if (name === 'ValueTooLargeError') {
    return new DataApiError({
      status: 413,
      type: 'payload_too_large_exception',
      reason: msg,
      index,
      id,
    });
  }
  if (name === 'InvalidArgumentError') {
    return new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: msg,
      index,
      id,
    });
  }
  if (name.includes('Timeout')) {
    return new DataApiError({
      status: 504,
      type: 'timeout_exception',
      reason: msg,
      index,
      id,
    });
  }
  return new DataApiError({
    status: 500,
    type: 'internal_server_error',
    reason: msg,
    index,
    id,
  });
}
