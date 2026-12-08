import type { Attributes } from '@opentelemetry/api';

/** The size at which one rrweb event is cut across several log records. */
export const MAX_CHUNK_BYTES = 972_800;

export const REPLAY_SCOPE = 'rum.rr-web';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Splits text into pieces of at most `maxBytes` UTF-8 bytes, cutting only
 * between code points so that joining the pieces gives back the exact text.
 */
export function splitIntoChunks(
  text: string,
  maxBytes: number = MAX_CHUNK_BYTES,
): string[] {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return [text];
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; ) {
    let end = Math.min(start + maxBytes, bytes.length);
    // A continuation byte (10xxxxxx) means the cut landed inside a character.
    while (end < bytes.length && end > start && (bytes[end] & 0xc0) === 0x80) {
      end--;
    }
    chunks.push(decoder.decode(bytes.subarray(start, end)));
    start = end;
  }
  return chunks;
}

export type ReplayRecord = {
  /** Milliseconds since the epoch, from the rrweb event. */
  time: number;
  body: string;
  attributes: Record<string, string | number>;
};

type AnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean }
  | { arrayValue: { values: AnyValue[] } };

function anyValue(value: unknown): AnyValue {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value))
    return { arrayValue: { values: value.map(anyValue) } };
  return { stringValue: String(value) };
}

export function keyValues(attributes: Attributes | Record<string, unknown>) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: anyValue(value) }));
}

const nanos = (millis: number): string => `${Math.trunc(millis)}000000`;

/** An OTLP/JSON logs request: one scope, one record per chunk. */
export function toOtlpJson(
  resource: Attributes,
  records: ReplayRecord[],
): string {
  return JSON.stringify({
    resourceLogs: [
      {
        resource: { attributes: keyValues(resource) },
        scopeLogs: [
          {
            scope: { name: REPLAY_SCOPE },
            logRecords: records.map(record => ({
              timeUnixNano: nanos(record.time),
              observedTimeUnixNano: nanos(record.time),
              body: { stringValue: record.body },
              attributes: keyValues(record.attributes),
            })),
          },
        ],
      },
    ],
  });
}
