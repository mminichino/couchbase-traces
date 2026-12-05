export type CsvWriterOptions = {
  columns?: readonly string[];
  includeBom?: boolean;
  escapeFormulas?: boolean;
};

const FORMULA_PREFIX_CHARS = new Set(['=', '+', '-', '@', '\t', '\r']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value) || value instanceof Date) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Flattens nested plain objects to dotted keys (`{ a: { b: 1 } }` -> `{ 'a.b': 1 }`).
 * Arrays are serialized as JSON strings; Dates become ISO-8601 strings.
 */
export function flattenRecordForCsv(
  record: Record<string, unknown>,
  prefix = '',
  target: Map<string, unknown> = new Map(),
): Map<string, unknown> {
  for (const [key, value] of Object.entries(record)) {
    const dottedKey = prefix ? `${prefix}.${key}` : key;
    if (isPlainRecord(value)) {
      const entries = Object.entries(value);
      if (entries.length === 0) {
        target.set(dottedKey, '{}');
      } else {
        flattenRecordForCsv(value, dottedKey, target);
      }
    } else if (Array.isArray(value)) {
      target.set(dottedKey, JSON.stringify(value));
    } else if (value instanceof Date) {
      target.set(dottedKey, value.toISOString());
    } else {
      target.set(dottedKey, value);
    }
  }
  return target;
}

/**
 * Escapes spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) on string values
 * by prefixing with a single quote `'`. Finite numbers (including negative numbers) are
 * emitted as numeric literals without a quote prefix.
 */
export function serializeCsvCellValue(
  rawValue: unknown,
  escapeFormulas: boolean,
): string {
  if (rawValue === null || rawValue === undefined) {
    return '';
  }
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) ? String(rawValue) : '';
  }
  if (typeof rawValue === 'boolean') {
    return rawValue ? 'true' : 'false';
  }
  if (typeof rawValue === 'bigint') {
    return rawValue.toString();
  }
  const str =
    typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue);
  if (
    escapeFormulas &&
    str.length > 0 &&
    FORMULA_PREFIX_CHARS.has(str.charAt(0))
  ) {
    return `'${str}`;
  }
  return str;
}

/**
 * Formats a single cell according to RFC 4180 (quoting when containing `,`, `"`, `\r`, or `\n`).
 */
export function formatRfc4180Field(value: string): string {
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\r') ||
    value.includes('\n')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatRfc4180Line(fields: readonly string[]): string {
  return `${fields.map(formatRfc4180Field).join(',')}\r\n`;
}

/**
 * Collects the ordered union of flattened column names across a batch of rows.
 */
export function collectFlattenedColumns(
  rows: readonly Record<string, unknown>[],
  preferredColumns?: readonly string[],
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  if (preferredColumns) {
    for (const col of preferredColumns) {
      if (col && !seen.has(col)) {
        seen.add(col);
        ordered.push(col);
      }
    }
  }
  for (const row of rows) {
    const flat = flattenRecordForCsv(row);
    for (const key of flat.keys()) {
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(key);
      }
    }
  }
  return ordered;
}

/**
 * Streaming RFC 4180 CSV writer.
 */
export class StreamingCsvWriter {
  private columns: string[] | null;
  private readonly includeBom: boolean;
  private readonly escapeFormulas: boolean;
  private headerEmitted: boolean;

  constructor(opts: CsvWriterOptions = {}) {
    this.columns = opts.columns ? [...opts.columns] : null;
    this.includeBom = opts.includeBom ?? false;
    this.escapeFormulas = opts.escapeFormulas ?? true;
    this.headerEmitted = false;
  }

  getColumns(): readonly string[] {
    return this.columns ?? [];
  }

  writeBatch(rows: readonly Record<string, unknown>[]): string {
    if (rows.length === 0) {
      return '';
    }
    let out = '';
    if (!this.columns) {
      this.columns = collectFlattenedColumns(rows);
    }
    if (!this.headerEmitted) {
      this.headerEmitted = true;
      if (this.includeBom) {
        out += '\uFEFF';
      }
      if (this.columns.length > 0) {
        const headerCells = this.columns.map(col =>
          serializeCsvCellValue(col, this.escapeFormulas),
        );
        out += formatRfc4180Line(headerCells);
      }
    }
    const cols = this.columns;
    for (const row of rows) {
      const flat = flattenRecordForCsv(row);
      const cells = cols.map(col =>
        serializeCsvCellValue(flat.get(col), this.escapeFormulas),
      );
      out += formatRfc4180Line(cells);
    }
    return out;
  }

  writeRow(row: Record<string, unknown>): string {
    return this.writeBatch([row]);
  }

  finish(): string {
    if (this.headerEmitted) {
      return '';
    }
    this.headerEmitted = true;
    let out = this.includeBom ? '\uFEFF' : '';
    if (this.columns && this.columns.length > 0) {
      const headerCells = this.columns.map(col =>
        serializeCsvCellValue(col, this.escapeFormulas),
      );
      out += formatRfc4180Line(headerCells);
    }
    return out;
  }
}
