import { parseJsonPreservingLargeIntegers } from './largeIntegers';
import {
  isPlainObject,
  type ParsedRecordItem,
  stripLeadingBomOnce,
} from './parserShared';
import type { UploadRowError } from './types';

export { StreamingJsonArrayParser } from './jsonArrayParser';
export type { ParsedRecordItem } from './parserShared';
export { inferValueTypeFromSamples } from './typeInference';

/** Matches the Couchbase document limit and `CBT_DATA_API_MAX_DOC_BYTES`. */
export const DEFAULT_MAX_NDJSON_LINE_BYTES = 20 * 1024 * 1024;

export class NdjsonLineTooLongError extends Error {
  readonly code = 'LINE_TOO_LONG';

  constructor(
    readonly line: number,
    readonly maxBytes: number,
  ) {
    super(
      `Line ${line} exceeds the maximum document size of ${maxBytes} bytes`,
    );
    this.name = 'NdjsonLineTooLongError';
  }
}

export type StreamingNdjsonParserOptions = {
  /** Abort once a single line (pending or complete) grows past this size. */
  maxLineBytes?: number;
};

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Linear-time NDJSON parser. An unterminated line is kept as a list of chunks,
 * so each byte is scanned for a newline exactly once and joined at most once,
 * no matter how many chunks the line spans.
 */
export class StreamingNdjsonParser {
  private readonly maxLineBytes: number;
  private pending: string[];
  private pendingBytes: number;
  private currentLine: number;
  private sawFirstChunk: boolean;

  constructor(opts: StreamingNdjsonParserOptions = {}) {
    this.maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_NDJSON_LINE_BYTES;
    this.pending = [];
    this.pendingBytes = 0;
    this.currentLine = 1;
    this.sawFirstChunk = false;
  }

  push(chunk: string): {
    items: ParsedRecordItem[];
    errors: UploadRowError[];
  } {
    const normalized = stripLeadingBomOnce(chunk, this.sawFirstChunk);
    this.sawFirstChunk = normalized.seen;
    const text = normalized.text;

    const items: ParsedRecordItem[] = [];
    const errors: UploadRowError[] = [];

    let start = 0;
    let newlineIdx = text.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = this.completeLine(text.slice(start, newlineIdx));
      this.parseSingleLine(rawLine, this.currentLine++, items, errors);
      start = newlineIdx + 1;
      newlineIdx = text.indexOf('\n', start);
    }
    if (start < text.length) {
      this.appendPending(text.slice(start));
    }

    return { items, errors };
  }

  finish(): { items: ParsedRecordItem[]; errors: UploadRowError[] } {
    const items: ParsedRecordItem[] = [];
    const errors: UploadRowError[] = [];
    const trailing = this.pending.join('');
    this.pending = [];
    this.pendingBytes = 0;
    if (trailing.trim().length > 0) {
      this.parseSingleLine(
        stripCr(trailing),
        this.currentLine++,
        items,
        errors,
      );
    }
    return { items, errors };
  }

  private appendPending(segment: string): void {
    this.pendingBytes += utf8ByteLength(segment);
    if (this.pendingBytes > this.maxLineBytes) {
      this.discardPending();
      throw new NdjsonLineTooLongError(this.currentLine, this.maxLineBytes);
    }
    this.pending.push(segment);
  }

  private completeLine(lastSegment: string): string {
    if (this.pending.length === 0) {
      if (utf8ByteLength(lastSegment) > this.maxLineBytes) {
        throw new NdjsonLineTooLongError(this.currentLine, this.maxLineBytes);
      }
      return stripCr(lastSegment);
    }
    this.appendPending(lastSegment);
    const joined = this.pending.join('');
    this.discardPending();
    return stripCr(joined);
  }

  private discardPending(): void {
    this.pending = [];
    this.pendingBytes = 0;
  }

  private parseSingleLine(
    rawLine: string,
    lineNum: number,
    items: ParsedRecordItem[],
    errors: UploadRowError[],
  ): void {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const parsed = parseJsonPreservingLargeIntegers(trimmed);
      if (!isPlainObject(parsed)) {
        errors.push({
          line: lineNum,
          message: 'Expected a JSON object per line',
          raw: trimmed.slice(0, 512),
        });
        return;
      }
      items.push({ line: lineNum, record: parsed });
    } catch (err) {
      errors.push({
        line: lineNum,
        message:
          err instanceof Error ? err.message : 'Invalid JSON object line',
        raw: trimmed.slice(0, 512),
      });
    }
  }
}

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}
