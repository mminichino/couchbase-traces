import { isUnsafeIntegerString } from './largeIntegers';
import { normalizeSeverityToken } from './logPatterns';
import { parseTimestampValue } from './timestamps';
import type { FieldValueType, UploadMapping, UploadRowError } from './types';

const SEVERITY_NUMBERS = new Map<string, number>([
  ['TRACE', 1],
  ['DEBUG', 5],
  ['INFO', 9],
  ['NOTICE', 10],
  ['WARN', 13],
  ['ERROR', 17],
  ['FATAL', 21],
]);

function coerceValue(
  raw: unknown,
  targetType: FieldValueType,
  emptyAsNull: boolean,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw === 'string' && raw === '') {
    return { ok: true, value: emptyAsNull ? null : '' };
  }

  switch (targetType) {
    case 'string':
      return {
        ok: true,
        value: typeof raw === 'object' ? JSON.stringify(raw) : String(raw),
      };
    case 'number': {
      if (typeof raw === 'number') {
        return Number.isFinite(raw)
          ? { ok: true, value: raw }
          : { ok: false, reason: 'Non-finite number' };
      }
      const str = String(raw).trim();
      const num = Number(str);
      if (!str || Number.isNaN(num) || !Number.isFinite(num)) {
        return { ok: false, reason: `Cannot coerce "${str}" to number` };
      }
      if (isUnsafeIntegerString(str)) {
        // Rounding would silently change the stored value.
        return {
          ok: false,
          reason: `Integer "${str}" is outside the safe number range; use the string type`,
        };
      }
      return { ok: true, value: num };
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return { ok: true, value: raw };
      const str = String(raw).trim().toLowerCase();
      if (str === 'true' || str === '1' || str === 'yes') {
        return { ok: true, value: true };
      }
      if (str === 'false' || str === '0' || str === 'no') {
        return { ok: true, value: false };
      }
      return { ok: false, reason: `Cannot coerce "${String(raw)}" to boolean` };
    }
    case 'json': {
      if (typeof raw === 'object') return { ok: true, value: raw };
      const str = String(raw).trim();
      try {
        return { ok: true, value: JSON.parse(str) };
      } catch {
        return {
          ok: false,
          reason: `Cannot parse "${str.slice(0, 80)}" as JSON`,
        };
      }
    }
  }
}

export type TransformedUploadRow =
  | {
      ok: true;
      doc: Record<string, unknown>;
      eventTimeMs: number;
    }
  | {
      ok: false;
      error: UploadRowError;
    };

export function transformParsedRecord(
  rawRecord: Record<string, unknown>,
  line: number,
  mapping: UploadMapping,
  opts?: {
    targetTimestampField?: string;
    nowMs?: number;
    referenceYear?: number;
  },
): TransformedUploadRow {
  const dropSet = new Set(mapping.dropFields);
  const renameMap = new Map(Object.entries(mapping.fieldRenames));
  const typeMap = new Map(Object.entries(mapping.fieldTypes));
  const rawMap = new Map(Object.entries(rawRecord));
  const nowMs = opts?.nowMs ?? Date.now();
  const targetTsField =
    opts?.targetTimestampField ||
    (mapping.mapToOtelLogs
      ? 'Timestamp'
      : mapping.timestampField
        ? (renameMap.get(mapping.timestampField) ?? mapping.timestampField)
        : 'Timestamp');

  let eventTimeMs = nowMs;
  let timestampIso = new Date(nowMs).toISOString();

  if (mapping.timestampField) {
    const rawTs = rawMap.get(mapping.timestampField);
    if (rawTs !== undefined && rawTs !== null && rawTs !== '') {
      const parsedTs = parseTimestampValue(rawTs, {
        format: mapping.timestampFormat,
        timezone: mapping.timezone,
        referenceYear: opts?.referenceYear,
      });
      if (!parsedTs) {
        return {
          ok: false,
          error: {
            line,
            message: `Invalid timestamp in field "${mapping.timestampField}": ${String(rawTs).slice(0, 80)}`,
          },
        };
      }
      eventTimeMs = parsedTs.epochMs;
      timestampIso = parsedTs.isoUtc;
    }
  }

  const transformed = new Map<string, unknown>();

  for (const [srcName, rawVal] of rawMap.entries()) {
    if (dropSet.has(srcName)) continue;
    const dstName = renameMap.get(srcName) || srcName;
    if (srcName === mapping.timestampField) {
      transformed.set(dstName, timestampIso);
      continue;
    }
    const desiredType = typeMap.get(srcName);
    if (desiredType) {
      const coerced = coerceValue(rawVal, desiredType, mapping.emptyAsNull);
      if (!coerced.ok) {
        return {
          ok: false,
          error: {
            line,
            message: `Field "${srcName}": ${coerced.reason}`,
          },
        };
      }
      transformed.set(dstName, coerced.value);
    } else if (rawVal === '' && mapping.emptyAsNull) {
      transformed.set(dstName, null);
    } else {
      transformed.set(dstName, rawVal);
    }
  }

  for (const [attrKey, attrVal] of Object.entries(mapping.staticAttributes)) {
    transformed.set(attrKey, attrVal);
  }

  if (!mapping.mapToOtelLogs) {
    if (!transformed.has(targetTsField)) {
      transformed.set(targetTsField, timestampIso);
    }
    return {
      ok: true,
      doc: Object.fromEntries(transformed),
      eventTimeMs,
    };
  }

  return {
    ok: true,
    doc: toOtelLogShape(transformed, timestampIso, mapping, renameMap),
    eventTimeMs,
  };
}

