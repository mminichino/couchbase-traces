import type { UploadRowError } from './types';

export type CsvRow = {
  line: number;
  values: string[];
};

export type CsvReaderOptions = {
  delimiter: string;
  quoteChar: string;
};

export function isPlainDecimalString(raw: string): boolean {
  if (!raw) return false;
  const s = raw.startsWith('-') ? raw.slice(1) : raw;
  if (!s) return false;
  let sawDot = false;
  let digits = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 46) {
      if (sawDot || i === 0 || i === s.length - 1) return false;
      sawDot = true;
    } else if (code >= 48 && code <= 57) {
      digits++;
    } else {
      return false;
    }
  }
  return digits > 0;
}

export class StreamingCsvParser {
  private readonly delim: string;
  private readonly quote: string;
  private inQuotes: boolean;
  private fieldStart: boolean;
  private currentField: string;
  private currentRow: string[];
  private currentRowStartLine: number;
  private currentLine: number;
  private pendingCr: boolean;
  /** A quote ended the last chunk while inside quotes; `""` vs close is unknown. */
  private pendingQuote: boolean;
  private sawFirstChunk: boolean;

  constructor(opts: CsvReaderOptions) {
    this.delim = opts.delimiter || ',';
    this.quote = opts.quoteChar ?? '"';
    this.inQuotes = false;
    this.fieldStart = true;
    this.currentField = '';
    this.currentRow = [];
    this.currentRowStartLine = 1;
    this.currentLine = 1;
    this.pendingCr = false;
    this.pendingQuote = false;
    this.sawFirstChunk = false;
  }

  push(chunk: string): { rows: CsvRow[]; errors: UploadRowError[] } {
    let input = chunk;
    if (!this.sawFirstChunk && input.length > 0) {
      this.sawFirstChunk = true;
      if (input.startsWith('\uFEFF')) {
        input = input.slice(1);
      }
    }

    const rows: CsvRow[] = [];
    const errors: UploadRowError[] = [];

    for (let i = 0; i < input.length; i++) {
      const ch = input.charAt(i);

      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (ch === this.quote) {
          this.currentField += this.quote;
          continue;
        }
        this.inQuotes = false;
      }

      if (this.pendingCr) {
        this.pendingCr = false;
        if (ch === '\n') {
          continue;
        }
      }

      if (this.inQuotes) {
        if (this.quote && ch === this.quote) {
          if (i + 1 === input.length) {
            this.pendingQuote = true;
          } else if (input.charAt(i + 1) === this.quote) {
            this.currentField += this.quote;
            i++;
          } else {
            this.inQuotes = false;
          }
        } else {
          if (ch === '\r') {
            this.pendingCr = true;
            this.currentField += '\n';
            this.currentLine++;
          } else if (ch === '\n') {
            this.currentField += '\n';
            this.currentLine++;
          } else {
            this.currentField += ch;
          }
        }
        continue;
      }

      if (this.fieldStart && this.quote && ch === this.quote) {
        this.inQuotes = true;
        this.fieldStart = false;
        continue;
      }

      if (this.matchDelimiterAt(input, i)) {
        this.currentRow.push(this.currentField);
        this.currentField = '';
        this.fieldStart = true;
        i += this.delim.length - 1;
        continue;
      }

      if (ch === '\r' || ch === '\n') {
        if (ch === '\r') this.pendingCr = true;
        const isBlank =
          this.currentRow.length === 0 && this.currentField === '';
        if (!isBlank) {
          this.currentRow.push(this.currentField);
          rows.push({
            line: this.currentRowStartLine,
            values: this.currentRow,
          });
        }
        this.currentField = '';
        this.currentRow = [];
        this.fieldStart = true;
        this.currentLine++;
        this.currentRowStartLine = this.currentLine;
        continue;
      }

      this.currentField += ch;
      this.fieldStart = false;
    }

    return { rows, errors };
  }

  finish(): { rows: CsvRow[]; errors: UploadRowError[] } {
    const rows: CsvRow[] = [];
    const errors: UploadRowError[] = [];

    if (this.pendingQuote) {
      this.pendingQuote = false;
      this.inQuotes = false;
    }

    if (this.inQuotes) {
      errors.push({
        line: this.currentRowStartLine,
        message: 'Unterminated quoted CSV field at end of file',
      });
      this.inQuotes = false;
    }

    if (this.currentRow.length > 0 || this.currentField !== '') {
      this.currentRow.push(this.currentField);
      rows.push({
        line: this.currentRowStartLine,
        values: this.currentRow,
      });
      this.currentField = '';
      this.currentRow = [];
    }

    return { rows, errors };
  }

  private matchDelimiterAt(input: string, idx: number): boolean {
    if (this.delim.length === 1) return input.charAt(idx) === this.delim;
    return input.startsWith(this.delim, idx);
  }
}

const CANDIDATE_DELIMITERS = [',', '\t', ';', '|'] as const;

export function detectCsvDialect(
  sampleText: string,
  fileName: string,
): { delimiter: string; quoteChar: string; hasHeader: boolean } {
  const lower = fileName.toLowerCase();
  const preferredDelim =
    lower.endsWith('.tsv') || lower.endsWith('.tsv.gz') ? '\t' : undefined;

  let bestDelim = preferredDelim ?? ',';
  let bestScore = -1;

  for (const delim of CANDIDATE_DELIMITERS) {
    const parser = new StreamingCsvParser({ delimiter: delim, quoteChar: '"' });
    const { rows } = parser.push(sampleText);
    const sample = rows.slice(0, 25);
    if (sample.length === 0) continue;

    const counts = sample.map(r => r.values.length);
    const modeCount = counts.at(0) ?? 1;
    if (modeCount < 2 && delim !== preferredDelim) continue;

    const consistent = counts.filter(c => c === modeCount).length;
    const consistencyRatio = consistent / sample.length;
    const bonus = delim === preferredDelim ? 5 : 0;
    const score = consistencyRatio * 100 + Math.min(modeCount, 20) + bonus;

    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  const probe = new StreamingCsvParser({
    delimiter: bestDelim,
    quoteChar: '"',
  });
  const { rows } = probe.push(sampleText);
  const hasHeader = inferHasHeader(rows);

  return {
    delimiter: bestDelim,
    quoteChar: '"',
    hasHeader,
  };
}

function isNumericOrBool(v: string): boolean {
  const t = v.trim();
  if (!t) return false;
  const lower = t.toLowerCase();
  if (lower === 'true' || lower === 'false') return true;
  return isPlainDecimalString(t);
}

function inferHasHeader(rows: readonly CsvRow[]): boolean {
  if (rows.length === 0) return true;
  const first = rows.at(0)!.values;
  if (first.some(v => v.trim() === '')) return false;
  if (first.some(v => isNumericOrBool(v))) return false;
  const unique = new Set(first.map(v => v.trim().toLowerCase()));
  if (unique.size !== first.length) return false;
  if (rows.length >= 2) {
    const second = rows.at(1)!.values;
    if (second.some(v => isNumericOrBool(v))) return true;
  }
  return first.every(v => /^[a-zA-Z_@#][a-zA-Z0-9_.\- /]*$/.test(v.trim()));
}

export function sanitizeHeaderNames(rawHeaders: readonly string[]): string[] {
  const used = new Set<string>();
  return rawHeaders.map((raw, idx) => {
    const base = raw.trim() || `column_${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix++}`;
    }
    used.add(candidate);
    return candidate;
  });
}
