import { isPlainDecimalString } from './csvParser';
import type { FieldValueType, UploadRowError } from './types';

export type ParsedRecordItem = {
  line: number;
  record: Record<string, unknown>;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function stripLeadingBomOnce(
  chunk: string,
  alreadySeen: boolean,
): { text: string; seen: true } {
  return {
    text: !alreadySeen && chunk.startsWith('\uFEFF') ? chunk.slice(1) : chunk,
    seen: true,
  };
}

export class StreamingNdjsonParser {
  private buffer: string;
  private currentLine: number;
  private sawFirstChunk: boolean;

  constructor() {
    this.buffer = '';
    this.currentLine = 1;
    this.sawFirstChunk = false;
  }

  push(chunk: string): {
    items: ParsedRecordItem[];
    errors: UploadRowError[];
  } {
    const normalized = stripLeadingBomOnce(chunk, this.sawFirstChunk);
    this.sawFirstChunk = normalized.seen;
    this.buffer += normalized.text;

    const items: ParsedRecordItem[] = [];
    const errors: UploadRowError[] = [];

    let newlineIdx = this.buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = this.buffer.slice(0, newlineIdx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newlineIdx + 1);
      const lineNum = this.currentLine++;
      this.parseSingleLine(rawLine, lineNum, items, errors);
      newlineIdx = this.buffer.indexOf('\n');
    }

    return { items, errors };
  }

  finish(): { items: ParsedRecordItem[]; errors: UploadRowError[] } {
    const items: ParsedRecordItem[] = [];
    const errors: UploadRowError[] = [];
    const trailing = this.buffer.replace(/\r$/, '');
    this.buffer = '';
    if (trailing.trim().length > 0) {
      this.parseSingleLine(trailing, this.currentLine++, items, errors);
    }
    return { items, errors };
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
      const parsed: unknown = JSON.parse(trimmed);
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

export class StreamingJsonArrayParser {
  private started: boolean;
  private ended: boolean;
  private inString: boolean;
  private escaped: boolean;
  private depth: number;
  private currentObj: string;
  private currentLine: number;
  private objStartLine: number;
  private sawFirstChunk: boolean;

  constructor() {
    this.started = false;
    this.ended = false;
    this.inString = false;
    this.escaped = false;
    this.depth = 0;
    this.currentObj = '';
    this.currentLine = 1;
    this.objStartLine = 1;
    this.sawFirstChunk = false;
  }

  push(chunk: string): {
    items: ParsedRecordItem[];
    errors: UploadRowError[];
  } {
    const normalized = stripLeadingBomOnce(chunk, this.sawFirstChunk);
    this.sawFirstChunk = normalized.seen;
    const { text } = normalized;

    const items: ParsedRecordItem[] = [];
    const errors: UploadRowError[] = [];

    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      if (ch === '\n') this.currentLine++;
      if (this.ended) continue;

      if (!this.started) {
        if (/\s/.test(ch)) continue;
        if (ch === '[') {
          this.started = true;
          continue;
        }
        errors.push({
          line: this.currentLine,
          message: 'Expected JSON array starting with "["',
        });
        this.ended = true;
        break;
      }

      if (this.depth === 0) {
        if (/\s|,/.test(ch)) continue;
        if (ch === ']') {
          this.ended = true;
          continue;
        }
        if (ch === '{') {
          this.depth = 1;
          this.objStartLine = this.currentLine;
          this.currentObj = '{';
          continue;
        }
        errors.push({
          line: this.currentLine,
          message: 'Expected JSON object element inside array',
        });
        this.ended = true;
        break;
      }

      this.currentObj += ch;
      if (this.inString) {
        if (this.escaped) {
          this.escaped = false;
        } else if (ch === '\\') {
          this.escaped = true;
        } else if (ch === '"') {
          this.inString = false;
        }
        continue;
      }

      if (ch === '"') {
        this.inString = true;
      } else if (ch === '{') {
        this.depth++;
      } else if (ch === '}') {
        this.depth--;
        if (this.depth === 0) {
          try {
            const parsed: unknown = JSON.parse(this.currentObj);
            if (isPlainObject(parsed)) {
              items.push({ line: this.objStartLine, record: parsed });
            } else {
              errors.push({
                line: this.objStartLine,
                message: 'Array element is not a JSON object',
              });
            }
          } catch (err) {
            errors.push({
              line: this.objStartLine,
              message:
                err instanceof Error
                  ? err.message
                  : 'Invalid JSON object in array',
              raw: this.currentObj.slice(0, 512),
            });
          }
          this.currentObj = '';
        }
      }
    }

    return { items, errors };
  }

  finish(): { items: ParsedRecordItem[]; errors: UploadRowError[] } {
    const errors: UploadRowError[] = [];
    if (this.depth > 0) {
      errors.push({
        line: this.objStartLine,
        message: 'Unterminated JSON object at end of array',
        raw: this.currentObj.slice(0, 512),
      });
      this.depth = 0;
      this.currentObj = '';
    }
    return { items: [], errors };
  }
}

export function inferValueTypeFromSamples(
  values: readonly unknown[],
): FieldValueType {
  const present = values.filter(v => v !== null && v !== undefined && v !== '');
  if (present.length === 0) return 'string';

  let allNumbers = true;
  let allBooleans = true;
  let anyJson = false;

  for (const val of present) {
    if (typeof val === 'object') {
      anyJson = true;
      allNumbers = false;
      allBooleans = false;
      continue;
    }
    if (typeof val === 'boolean') {
      allNumbers = false;
      continue;
    }
    if (typeof val === 'number') {
      allBooleans = false;
      continue;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      const lower = trimmed.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        allBooleans = false;
      }
      if (!isPlainDecimalString(trimmed)) {
        allNumbers = false;
      } else if (
        trimmed.length > 1 &&
        trimmed.startsWith('0') &&
        !trimmed.startsWith('0.')
      ) {
        allNumbers = false;
      }
      continue;
    }
    allNumbers = false;
    allBooleans = false;
  }

  if (anyJson) return 'json';
  if (allBooleans) return 'boolean';
  if (allNumbers) return 'number';
  return 'string';
}
