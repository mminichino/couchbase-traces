import { isRecord } from '@/couchbase/cluster';

import { DataApiError } from './errors';
import type { BulkActionKind, BulkActionMeta } from './ndjson';

function isBulkActionKind(value: string): value is BulkActionKind {
  return (
    value === 'index' ||
    value === 'create' ||
    value === 'update' ||
    value === 'delete'
  );
}

export function parseBulkActionLine(
  line: string,
  defaultIndex?: string,
): { action: BulkActionKind; meta: BulkActionMeta } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Malformed action/metadata line [${line.slice(0, 120)}]: ${err instanceof Error ? err.message : 'invalid JSON'}`,
    });
  }

  if (!isRecord(parsed)) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: 'Malformed action/metadata line: expected JSON object',
    });
  }

  const keys = Object.keys(parsed);
  if (keys.length !== 1) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Malformed action/metadata line: expected exactly one action key, got [${keys.join(', ')}]`,
    });
  }

  const rawAction = keys[0]!;
  if (!isBulkActionKind(rawAction)) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Invalid bulk action [${rawAction}]; expected index, create, update, or delete`,
    });
  }
  const action = rawAction;

  const rawMeta = Reflect.get(parsed, action);
  if (!isRecord(rawMeta)) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Action metadata for [${action}] must be a JSON object`,
    });
  }

  const m = rawMeta;
  const resolvedIndex =
    typeof m._index === 'string' && m._index !== '' ? m._index : defaultIndex;

  if (!resolvedIndex) {
    throw new DataApiError({
      status: 400,
      type: 'action_request_validation_exception',
      reason: `Validation Failed: 1: index is missing for [${action}] operation;`,
    });
  }

  if (
    m.version_type !== undefined &&
    m.version_type !== '' &&
    m.version_type !== 'internal'
  ) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `external versioning [version_type=${String(m.version_type)}] is not supported; only [internal] is allowed`,
    });
  }

  let version: number | undefined;
  if (m.version !== undefined) {
    if (
      typeof m.version !== 'number' ||
      !Number.isInteger(m.version) ||
      m.version < 1
    ) {
      throw new DataApiError({
        status: 400,
        type: 'illegal_argument_exception',
        reason: 'version in bulk metadata must be a positive integer',
      });
    }
    version = m.version;
  }

  let ifSeqNo: number | undefined;
  let ifPrimaryTerm: number | undefined;
  if (m.if_seq_no !== undefined) {
    if (
      typeof m.if_seq_no !== 'number' ||
      !Number.isInteger(m.if_seq_no) ||
      m.if_seq_no < 0
    ) {
      throw new DataApiError({
        status: 400,
        type: 'illegal_argument_exception',
        reason: 'if_seq_no in bulk metadata must be a non-negative integer',
      });
    }
    ifSeqNo = m.if_seq_no;
  }
  if (m.if_primary_term !== undefined) {
    if (
      typeof m.if_primary_term !== 'number' ||
      !Number.isInteger(m.if_primary_term) ||
      m.if_primary_term < 1
    ) {
      throw new DataApiError({
        status: 400,
        type: 'illegal_argument_exception',
        reason: 'if_primary_term in bulk metadata must be a positive integer',
      });
    }
    ifPrimaryTerm = m.if_primary_term;
  }
  if ((ifSeqNo !== undefined) !== (ifPrimaryTerm !== undefined)) {
    throw new DataApiError({
      status: 400,
      type: 'action_request_validation_exception',
      reason:
        'Validation Failed: 1: if_seq_no and if_primary_term must both be specified together;',
    });
  }

  return {
    action,
    meta: {
      _index: resolvedIndex,
      ...(typeof m._id === 'string' && m._id !== '' ? { _id: m._id } : {}),
      ...(ifSeqNo !== undefined ? { if_seq_no: ifSeqNo } : {}),
      ...(ifPrimaryTerm !== undefined
        ? { if_primary_term: ifPrimaryTerm }
        : {}),
      ...(version !== undefined ? { version } : {}),
      ...(typeof m.retry_on_conflict === 'number'
        ? { retry_on_conflict: m.retry_on_conflict }
        : {}),
      ...(typeof m.routing === 'string' ? { routing: m.routing } : {}),
      ...(typeof m.require_alias === 'boolean'
        ? { require_alias: m.require_alias }
        : {}),
    },
  };
}
