import {
  detectCsvDialect,
  sanitizeHeaderNames,
  StreamingCsvParser,
} from './csvParser';
import { detectLogPattern, StreamingLogParser } from './logPatterns';
import {
  inferValueTypeFromSamples,
  type ParsedRecordItem,
  StreamingJsonArrayParser,
  StreamingNdjsonParser,
} from './ndjsonParser';
import { assertNotBinaryContent, detectUploadFormat } from './sniff';
import { detectTimestampFieldAndFormat } from './timestamps';
import { transformParsedRecord } from './transformRow';
import {
  type AnalysisResult,
  type DetectedField,
  type FieldValueType,
  type UploadMapping,
  UploadMappingSchema,
  type UploadRowError,
} from './types';

export const MAX_SAMPLE_LINES = 1000;
export const MAX_SAMPLE_BYTES = 1024 * 1024;
export const MAX_PREVIEW_ROWS = 100;

export type AnalyzeSampleOptions = {
  fileName: string;
  gzipped?: boolean;
  overrideMapping?: Partial<UploadMapping>;
  nowMs?: number;
  referenceYear?: number;
};

export function analyzeTextSample(
  rawSampleBytes: Uint8Array,
  opts: AnalyzeSampleOptions,
): AnalysisResult {
  const capped =
    rawSampleBytes.length > MAX_SAMPLE_BYTES
      ? rawSampleBytes.subarray(0, MAX_SAMPLE_BYTES)
      : rawSampleBytes;
  const { hasUtf8Bom } = assertNotBinaryContent(capped);

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const sampleText = decoder.decode(capped);
  const warnings: string[] = [];

  const detectedFormat =
    opts.overrideMapping?.format ??
    detectUploadFormat(sampleText, opts.fileName);

  let baseMapping: UploadMapping;
  let parsedItems: ParsedRecordItem[] = [];
  let parseErrors: UploadRowError[] = [];
  let detectedPatternLabel: string | undefined;

  if (detectedFormat === 'csv') {
    const dialect = detectCsvDialect(sampleText, opts.fileName);
    const delimiter = opts.overrideMapping?.delimiter ?? dialect.delimiter;
    const quoteChar = opts.overrideMapping?.quoteChar ?? dialect.quoteChar;
    const hasHeader = opts.overrideMapping?.hasHeader ?? dialect.hasHeader;

    const csv = new StreamingCsvParser({ delimiter, quoteChar });
    const pushed = csv.push(sampleText);
    const finished =
      capped.length < rawSampleBytes.length
        ? { rows: [], errors: [] }
        : csv.finish();
    const allRows = [...pushed.rows, ...finished.rows].slice(
      0,
      MAX_SAMPLE_LINES + 1,
    );
    parseErrors = [...pushed.errors, ...finished.errors];

    const firstRowValues = allRows.at(0)?.values ?? [];
    const headers =
      hasHeader && allRows.length > 0
        ? sanitizeHeaderNames(firstRowValues)
        : sanitizeHeaderNames(
            Array.from(
              { length: firstRowValues.length },
              (_, idx) => `column_${idx + 1}`,
            ),
          );
    const dataRows = hasHeader ? allRows.slice(1) : allRows;

    parsedItems = dataRows.slice(0, MAX_SAMPLE_LINES).map(r => {
      const entries = headers.map((h, i) => [h, r.values.at(i) ?? ''] as const);
      return { line: r.line, record: Object.fromEntries(entries) };
    });

    baseMapping = UploadMappingSchema.parse({
      format: 'csv',
      delimiter,
      quoteChar,
      hasHeader,
      emptyAsNull: opts.overrideMapping?.emptyAsNull ?? true,
    });
  } else if (detectedFormat === 'ndjson' || detectedFormat === 'json_array') {
    const parser =
      detectedFormat === 'ndjson'
        ? new StreamingNdjsonParser()
        : new StreamingJsonArrayParser();
    const pushed = parser.push(sampleText);
    const finished =
      capped.length < rawSampleBytes.length
        ? { items: [], errors: [] }
        : parser.finish();
    parsedItems = [...pushed.items, ...finished.items].slice(
      0,
      MAX_SAMPLE_LINES,
    );
    parseErrors = [...pushed.errors, ...finished.errors];
    baseMapping = UploadMappingSchema.parse({ format: detectedFormat });
  } else {
    const lines = sampleText.split(/\r\n|\n|\r/).slice(0, MAX_SAMPLE_LINES);
    const detected = detectLogPattern(lines);
    const patternId = opts.overrideMapping?.logPatternId ?? detected.patternId;
    detectedPatternLabel = detected.label;

    const parser = new StreamingLogParser({
      patternId,
      customPattern: opts.overrideMapping?.customPattern,
      multilineStartPattern:
        opts.overrideMapping?.multilineStartPattern ??
        detected.multilineStartPattern,
    });
    const pushed = parser.push(sampleText);
    const finished = parser.finish();
    parsedItems = [...pushed.items, ...finished.items].slice(
      0,
      MAX_SAMPLE_LINES,
    );
    parseErrors = [...pushed.errors, ...finished.errors];
    baseMapping = UploadMappingSchema.parse({
      format: 'log',
      logPatternId: patternId,
      customPattern: opts.overrideMapping?.customPattern,
      multilineStartPattern:
        opts.overrideMapping?.multilineStartPattern ??
        detected.multilineStartPattern,
      bodyField: 'message',
      severityField: 'severity',
    });
  }

  const recordMaps = parsedItems.map(it => new Map(Object.entries(it.record)));
  const orderedFieldNames: string[] = [];
  const seenFieldSet = new Set<string>();
  for (const rMap of recordMaps) {
    for (const key of rMap.keys()) {
      if (!seenFieldSet.has(key)) {
        seenFieldSet.add(key);
        orderedFieldNames.push(key);
      }
    }
  }

  const inferredTypeMap = new Map<string, FieldValueType>();
  for (const fieldName of orderedFieldNames) {
    const samples = recordMaps.map(m => m.get(fieldName));
    inferredTypeMap.set(fieldName, inferValueTypeFromSamples(samples));
  }

  const tsDetected = detectTimestampFieldAndFormat(
    parsedItems.map(p => p.record),
    orderedFieldNames,
  );

  const mergedFieldTypes: Record<string, FieldValueType> = {
    ...Object.fromEntries(inferredTypeMap),
    ...(opts.overrideMapping?.fieldTypes ?? {}),
  };

  const finalMapping = UploadMappingSchema.parse({
    ...baseMapping,
    ...opts.overrideMapping,
    format: detectedFormat,
    timestampField:
      opts.overrideMapping?.timestampField !== undefined
        ? opts.overrideMapping.timestampField || undefined
        : tsDetected.field,
    timestampFormat: opts.overrideMapping?.timestampFormat ?? tsDetected.format,
    fieldTypes: mergedFieldTypes,
  });

  if (!finalMapping.timestampField) {
    warnings.push(
      'No timestamp field was detected; import time will be used unless you choose a timestamp field.',
    );
  }

  const dropSet = new Set(finalMapping.dropFields);
  const renameMap = new Map(Object.entries(finalMapping.fieldRenames));
  const selectedTypeMap = new Map(Object.entries(finalMapping.fieldTypes));

  const fields: DetectedField[] = orderedFieldNames.map(name => {
    const vals = recordMaps.map(m => m.get(name));
    const nullable = vals.some(v => v === null || v === undefined || v === '');
    const nonEmptySamples = vals
      .filter(v => v !== null && v !== undefined && v !== '')
      .slice(0, 5)
      .map(v => (typeof v === 'object' ? JSON.stringify(v) : String(v)));
    return {
      name,
      targetName: renameMap.get(name) || name,
      inferredType: inferredTypeMap.get(name) ?? 'string',
      selectedType: selectedTypeMap.get(name) ?? 'string',
      nullable,
      dropped: dropSet.has(name),
      sampleValues: nonEmptySamples,
    };
  });

  const previewRows: Record<string, unknown>[] = [];
  const rowErrors: UploadRowError[] = [...parseErrors.slice(0, 50)];

  for (const item of parsedItems) {
    if (previewRows.length >= MAX_PREVIEW_ROWS) break;
    const res = transformParsedRecord(item.record, item.line, finalMapping, {
      nowMs: opts.nowMs,
      referenceYear: opts.referenceYear,
    });
    if (res.ok) {
      previewRows.push(res.doc);
    } else if (rowErrors.length < 50) {
      rowErrors.push(res.error);
    }
  }

  return {
    format: detectedFormat,
    gzipped: Boolean(opts.gzipped),
    detectedEncoding: hasUtf8Bom ? 'utf-8-bom' : 'utf-8',
    lineCountSampled: parsedItems.length,
    bytesSampled: capped.length,
    fields,
    previewRows,
    rowErrors,
    suggestedMapping: finalMapping,
    detectedLogPatternLabel: detectedPatternLabel,
    warnings,
  };
}
