/**
 * Streaming NDJSON writer: emits one JSON object per line (`\n`), preserving
 * original nested object/array structure.
 */
export class StreamingNdjsonWriter {
  private rowsWritten: number;

  constructor() {
    this.rowsWritten = 0;
  }

  getRowsWritten(): number {
    return this.rowsWritten;
  }

  writeRow(row: Record<string, unknown>): string {
    this.rowsWritten += 1;
    return `${JSON.stringify(row)}\n`;
  }

  writeBatch(rows: readonly Record<string, unknown>[]): string {
    if (rows.length === 0) return '';
    let out = '';
    for (const row of rows) {
      out += this.writeRow(row);
    }
    return out;
  }
}
