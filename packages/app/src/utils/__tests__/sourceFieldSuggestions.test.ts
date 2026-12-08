import { ColumnMeta } from '@couchbase-traces/common-utils/dist/query';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';

import {
  getSourceConfigPairingWarnings,
  inferSourceFieldCandidates,
} from '@/utils/sourceFieldSuggestions';

const col = (
  name: string,
  type: ColumnMeta['type'],
  hint?: ColumnMeta['hint'],
): ColumnMeta => ({ name, type, ...(hint ? { hint } : {}) });

describe('inferSourceFieldCandidates', () => {
  it('recommends an exact canonical name match', () => {
    const columns = [
      col('Timestamp', 'string', 'datetime'),
      col('Body', 'string'),
      col('ServiceName', 'string', 'category'),
    ];
    expect(
      inferSourceFieldCandidates(columns, 'bodyExpression', SourceKind.Log),
    ).toEqual({ canonical: 'Body', alternates: [] });
  });

  it('matches canonical names case-insensitively', () => {
    const columns = [col('traceid', 'string')];
    expect(
      inferSourceFieldCandidates(columns, 'traceIdExpression', SourceKind.Log),
    ).toEqual({ canonical: 'traceid', alternates: [] });
  });

  it('keeps columns that differ only by case rather than dropping one', () => {
    const columns = [col('Body', 'string'), col('BODY', 'string')];
    expect(
      inferSourceFieldCandidates(columns, 'bodyExpression', SourceKind.Log),
    ).toEqual({ canonical: 'Body', alternates: ['BODY'] });
  });

  it('picks the first column in table order as canonical on a case collision', () => {
    const columns = [col('BODY', 'string'), col('Body', 'string')];
    expect(
      inferSourceFieldCandidates(columns, 'bodyExpression', SourceKind.Log),
    ).toEqual({ canonical: 'BODY', alternates: ['Body'] });
  });

  it('surfaces every case-colliding Map column as an alternate', () => {
    const columns = [
      col('Attributes', 'object', 'map'),
      col('ATTRIBUTES', 'object', 'map'),
    ];
    expect(
      inferSourceFieldCandidates(
        columns,
        'eventAttributesExpression',
        SourceKind.Log,
      ),
    ).toEqual({ canonical: 'Attributes', alternates: ['ATTRIBUTES'] });
  });

  it('lists other name-matched columns as alternates (not every string column)', () => {
    const columns = [
      col('Body', 'string'),
      col('message', 'string'),
      col('msg', 'string'),
      col('some_unrelated_string', 'string'),
    ];
    expect(
      inferSourceFieldCandidates(columns, 'bodyExpression', SourceKind.Log),
    ).toEqual({ canonical: 'Body', alternates: ['message', 'msg'] });
  });

  it('resolves eventAttributesExpression per source kind', () => {
    const columns = [
      col('LogAttributes', 'object', 'map'),
      col('SpanAttributes', 'object', 'map'),
    ];
    expect(
      inferSourceFieldCandidates(
        columns,
        'eventAttributesExpression',
        SourceKind.Log,
      ).canonical,
    ).toBe('LogAttributes');
    expect(
      inferSourceFieldCandidates(
        columns,
        'eventAttributesExpression',
        SourceKind.Trace,
      ).canonical,
    ).toBe('SpanAttributes');
  });

  it('recommends none but lists all when multiple unnamed Map columns exist', () => {
    const columns = [
      col('vendor_a', 'object', 'map'),
      col('vendor_b', 'object', 'map'),
    ];
    expect(
      inferSourceFieldCandidates(
        columns,
        'resourceAttributesExpression',
        SourceKind.Log,
      ),
    ).toEqual({ canonical: undefined, alternates: ['vendor_a', 'vendor_b'] });
  });

  it('recommends a lone Map column for an attributes field', () => {
    const columns = [col('attrs', 'object', 'map')];
    expect(
      inferSourceFieldCandidates(
        columns,
        'resourceAttributesExpression',
        SourceKind.Log,
      ),
    ).toEqual({ canonical: 'attrs', alternates: [] });
  });

  it('matches TraceId on a string column', () => {
    expect(
      inferSourceFieldCandidates(
        [col('TraceId', 'string')],
        'traceIdExpression',
        SourceKind.Log,
      ).canonical,
    ).toBe('TraceId');
    expect(
      inferSourceFieldCandidates(
        [col('TraceId', 'string')],
        'traceIdExpression',
        SourceKind.Log,
      ).canonical,
    ).toBe('TraceId');
  });

  it('matches SpanId on a string column', () => {
    expect(
      inferSourceFieldCandidates(
        [col('SpanId', 'string')],
        'spanIdExpression',
        SourceKind.Log,
      ).canonical,
    ).toBe('SpanId');
  });

  it('treats category strings as stringy', () => {
    expect(
      inferSourceFieldCandidates(
        [col('Body', 'string', 'category')],
        'bodyExpression',
        SourceKind.Log,
      ).canonical,
    ).toBe('Body');
    expect(
      inferSourceFieldCandidates(
        [col('Body', 'string')],
        'bodyExpression',
        SourceKind.Log,
      ).canonical,
    ).toBe('Body');
  });

  it('excludes type-incompatible columns', () => {
    expect(
      inferSourceFieldCandidates(
        [col('Body', 'number', 'integer')],
        'bodyExpression',
        SourceKind.Log,
      ),
    ).toEqual({ canonical: undefined, alternates: [] });
  });
});

describe('getSourceConfigPairingWarnings', () => {
  it('warns when Body is set but Implicit Column is empty, suggesting Body as the fix', () => {
    const warnings = getSourceConfigPairingWarnings({
      kind: SourceKind.Log,
      bodyExpression: 'Body',
      implicitColumnExpression: '',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].field).toBe('implicitColumnExpression');
    expect(warnings[0].suggestedFix).toEqual({
      field: 'implicitColumnExpression',
      value: 'Body',
    });
  });

  it('warns when Implicit Column is set but Body is empty, suggesting Implicit as the fix', () => {
    const warnings = getSourceConfigPairingWarnings({
      kind: SourceKind.Log,
      bodyExpression: '',
      implicitColumnExpression: 'Body',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].field).toBe('bodyExpression');
    expect(warnings[0].suggestedFix).toEqual({
      field: 'bodyExpression',
      value: 'Body',
    });
  });

  it('does not warn when both are set', () => {
    expect(
      getSourceConfigPairingWarnings({
        kind: SourceKind.Log,
        bodyExpression: 'Body',
        implicitColumnExpression: 'Body',
      }),
    ).toEqual([]);
  });

  it('does not warn when both are empty', () => {
    expect(
      getSourceConfigPairingWarnings({
        kind: SourceKind.Log,
        bodyExpression: '',
        implicitColumnExpression: '',
      }),
    ).toEqual([]);
    expect(getSourceConfigPairingWarnings({ kind: SourceKind.Log })).toEqual(
      [],
    );
  });

  it('treats whitespace-only values as empty', () => {
    const warnings = getSourceConfigPairingWarnings({
      kind: SourceKind.Log,
      bodyExpression: '   ',
      implicitColumnExpression: 'Body',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].field).toBe('bodyExpression');
  });

  it('returns no warnings for non-log sources even when only one field is set', () => {
    const fields = { bodyExpression: 'Body', implicitColumnExpression: '' };
    expect(
      getSourceConfigPairingWarnings({ kind: SourceKind.Trace, ...fields }),
    ).toEqual([]);
    expect(
      getSourceConfigPairingWarnings({ kind: SourceKind.Metric, ...fields }),
    ).toEqual([]);
  });
});
