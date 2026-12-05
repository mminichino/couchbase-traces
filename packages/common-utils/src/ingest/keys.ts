import { createHash, randomBytes } from 'node:crypto';

import { isRecord } from '@/couchbase/cluster';

/** Recursive key sort, no whitespace, numbers as JSON.stringify writes them. */
export function canonicalJson(value: unknown): string {
  return stringify(value);
}

function stringify(value: unknown): string {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return JSON.stringify(value);
  if (kind === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => stringify(item)).join(',')}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries
      .map(([key, val]) => `${JSON.stringify(key)}:${stringify(val)}`)
      .join(',')}}`;
  }
  return 'null';
}

export function contentHash(value: Record<string, unknown>): string {
  return createHash('sha256')
    .update(canonicalJson(value))
    .digest('hex')
    .slice(0, 32);
}

/** `<Timestamp>:<first 32 hex chars of SHA-256 of the canonical document>`. */
export function contentKey(
  timestamp: string,
  value: Record<string, unknown>,
): string {
  return `${timestamp}:${contentHash(value)}`;
}

/**
 * Span identity when both ids are present. An empty id uses the content-hash
 * form so a missing trace id cannot collide with every other empty-id span.
 */
export function spanKey(
  traceId: string,
  spanId: string,
  timestamp: string,
  value: Record<string, unknown>,
): string {
  if (traceId !== '' && spanId !== '') return `${traceId}:${spanId}`;
  return contentKey(timestamp, value);
}

/**
 * Generates a 20-character URL-safe random document ID (`[A-Za-z0-9_-]{20}`).
 * Never contains `:`, guaranteeing zero key collisions with ingest's
 * `<Timestamp>:<sha256>` or `<TraceId>:<SpanId>` key formats.
 */
export function generateDataApiId(): string {
  return randomBytes(15).toString('base64url');
}
