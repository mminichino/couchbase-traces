import {
  casToBigInt,
  parseConcurrencyQueryParams,
  reconstructCas,
  splitCas,
} from '@/dataApi/cas';
import { DataApiError } from '@/dataApi/errors';
import { applyFilterPath } from '@/dataApi/filterPath';

describe('Data API CAS <-> (_seq_no, _primary_term) mapping', () => {
  it('bijectively round-trips 64-bit CAS values including > Number.MAX_SAFE_INTEGER', () => {
    const samples = [
      '0',
      '1',
      '4294967295', // 2^32 - 1
      '4294967296', // 2^32
      '9007199254740993', // 2^53 + 1 (exceeds IEEE-754 double precision)
      '1714857392847192837', // realistic Couchbase CAS
      '18446744073709551615', // 2^64 - 1 (max uint64)
    ];

    for (const cas of samples) {
      const { seqNo, primaryTerm } = splitCas(cas);
      expect(Number.isSafeInteger(seqNo)).toBe(true);
      expect(Number.isSafeInteger(primaryTerm)).toBe(true);
      expect(seqNo).toBeGreaterThanOrEqual(0);
      expect(primaryTerm).toBeGreaterThanOrEqual(1);
      expect(reconstructCas(seqNo, primaryTerm)).toBe(cas);
    }
  });

  it('parses SDK Cas-like objects and hex strings', () => {
    const sdkCas = { toString: () => '1714857392847192837' };
    expect(casToBigInt(sdkCas)).toBe(1714857392847192837n);
    expect(casToBigInt('0x100000001')).toBe(4294967297n);
  });

  it('validates if_seq_no and if_primary_term pairing and ranges', () => {
    expect(parseConcurrencyQueryParams({})).toEqual({});
    const split = splitCas('1714857392847192837');
    const parsed = parseConcurrencyQueryParams({
      if_seq_no: String(split.seqNo),
      if_primary_term: String(split.primaryTerm),
    });
    expect(parsed.cas).toBe('1714857392847192837');

    expect(() => parseConcurrencyQueryParams({ if_seq_no: '1' })).toThrow(
      DataApiError,
    );
    expect(() => parseConcurrencyQueryParams({ if_primary_term: '1' })).toThrow(
      DataApiError,
    );
    expect(() =>
      parseConcurrencyQueryParams({ if_seq_no: '-1', if_primary_term: '1' }),
    ).toThrow(DataApiError);
    expect(() =>
      parseConcurrencyQueryParams({ if_seq_no: '0', if_primary_term: '0' }),
    ).toThrow(DataApiError);
  });
});

describe('applyFilterPath', () => {
  const sample = {
    took: 4,
    errors: false,
    items: [
      {
        index: {
          _index: 'logs',
          _id: '1',
          status: 201,
          _seq_no: 10,
          _primary_term: 2,
        },
      },
      {
        index: {
          _index: 'logs',
          _id: '2',
          status: 409,
          error: { type: 'version_conflict_engine_exception', reason: 'cas' },
        },
      },
    ],
  };

  it('projects included paths and wildcards', () => {
    expect(applyFilterPath(sample, 'took,errors,items.*.status')).toEqual({
      took: 4,
      errors: false,
      items: [{ index: { status: 201 } }, { index: { status: 409 } }],
    });
  });

  it('supports ** deep wildcards and - exclusions', () => {
    expect(applyFilterPath(sample, 'items.**.error')).toEqual({
      items: [
        {
          index: {
            error: { type: 'version_conflict_engine_exception', reason: 'cas' },
          },
        },
      ],
    });
    expect(
      applyFilterPath(
        { _id: '1', _source: { a: 1, secret: 'x' } },
        '-_source.secret',
      ),
    ).toEqual({
      _id: '1',
      _source: { a: 1 },
    });
  });
});
