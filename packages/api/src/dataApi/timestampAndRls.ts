import {
  keyspace as renderKeyspace,
  quoteIdent,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlpp';
import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import {
  computeDocumentExpiry,
  resolveTtlMs,
  ttlEnvForSourceKind,
} from '@couchbase-traces/common-utils/dist/ingest/ttl';
import { QueryScanConsistency } from 'couchbase';

import type { SourceDocument } from '@/metadata/schemas/source';

import {
  leaseSourceQueryCluster,
  type ResolvedDataTarget,
} from './targetResolver';

const SIMPLE_IDENT_RE = /^@?[A-Za-z_][A-Za-z0-9_]*$/;

export function primaryTimestampField(source: SourceDocument): string {
  const raw = source.timestampValueExpression?.trim() ?? '';
  const stripped =
    raw.startsWith('`') && raw.endsWith('`') && raw.length > 2
      ? raw.slice(1, -1)
      : raw;
  return SIMPLE_IDENT_RE.test(stripped) ? stripped : 'Timestamp';
}

export function sourceTimestampNotMissingClause(
  source: SourceDocument,
  alias = 'd',
): string {
  const tsField = primaryTimestampField(source);
  return `${quoteIdent(alias)}.${quoteIdent(tsField)} IS NOT MISSING`;
}

export function isRefreshRequested(refreshParam: unknown): boolean {
  return (
    refreshParam === 'true' ||
    refreshParam === true ||
    refreshParam === 'wait_for' ||
    refreshParam === ''
  );
}

/**
 * Validates and normalizes the incoming document's timestamp field, supporting
 * both the source's `timestampValueExpression` (e.g. `Timestamp`) and standard
 * shipper `@timestamp` payloads, and computes the Couchbase KV expiry `Date`.
 */
export function prepareDocumentForWrite(
  rawDoc: Record<string, unknown>,
  source: SourceDocument,
  indexAlias: string,
  nowMs: number = Date.now(),
  freshObject = false,
  precomputed?: { tsField: string; ttlMs: number },
): { doc: Record<string, unknown>; expiry?: Date } {
  const doc = freshObject ? { ...rawDoc } : structuredClone(rawDoc);
  const tsField = precomputed?.tsField ?? primaryTimestampField(source);
  const format = source.timestampFormat ?? 'iso8601';

  let rawTs = Object.hasOwn(doc, tsField)
    ? Reflect.get(doc, tsField)
    : undefined;
  if (
    (rawTs === undefined || rawTs === null || rawTs === '') &&
    '@timestamp' in doc
  ) {
    rawTs = doc['@timestamp'];
  }
  if (
    (rawTs === undefined || rawTs === null || rawTs === '') &&
    'timestamp' in doc
  ) {
    rawTs = doc['timestamp'];
  }

  let eventTimeMs: number;
  if (rawTs === undefined || rawTs === null || rawTs === '') {
    if (source.allowMissingTimestamp) {
      eventTimeMs = nowMs;
      Reflect.set(
        doc,
        tsField,
        format === 'epoch_millis' ? nowMs : new Date(nowMs).toISOString(),
      );
    } else {
      throw new DataApiError({
        status: 400,
        type: 'mapper_parsing_exception',
        reason: `failed to parse field [${tsField}] of type [date]: required timestamp field is missing`,
        index: indexAlias,
      });
    }
  } else {
    const parsedMs = parseTimestampMillis(rawTs);
    if (parsedMs === null) {
      throw new DataApiError({
        status: 400,
        type: 'mapper_parsing_exception',
        reason: `failed to parse field [${tsField}] of type [date] in document with value '${String(rawTs)}'`,
        index: indexAlias,
      });
    }
    eventTimeMs = parsedMs;
    if (
      !Object.hasOwn(doc, tsField) ||
      Reflect.get(doc, tsField) === undefined
    ) {
      Reflect.set(
        doc,
        tsField,
        format === 'epoch_millis' ? parsedMs : new Date(parsedMs).toISOString(),
      );
    }
  }

  const ttlMs =
    precomputed?.ttlMs ??
    resolveTtlMs(process.env, ttlEnvForSourceKind(source.kind));
  // If historical backfill timestamp is older than now, anchor TTL to at least
  // `min(ttlMs, 24h)` from `nowMs` if `eventTimeMs + ttlMs <= nowMs`, so a newly
  // written backfill document does not expire before a subsequent GET.
  const baseMs = eventTimeMs + ttlMs <= nowMs ? nowMs : eventTimeMs;
  const { expiry } = computeDocumentExpiry(baseMs, ttlMs, nowMs - 1);
  return { doc, expiry };
}

export function parseTimestampMillis(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    // Heuristic: < 1e11 is epoch seconds, >= 1e11 and < 1e14 is ms, >= 1e14 is us/ns
    if (raw < 1e11) return Math.trunc(raw * 1000);
    if (raw < 1e14) return Math.trunc(raw);
    if (raw < 1e17) return Math.trunc(raw / 1e3);
    return Math.trunc(raw / 1e6);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      return parseTimestampMillis(Number(trimmed));
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Verifies which document IDs from `candidateIds` pass the caller's compiled
 * SQL++ row-level security predicate (`securityContext.rowPredicate`).
 * When `rowPredicate` is `null` (unrestricted rows), returns all `candidateIds`
 * immediately with zero SQL++ overhead.
 */
export async function filterAllowedDocIdsByRls(
  target: ResolvedDataTarget,
  candidateIds: string[],
): Promise<Set<string>> {
  if (candidateIds.length === 0) return new Set();
  const rowPred = target.securityContext.rowPredicate;
  if (!rowPred) {
    return new Set(candidateIds);
  }

  const ksSql = renderKeyspace(target.keyspace);
  const statement =
    `SELECT RAW META(${quoteIdent('d')}).id FROM ${ksSql} AS ${quoteIdent('d')} ` +
    `USE KEYS $__rls_keys WHERE (${rowPred.statement})`;

  const queryLease = await leaseSourceQueryCluster(target.source);
  try {
    const res = await queryLease.cluster.query(statement, {
      parameters: {
        ...rowPred.parameters,
        __rls_keys: candidateIds,
      },
      scanConsistency: QueryScanConsistency.NotBounded,
      timeout: 15_000,
    });

    return new Set(res.rows.map((id: unknown) => String(id)));
  } finally {
    queryLease.release();
  }
}
