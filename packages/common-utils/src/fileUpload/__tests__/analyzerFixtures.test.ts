import {
  analyzeTextSample,
  SpoofedOrBinaryFileError,
  transformParsedRecord,
} from '@/fileUpload';

function toBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('fileUpload analyzer golden fixtures', () => {
  it('parses messy CSV with UTF-8 BOM, embedded quotes, newlines in fields, and mixed line endings', () => {
    const csv =
      '\uFEFFtimestamp,service,latency_ms,ok,notes\r\n' +
      '2026-04-18T12:00:00Z,checkout,42.5,true,"Paid ""VIP"" order,\r\nline two"\n' +
      '2026-04-18T12:00:01Z,inventory,,false,"simple note"\r' +
      '2026-04-18T12:00:02Z,shipping,18,true,\r\n';

    const res = analyzeTextSample(toBytes(csv), {
      fileName: 'orders.csv',
    });

    expect(res.format).toBe('csv');
    expect(res.detectedEncoding).toBe('utf-8-bom');
    expect(res.suggestedMapping.delimiter).toBe(',');
    expect(res.suggestedMapping.hasHeader).toBe(true);
    expect(res.suggestedMapping.timestampField).toBe('timestamp');
    expect(res.suggestedMapping.timestampFormat).toBe('iso8601');
    expect(res.lineCountSampled).toBe(3);

    const fieldMap = Object.fromEntries(
      res.fields.map(f => [f.name, f.inferredType]),
    );
    expect(fieldMap).toEqual({
      timestamp: 'string',
      service: 'string',
      latency_ms: 'number',
      ok: 'boolean',
      notes: 'string',
    });

    expect(res.previewRows[0]).toEqual({
      timestamp: '2026-04-18T12:00:00.000Z',
      service: 'checkout',
      latency_ms: 42.5,
      ok: true,
      notes: 'Paid "VIP" order,\nline two',
    });
    expect(res.previewRows[1]?.latency_ms).toBeNull();
    expect(res.previewRows[2]?.notes).toBeNull();
  });

  it('detects TSV without headers and synthesizes column names', () => {
    const tsv =
      '2026-04-18T10:00:00Z\tcheckout\t200\n' +
      '2026-04-18T10:00:01Z\tbilling\t503\n';

    const res = analyzeTextSample(toBytes(tsv), { fileName: 'events.tsv' });
    expect(res.format).toBe('csv');
    expect(res.suggestedMapping.delimiter).toBe('\t');
    expect(res.suggestedMapping.hasHeader).toBe(false);
    expect(res.fields.map(f => f.name)).toEqual([
      'column_1',
      'column_2',
      'column_3',
    ]);
    expect(res.previewRows).toHaveLength(2);
    expect(res.previewRows[0]?.column_3).toBe(200);
  });

  it('analyzes NDJSON and JSON arrays with nested objects and field overrides', () => {
    const ndjson = [
      JSON.stringify({
        '@timestamp': 1776513600000,
        service: 'api-gw',
        status: 200,
        http: { method: 'GET', path: '/health' },
        dropMe: 'secret',
      }),
      JSON.stringify({
        '@timestamp': 1776513601000,
        service: 'api-gw',
        status: 502,
        http: { method: 'POST', path: '/charge' },
        dropMe: 'secret2',
      }),
    ].join('\n');

    const res = analyzeTextSample(toBytes(ndjson), {
      fileName: 'gateway.ndjson',
      overrideMapping: {
        dropFields: ['dropMe'],
        fieldRenames: { service: 'ServiceName' },
        fieldTypes: { status: 'string' },
      },
    });

    expect(res.format).toBe('ndjson');
    expect(res.suggestedMapping.timestampField).toBe('@timestamp');
    expect(res.suggestedMapping.timestampFormat).toBe('epoch_ms');
    expect(res.previewRows[0]).toEqual({
      '@timestamp': '2026-04-18T12:00:00.000Z',
      ServiceName: 'api-gw',
      status: '200',
      http: { method: 'GET', path: '/health' },
    });

    const jsonArr = `[${ndjson.split('\n').join(',')}]`;
    const arrRes = analyzeTextSample(toBytes(jsonArr), {
      fileName: 'gateway.json',
    });
    expect(arrRes.format).toBe('json_array');
    expect(arrRes.previewRows).toHaveLength(2);
  });

  it('coalesces multiline Java stack traces into single log events with severity & timestamp', () => {
    const javaLog = [
      '2026-04-18 14:22:10,125 INFO [http-nio-8080-exec-1] com.acme.AuthFilter - Authenticated user=42',
      '2026-04-18 14:22:11,908 ERROR [http-nio-8080-exec-2] com.acme.OrderService - Failed to settle payment',
      'java.lang.IllegalStateException: Gateway timeout',
      '\tat com.acme.OrderService.charge(OrderService.java:142)',
      '\tat com.acme.OrderController.post(OrderController.java:58)',
      'Caused by: java.net.SocketTimeoutException: Read timed out',
      '\tat java.base/sun.nio.ch.NioSocketImpl.timedRead(NioSocketImpl.java:283)',
      '2026-04-18 14:22:12,004 WARN [http-nio-8080-exec-3] com.acme.RetryQueue - Queued retry attempt=1',
    ].join('\n');

    const res = analyzeTextSample(toBytes(javaLog), {
      fileName: 'application.log',
      overrideMapping: { timezone: 'UTC' },
    });

    expect(res.format).toBe('log');
    expect(res.suggestedMapping.logPatternId).toBe('iso_level_log');
    expect(res.suggestedMapping.multilineStartPattern).toBeTruthy();
    expect(res.previewRows).toHaveLength(3);
    expect(res.previewRows[1]).toMatchObject({
      timestamp: '2026-04-18T14:22:11.908Z',
      severity: 'ERROR',
      thread: 'http-nio-8080-exec-2',
      logger: 'com.acme.OrderService',
    });
    expect(String(res.previewRows[1]?.message)).toContain(
      'Caused by: java.net.SocketTimeoutException',
    );
  });

  it('parses RFC 3164 BSD syslog with and without year and respects timezone overrides', () => {
    const syslogNoYear = [
      '<34>Oct 11 22:14:15 mymachine su[123]: auth failure for root',
      '<38>Oct 11 22:14:16 mymachine sshd[456]: Accepted publickey for ops',
    ].join('\n');

    const resNoYear = analyzeTextSample(toBytes(syslogNoYear), {
      fileName: 'auth.log',
      referenceYear: 2026,
      overrideMapping: { timezone: '-04:00' },
    });
    expect(resNoYear.suggestedMapping.logPatternId).toBe('rfc3164_syslog');
    expect(resNoYear.previewRows[0]?.timestamp).toBe(
      '2026-01-01' === resNoYear.previewRows[0]?.timestamp
        ? ''
        : '2026-10-12T02:14:15.000Z',
    );
    expect(resNoYear.previewRows[0]?.host).toBe('mymachine');
    expect(resNoYear.previewRows[0]?.app).toBe('su');

    const syslogWithYear =
      'Oct 11 22:14:15 2025 edge01 nginx[99]: worker started\n' +
      'Oct 11 22:14:16 2025 edge01 nginx[99]: ready\n';
    const resWithYear = analyzeTextSample(toBytes(syslogWithYear), {
      fileName: 'daemon.log',
      overrideMapping: { timezone: 'UTC' },
    });
    expect(resWithYear.previewRows[0]?.timestamp).toBe(
      '2025-10-11T22:14:15.000Z',
    );
  });

  it('parses combined web access logs, RFC 5424 syslog, and custom named-capture patterns', () => {
    const clf = [
      '198.51.100.7 - frank [10/Oct/2026:13:55:36 -0700] "GET /api/orders HTTP/1.1" 200 2326 "https://shop.example" "Mozilla/5.0"',
      '198.51.100.8 - - [10/Oct/2026:13:55:37 +0200] "POST /api/checkout HTTP/2.0" 500 128 "-" "curl/8.4.0"',
    ].join('\n');
    const clfRes = analyzeTextSample(toBytes(clf), { fileName: 'access.log' });
    expect(clfRes.suggestedMapping.logPatternId).toBe('clf_combined');
    expect(clfRes.previewRows[0]?.timestamp).toBe('2026-10-10T20:55:36.000Z');
    expect(clfRes.previewRows[1]?.timestamp).toBe('2026-10-10T11:55:37.000Z');
    expect(clfRes.previewRows[0]?.status).toBe(200);

    const rfc5424 = [
      '<165>1 2026-04-18T12:00:00.250Z host01 billing 4412 ID47 [meta env="prod"] Charge succeeded',
      '<165>1 2026-04-18T12:00:01.000+02:00 host01 billing 4412 ID48 - Refund issued',
    ].join('\n');
    const s5424Res = analyzeTextSample(toBytes(rfc5424), {
      fileName: 'syslog5424.log',
    });
    expect(s5424Res.suggestedMapping.logPatternId).toBe('rfc5424_syslog');
    expect(s5424Res.previewRows[0]?.timestamp).toBe('2026-04-18T12:00:00.250Z');
    expect(s5424Res.previewRows[1]?.timestamp).toBe('2026-04-18T10:00:01.000Z');

    const customLog =
      'TS=2026-04-18T08:00:00 lvl=WARN comp=scheduler msg=Queue lagging\n';
    const customRes = analyzeTextSample(toBytes(customLog), {
      fileName: 'custom.log',
      overrideMapping: {
        logPatternId: 'custom',
        customPattern:
          '^TS=(?<timestamp>\\S+)\\s+lvl=(?<severity>\\w+)\\s+comp=(?<component>\\w+)\\s+msg=(?<message>.*)$',
        timezone: 'America/New_York',
      },
    });
    expect(customRes.previewRows[0]).toMatchObject({
      timestamp: '2026-04-18T12:00:00.000Z',
      severity: 'WARN',
      component: 'scheduler',
      message: 'Queue lagging',
    });

    expect(() =>
      analyzeTextSample(toBytes(customLog), {
        fileName: 'custom.log',
        overrideMapping: {
          logPatternId: 'custom',
          customPattern: '(a+)+$',
        },
      }),
    ).toThrow(/catastrophic backtracking/);
  });

  it('maps uploaded records into OpenTelemetry log shape when mapToOtelLogs is enabled', () => {
    const res = transformParsedRecord(
      {
        ts: '2026-04-18T12:00:00Z',
        level: 'warning',
        service: 'checkout',
        msg: 'Slow query detected',
        duration_ms: '184.2',
      },
      1,
      {
        format: 'csv',
        delimiter: ',',
        quoteChar: '"',
        hasHeader: true,
        emptyAsNull: true,
        timestampField: 'ts',
        timestampFormat: 'iso8601',
        timezone: 'UTC',
        dropFields: [],
        fieldRenames: {},
        fieldTypes: { duration_ms: 'number' },
        mapToOtelLogs: true,
        staticAttributes: { env: 'staging' },
      },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.doc).toEqual({
        Timestamp: '2026-04-18T12:00:00.000Z',
        ObservedTimestamp: '2026-04-18T12:00:00.000Z',
        Body: 'Slow query detected',
        SeverityText: 'WARN',
        SeverityNumber: 13,
        ServiceName: 'checkout',
        TraceId: '',
        SpanId: '',
        ResourceAttributes: { 'service.name': 'checkout' },
        LogAttributes: {
          duration_ms: 184.2,
          env: 'staging',
        },
      });
    }
  });

  it('rejects spoofed binary files masquerading as .csv or .log', () => {
    const spoofedPdf = new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e,
    ]);
    expect(() =>
      analyzeTextSample(spoofedPdf, { fileName: 'spoofed.csv' }),
    ).toThrow(SpoofedOrBinaryFileError);

    const spoofedPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    expect(() =>
      analyzeTextSample(spoofedPng, { fileName: 'spoofed.log' }),
    ).toThrow(/PNG image/);

    const utf16 = new Uint8Array([0xff, 0xfe, 0x41, 0x00]);
    expect(() => analyzeTextSample(utf16, { fileName: 'utf16.csv' })).toThrow(
      /UTF-16/,
    );

    expect(() =>
      analyzeTextSample(new Uint8Array(0), { fileName: 'empty.csv' }),
    ).toThrow(/empty/);

    const nulBytes = new Uint8Array([0x61, 0x2c, 0x62, 0x00, 0x63]);
    expect(() => analyzeTextSample(nulBytes, { fileName: 'nul.csv' })).toThrow(
      /NUL bytes/,
    );
  });

  it('handles JSON-per-line .log files, delimited .txt files, raw logs, epoch units, RFC 2822, and malformed rows', () => {
    const jsonLog =
      '{"timestamp":1776513600,"level":"ERROR","message":"boom"}\n' +
      '{"timestamp":1776513601,"level":"INFO","message":"ok1"}\n' +
      '{"timestamp":1776513602,"level":"INFO","message":"ok2"}\n' +
      'not-json-line\n';
    const jsonLogRes = analyzeTextSample(toBytes(jsonLog), {
      fileName: 'service.log',
    });
    expect(jsonLogRes.format).toBe('log');
    expect(jsonLogRes.suggestedMapping.logPatternId).toBe('json_line');
    expect(jsonLogRes.rowErrors.length).toBeGreaterThanOrEqual(1);

    const delimitedTxt =
      'ts|host|ok\n2026-04-18T12:00:00Z|web-1|true\n2026-04-18T12:00:01Z|web-2|false\n';
    const txtRes = analyzeTextSample(toBytes(delimitedTxt), {
      fileName: 'export.txt',
    });
    expect(txtRes.format).toBe('csv');
    expect(txtRes.suggestedMapping.delimiter).toBe('|');

    const rawLines = 'just a plain message with ERROR token\nanother line\n';
    const rawRes = analyzeTextSample(toBytes(rawLines), {
      fileName: 'plain.log',
    });
    expect(rawRes.suggestedMapping.logPatternId).toBe('raw_line');
    expect(rawRes.warnings.length).toBeGreaterThan(0);

    const badCsv = 'a,b\n1,"unterminated';
    const badCsvRes = analyzeTextSample(toBytes(badCsv), {
      fileName: 'broken.csv',
    });
    expect(badCsvRes.rowErrors[0]?.message).toMatch(/Unterminated quoted/);

    const badNdjson =
      '{"ts":"Sat, 18 Apr 2026 12:00:00 +0000","n":1}\n[1,2,3]\n{broken\n';
    const badNdRes = analyzeTextSample(toBytes(badNdjson), {
      fileName: 'mixed.jsonl',
      overrideMapping: { timestampField: 'ts', timestampFormat: 'rfc2822' },
    });
    expect(badNdRes.previewRows[0]?.ts).toBe('2026-04-18T12:00:00.000Z');
    expect(badNdRes.rowErrors.length).toBe(2);

    const badCoerce = transformParsedRecord(
      { ts: 'not-a-date', count: 'abc' },
      5,
      {
        format: 'csv',
        delimiter: ',',
        quoteChar: '"',
        hasHeader: true,
        emptyAsNull: true,
        timestampField: 'ts',
        timestampFormat: 'iso8601',
        timezone: 'UTC',
        dropFields: [],
        fieldRenames: {},
        fieldTypes: { count: 'number' },
        mapToOtelLogs: false,
        staticAttributes: {},
      },
    );
    expect(badCoerce.ok).toBe(false);
  });
});
