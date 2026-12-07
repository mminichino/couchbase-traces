import { analyzeTextSample } from '@/fileUpload/analyzer';
import {
  isUnsafeIntegerString,
  parseJsonPreservingLargeIntegers,
  quoteUnsafeIntegerLiterals,
} from '@/fileUpload/largeIntegers';
import {
  StreamingJsonArrayParser,
  StreamingNdjsonParser,
} from '@/fileUpload/ndjsonParser';
import { transformParsedRecord } from '@/fileUpload/transformRow';
import { inferValueTypeFromSamples } from '@/fileUpload/typeInference';
import { UploadMappingSchema } from '@/fileUpload/types';

const BIG = '9007199254740993';
const encode = (text: string) => new TextEncoder().encode(text);

describe('isUnsafeIntegerString', () => {
  it.each([
    ['9007199254740991', false],
    ['9007199254740992', true],
    [BIG, true],
    ['-9007199254740991', false],
    ['-9007199254740993', true],
    ['12345678901234567890', true],
    ['1234567890123456', false],
    ['42', false],
    ['9007199254740993.5', false],
    ['1e30', false],
    ['abc', false],
  ])('%s -> %s', (raw, expected) => {
    expect(isUnsafeIntegerString(raw)).toBe(expected);
  });
});

describe('parseJsonPreservingLargeIntegers', () => {
  it('keeps exact digits for unsafe integers outside strings only', () => {
    const parsed = parseJsonPreservingLargeIntegers(
      `{"id":${BIG},"neg":-12345678901234567890,"safe":9007199254740991,"f":1234567890123456789.5,"e":1e30,"s":"${BIG}","n":[${BIG},{"k":${BIG}}],"q":"a\\"${BIG}"}`,
    );
    expect(parsed).toEqual({
      id: BIG,
      neg: '-12345678901234567890',
      safe: 9007199254740991,
      f: Number('1234567890123456789.5'),
      e: 1e30,
      s: BIG,
      n: [BIG, { k: BIG }],
      q: `a"${BIG}`,
    });
  });

  it('does not touch lines without a 16 digit run', () => {
    const text = '{"a":1234567890123}';
    expect(quoteUnsafeIntegerLiterals(text)).toBe(text);
  });
});

describe('type inference for integers above 2^53', () => {
  it('infers string when any sample is unsafe', () => {
    expect(inferValueTypeFromSamples(['1', '2', BIG])).toBe('string');
    expect(inferValueTypeFromSamples(['1', '9007199254740991'])).toBe('number');
  });

  it('rejects a forced number type instead of rounding', () => {
    const mapping = UploadMappingSchema.parse({
      format: 'csv',
      fieldTypes: { big: 'number' },
    });
    const res = transformParsedRecord({ big: BIG }, 2, mapping);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toContain('safe number range');
  });
});

describe('9007199254740993 round-trips exactly', () => {
  it('CSV: inferred as string and written unchanged', () => {
    const csv = `ts,id,big\n2026-04-18T12:00:00Z,1,${BIG}\n2026-04-18T12:00:01Z,2,42\n`;
    const analysis = analyzeTextSample(encode(csv), { fileName: 'ids.csv' });
    const big = analysis.fields.find(f => f.name === 'big');
    expect(big?.inferredType).toBe('string');
    expect(analysis.fields.find(f => f.name === 'id')?.inferredType).toBe(
      'number',
    );
    expect(analysis.previewRows.map(r => r.big)).toEqual([BIG, '42']);
  });

  it('NDJSON: scans the raw token and keeps the exact digits', () => {
    const nd = `{"ts":"2026-04-18T12:00:00Z","id":1,"big":${BIG}}\n{"ts":"2026-04-18T12:00:01Z","id":2,"big":42}\n`;
    const analysis = analyzeTextSample(encode(nd), { fileName: 'ids.ndjson' });
    expect(analysis.fields.find(f => f.name === 'big')?.inferredType).toBe(
      'string',
    );
    expect(analysis.previewRows.map(r => r.big)).toEqual([BIG, '42']);
  });

  it('NDJSON streaming parser: split mid-token still preserves digits', () => {
    const line = `{"big":${BIG}}\n`;
    for (let cut = 0; cut <= line.length; cut++) {
      const p = new StreamingNdjsonParser();
      const items = [
        ...p.push(line.slice(0, cut)).items,
        ...p.push(line.slice(cut)).items,
        ...p.finish().items,
      ];
      expect(items).toEqual([{ line: 1, record: { big: BIG } }]);
    }
  });

  it('JSON array: keeps the exact digits', () => {
    const p = new StreamingJsonArrayParser();
    const { items } = p.push(`[{"big":${BIG}},{"big":7}]`);
    expect(items.map(i => i.record.big)).toEqual([BIG, 7]);
  });
});
