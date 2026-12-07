import { parseJsonPreservingLargeIntegers } from './largeIntegers';
import {
  isPlainObject,
  type ParsedRecordItem,
  stripLeadingBomOnce,
} from './parserShared';
import type { UploadRowError } from './types';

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
            const parsed = parseJsonPreservingLargeIntegers(this.currentObj);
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