function toOtelLogShape(
  fields: Map<string, unknown>,
  timestampIso: string,
  mapping: UploadMapping,
  renameMap: Map<string, string>,
): Record<string, unknown> {
  const bodyCandidateKeys = [
    mapping.bodyField
      ? (renameMap.get(mapping.bodyField) ?? mapping.bodyField)
      : undefined,
    'Body',
    'message',
    'msg',
    'body',
    'log',
  ].filter((k): k is string => Boolean(k));

  let bodyKeyUsed: string | undefined;
  let bodyValue = '';
  for (const key of bodyCandidateKeys) {
    const val = fields.get(key);
    if (val !== undefined && val !== null) {
      bodyKeyUsed = key;
      bodyValue = typeof val === 'string' ? val : JSON.stringify(val);
      break;
    }
  }
  if (!bodyKeyUsed) {
    bodyValue = JSON.stringify(Object.fromEntries(fields));
  }

  const sevCandidateKeys = [
    mapping.severityField
      ? (renameMap.get(mapping.severityField) ?? mapping.severityField)
      : undefined,
    'SeverityText',
    'severity',
    'level',
    'lvl',
  ].filter((k): k is string => Boolean(k));

  let sevKeyUsed: string | undefined;
  let sevText = 'INFO';
  for (const key of sevCandidateKeys) {
    const val = fields.get(key);
    if (typeof val === 'string' && val.trim()) {
      sevKeyUsed = key;
      sevText = normalizeSeverityToken(val);
      break;
    }
  }

  const svcCandidateKeys = [
    mapping.serviceNameField
      ? (renameMap.get(mapping.serviceNameField) ?? mapping.serviceNameField)
      : undefined,
    'ServiceName',
    'service',
    'app',
    'service.name',
  ].filter((k): k is string => Boolean(k));

  let svcKeyUsed: string | undefined;
  const rawSvc = fields.get('ServiceName');
  let serviceName = rawSvc ? String(rawSvc) : 'uploaded-file';
  for (const key of svcCandidateKeys) {
    const val = fields.get(key);
    if (typeof val === 'string' && val.trim()) {
      svcKeyUsed = key;
      serviceName = val.trim();
      break;
    }
  }

  const tsRenamed = mapping.timestampField
    ? (renameMap.get(mapping.timestampField) ?? mapping.timestampField)
    : 'Timestamp';

  const existingLogAttrs = fields.get('LogAttributes');
  const logAttributes = new Map<string, unknown>(
    existingLogAttrs &&
    typeof existingLogAttrs === 'object' &&
    !Array.isArray(existingLogAttrs)
      ? Object.entries(existingLogAttrs)
      : [],
  );

  for (const [k, v] of fields.entries()) {
    if (
      k === 'Timestamp' ||
      k === 'ObservedTimestamp' ||
      k === 'LogAttributes' ||
      k === 'ResourceAttributes' ||
      k === tsRenamed ||
      k === bodyKeyUsed ||
      k === sevKeyUsed ||
      k === svcKeyUsed
    ) {
      continue;
    }
    if (v !== null && v !== undefined) {
      logAttributes.set(k, v);
    }
  }

  const traceId = fields.get('TraceId');
  const spanId = fields.get('SpanId');

  return {
    Timestamp: timestampIso,
    ObservedTimestamp: timestampIso,
    Body: bodyValue,
    SeverityText: sevText,
    SeverityNumber: SEVERITY_NUMBERS.get(sevText) ?? 9,
    ServiceName: serviceName,
    TraceId: typeof traceId === 'string' ? traceId : '',
    SpanId: typeof spanId === 'string' ? spanId : '',
    ResourceAttributes: { 'service.name': serviceName },
    LogAttributes: Object.fromEntries(logAttributes),
  };
}
