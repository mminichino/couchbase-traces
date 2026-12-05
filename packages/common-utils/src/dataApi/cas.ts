import { DataApiError } from './errors';

const UINT32_MAX = 0xffffffff;
const UINT32_MASK = 0xffffffffn;

export type SplitCas = {
  seqNo: number;
  primaryTerm: number;
};

/**
 * Splits a 64-bit unsigned Couchbase CAS token into two exact 32-bit unsigned
 * integers so standard JSON clients (`JSON.parse` IEEE-754 doubles) round-trip
 * optimistic concurrency tokens without precision loss:
 *   - `seqNo` = low 32 bits (`0 .. 4294967295`)
 *   - `primaryTerm` = high 32 bits (`1 .. 4294967295`, clamped to >= 1 only if 0
 *     when CAS is 0; real Couchbase CAS values have non-zero high bits or we
 *     encode `primaryTerm = high32 + 1`? Wait: let's check reconstructCas!)
 *
 *Wait — let's ensure bijective 64-bit round-trip even when high32 is 0!
 */
export function casToBigInt(cas: unknown): bigint {
  if (typeof cas === 'bigint') {
    return cas & 0xffffffffffffffffn;
  }
  if (typeof cas === 'number') {
    if (!Number.isFinite(cas) || cas < 0) return 0n;
    return BigInt(Math.trunc(cas));
  }
  if (typeof cas === 'string') {
    const trimmed = cas.trim();
    if (trimmed === '') return 0n;
    if (/^0x[0-9a-fA-F]+$/.test(trimmed) || /^\d+$/.test(trimmed)) {
      return BigInt(trimmed) & 0xffffffffffffffffn;
    }
  }
  if (cas != null && typeof cas === 'object') {
    // Couchbase Node SDK Cas object implements toString() returning decimal string
    // and raw Buffer in some versions.
    const str = String(cas);
    if (/^\d+$/.test(str) || /^0x[0-9a-fA-F]+$/.test(str)) {
      return BigInt(str) & 0xffffffffffffffffn;
    }
    if (Buffer.isBuffer(cas) && cas.length >= 8) {
      return cas.readBigUInt64LE(0);
    }
  }
  throw new DataApiError({
    status: 500,
    type: 'internal_server_error',
    reason: 'Unable to parse Couchbase CAS value',
  });
}

/**
 * Bijective split of 64-bit CAS into `(_seq_no, _primary_term)`:
 * - `seqNo` = low 32 bits (`0 .. 4294967295`)
 * - `primaryTerm` = `(high 32 bits) + 1` (`1 .. 4294967296`, exact safe integer
 *   in IEEE-754 since `2^32 < Number.MAX_SAFE_INTEGER = 2^53 - 1`, and strictly
 *   positive `>= 1` as document-API clients require `_primary_term >= 1`!).
 */
export function splitCas(cas: unknown): SplitCas {
  const raw = casToBigInt(cas);
  const low = Number(raw & UINT32_MASK);
  const high = Number((raw >> 32n) & UINT32_MASK);
  return {
    seqNo: low,
    primaryTerm: high + 1,
  };
}

/**
 * Reconstructs the exact 64-bit decimal CAS string expected by the Couchbase SDK
 * from `(if_seq_no, if_primary_term)`.
 */
export function reconstructCas(seqNo: number, primaryTerm: number): string {
  if (
    !Number.isInteger(seqNo) ||
    seqNo < 0 ||
    seqNo > UINT32_MAX ||
    !Number.isInteger(primaryTerm) ||
    primaryTerm < 1 ||
    primaryTerm > UINT32_MAX + 1
  ) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason:
        'if_seq_no must be a 32-bit non-negative integer and if_primary_term must be >= 1',
    });
  }
  const high = BigInt(primaryTerm - 1) & UINT32_MASK;
  const low = BigInt(seqNo) & UINT32_MASK;
  return ((high << 32n) | low).toString(10);
}

export function parseConcurrencyQueryParams(query: {
  if_seq_no?: unknown;
  if_primary_term?: unknown;
  version?: unknown;
  version_type?: unknown;
}): {
  cas?: string;
  seqNo?: number;
  primaryTerm?: number;
  expectedVersion?: number;
} {
  const rawVerType = query.version_type;
  if (
    rawVerType !== undefined &&
    rawVerType !== '' &&
    String(rawVerType) !== 'internal'
  ) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `external versioning [version_type=${String(rawVerType)}] is not supported; only [internal] is allowed`,
    });
  }

  let expectedVersion: number | undefined;
  if (query.version !== undefined && query.version !== '') {
    expectedVersion = parsePositiveInt(query.version, 'version');
  }

  const rawSeq = query.if_seq_no;
  const rawTerm = query.if_primary_term;
  const hasSeq = rawSeq !== undefined && rawSeq !== '';
  const hasTerm = rawTerm !== undefined && rawTerm !== '';

  if (!hasSeq && !hasTerm) {
    return { ...(expectedVersion !== undefined ? { expectedVersion } : {}) };
  }
  if (hasSeq !== hasTerm) {
    throw new DataApiError({
      status: 400,
      type: 'action_request_validation_exception',
      reason:
        'Validation Failed: 1: if_seq_no and if_primary_term must both be specified together;',
    });
  }

  const seqNo = parseNonNegativeInt(rawSeq, 'if_seq_no');
  const primaryTerm = parsePositiveInt(rawTerm, 'if_primary_term');
  const cas = reconstructCas(seqNo, primaryTerm);
  return {
    cas,
    seqNo,
    primaryTerm,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  };
}

function parseNonNegativeInt(raw: unknown, name: string): number {
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `${name} must be a non-negative integer, got [${String(raw)}]`,
    });
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 0 || n > UINT32_MAX) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `${name} out of range: [${str}]`,
    });
  }
  return n;
}

function parsePositiveInt(raw: unknown, name: string): number {
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `${name} must be a positive integer (>= 1), got [${String(raw)}]`,
    });
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 1 || n > UINT32_MAX + 1) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `${name} out of range: [${str}]`,
    });
  }
  return n;
}
