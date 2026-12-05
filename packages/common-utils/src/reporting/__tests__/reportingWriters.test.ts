import { StreamingCsvParser } from '@/fileUpload/csvParser';
import {
  buildDashboardExportManifest,
  buildTileArchiveFileName,
  collectFlattenedColumns,
  DashboardExportManifestSchema,
  sanitizeExportFileStem,
  StreamingCsvWriter,
  StreamingNdjsonWriter,
} from '@/reporting';
import { buildZipArchive, readZipArchive } from '@/reporting/zipArchive';

function parseCsvToRecords(csv: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const parser = new StreamingCsvParser({ delimiter: ',', quoteChar: '"' });
  const pushRes = parser.push(csv);
  const finRes = parser.finish();
  const all = [...pushRes.rows, ...finRes.rows];
  const headers = all[0]?.values ?? [];
  const rows = all
    .slice(1)
    .map(row =>
      Object.fromEntries(headers.map((h, i) => [h, row.values.at(i) ?? ''])),
    );
  return { headers, rows };
}

describe('Phase A7: streaming CSV, NDJSON, manifest, and ZIP writers', () => {
  it('writes RFC 4180 CSV with quoting, embedded newlines, Unicode, and optional BOM', () => {
    const writer = new StreamingCsvWriter({
      columns: ['id', 'message', 'unicode'],
      includeBom: true,
    });
    expect(writer.getColumns()).toEqual(['id', 'message', 'unicode']);
    expect(writer.writeBatch([])).toBe('');

    const chunk = writer.writeBatch([
      {
        id: 1,
        message: 'hello, "world"\nnext line',
        unicode: '日本語 🚀 café',
      },
      {
        id: -42,
        message: 'plain',
        unicode: null,
      },
    ]);

    expect(writer.finish()).toBe('');
    expect(chunk.startsWith('\uFEFF')).toBe(true);
    expect(chunk).toContain('id,message,unicode\r\n');
    expect(chunk).toContain(
      '1,"hello, ""world""\nnext line",日本語 🚀 café\r\n',
    );
    // Negative numbers remain numeric literals (not formula-escaped)
    expect(chunk).toContain('-42,plain,\r\n');

    const parsed = parseCsvToRecords(chunk);
    expect(parsed.headers).toEqual(['id', 'message', 'unicode']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.message).toBe('hello, "world"\nnext line');
    expect(parsed.rows[0]?.unicode).toBe('日本語 🚀 café');
  });

  it('handles empty datasets, Dates, booleans, bigints, NaN, and empty nested objects', () => {
    const emptyWithCols = new StreamingCsvWriter({
      columns: ['a', 'b'],
      includeBom: true,
    });
    expect(emptyWithCols.finish()).toBe('\uFEFFa,b\r\n');

    const emptyNoCols = new StreamingCsvWriter();
    expect(emptyNoCols.getColumns()).toEqual([]);
    expect(emptyNoCols.finish()).toBe('');

    const cols = collectFlattenedColumns(
      [{ b: 1, a: 2 }],
      ['a', 'a', 'preferred'],
    );
    expect(cols).toEqual(['a', 'preferred', 'b']);

    const writer = new StreamingCsvWriter();
    const out = writer.writeRow({
      when: new Date('2026-12-05T00:00:00.000Z'),
      ok: true,
      no: false,
      big: BigInt('9007199254740993'),
      badNum: Number.NaN,
      emptyObj: {},
    });
    expect(out).toContain(
      '2026-12-05T00:00:00.000Z,true,false,9007199254740993,,{}\r\n',
    );
  });

  it('flattens nested objects to dotted keys and serializes arrays as JSON', () => {
    const writer = new StreamingCsvWriter();
    const out = writer.writeBatch([
      {
        Timestamp: '2026-12-05T00:00:00.000Z',
        ResourceAttributes: {
          service: { name: 'checkout' },
          env: 'prod',
        },
        tags: ['urgent', 'p1'],
      },
    ]);

    const parsed = parseCsvToRecords(out);
    expect(parsed.headers).toEqual([
      'Timestamp',
      'ResourceAttributes.service.name',
      'ResourceAttributes.env',
      'tags',
    ]);
    expect(parsed.rows[0]).toEqual({
      Timestamp: '2026-12-05T00:00:00.000Z',
      'ResourceAttributes.service.name': 'checkout',
      'ResourceAttributes.env': 'prod',
      tags: '["urgent","p1"]',
    });
  });

  it('escapes spreadsheet formula injection by default and honors escapeFormulas=false', () => {
    const dangerousRow = {
      eq: "=CMD|' /C calc'!A0",
      plus: '+SUM(A1:A2)',
      minus: '-1+2',
      at: '@IMPORTXML("http://evil")',
      tab: '\tinjected',
      cr: '\rinjected',
    };

    const escaped = new StreamingCsvWriter({ escapeFormulas: true }).writeRow(
      dangerousRow,
    );
    expect(escaped).toContain(',"\'\rinjected"\r\n');

    const parsedEscaped = parseCsvToRecords(escaped);
    expect(parsedEscaped.rows[0]?.eq).toBe("'=CMD|' /C calc'!A0");
    expect(parsedEscaped.rows[0]?.plus).toBe("'+SUM(A1:A2)");
    expect(parsedEscaped.rows[0]?.minus).toBe("'-1+2");
    expect(parsedEscaped.rows[0]?.at).toBe('\'@IMPORTXML("http://evil")');
    expect(parsedEscaped.rows[0]?.tab).toBe("'\tinjected");

    const raw = new StreamingCsvWriter({ escapeFormulas: false }).writeRow(
      dangerousRow,
    );
    const parsedRaw = parseCsvToRecords(raw);
    expect(parsedRaw.rows[0]?.eq).toBe("=CMD|' /C calc'!A0");
    expect(parsedRaw.rows[0]?.plus).toBe('+SUM(A1:A2)');
  });

  it('streams NDJSON preserving original nested object and array shapes', () => {
    const writer = new StreamingNdjsonWriter();
    expect(writer.writeBatch([])).toBe('');
    const out = writer.writeBatch([
      { a: { nested: [1, 2, 3] }, msg: '=notEscapedInNdjson' },
      { a: { nested: [] }, msg: 'second' },
    ]);

    expect(writer.getRowsWritten()).toBe(2);
    const lines = out.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual({
      a: { nested: [1, 2, 3] },
      msg: '=notEscapedInNdjson',
    });
    expect(JSON.parse(lines[1]!)).toEqual({
      a: { nested: [] },
      msg: 'second',
    });
  });

  it('builds a valid dashboard ZIP archive with per-tile files and manifest.json', () => {
    expect(sanitizeExportFileStem('   !!!   ', 'fallback')).toBe('fallback');
    const fileName = buildTileArchiveFileName({
      index: 0,
      tileName: 'Error Rate / Service',
      tileId: 'tile_1234567890',
      extension: 'csv',
    });
    expect(fileName).toBe('01_Error_Rate_Service_tile_123.csv');

    const csvPayload =
      'timestamp,series,value\r\n2026-12-05T00:00:00Z,web,12\r\n';
    const manifest = buildDashboardExportManifest({
      dashboard: { id: 'dash_1', name: 'Production Overview' },
      dateRange: ['2026-12-05T00:00:00.000Z', '2026-12-05T01:00:00.000Z'],
      filters: [{ type: 'lucene', condition: 'service.name:web' }],
      format: 'csv',
      generatedAt: '2026-12-05T01:05:00.000Z',
      generatedBy: { id: 'u1', email: 'ops@example.com', name: 'Ops' },
      tiles: [
        {
          tileId: 'tile_1234567890',
          tileName: 'Error Rate / Service',
          displayType: 'line',
          exportable: true,
          fileName,
          rowCount: 1,
          byteLength: Buffer.byteLength(csvPayload, 'utf8'),
          truncated: true,
        },
        {
          tileId: 'tile_md',
          tileName: 'Runbook Notes',
          displayType: 'markdown',
          exportable: false,
          fileName: null,
          rowCount: 0,
          byteLength: 0,
          truncated: false,
          skippedReason: 'Markdown tiles do not contain tabular data.',
        },
      ],
    });
    expect(manifest.truncated).toBe(true);

    const zipBuf = buildZipArchive([
      { name: `/${fileName}`, data: Buffer.from(csvPayload, 'utf8') },
      { name: 'empty.txt', data: '' },
      { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
    ]);

    const extracted = readZipArchive(zipBuf);
    expect(extracted.map(e => e.name)).toEqual([
      fileName,
      'empty.txt',
      'manifest.json',
    ]);
    expect(extracted[0]?.data.toString('utf8')).toBe(csvPayload);
    expect(extracted[1]?.data.length).toBe(0);

    const parsedManifest = DashboardExportManifestSchema.parse(
      JSON.parse(extracted[2]!.data.toString('utf8')),
    );
    expect(parsedManifest.dashboard.name).toBe('Production Overview');
    expect(parsedManifest.totalRows).toBe(1);
    expect(parsedManifest.tiles).toHaveLength(2);

    expect(() => readZipArchive(Buffer.from('not-a-zip'))).toThrow(
      /missing End of Central Directory/,
    );
  });
});
