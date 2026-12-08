import {
  linkedSpanPairsWhere,
  reverseSpanLinksWhere,
} from '@/couchbase/linkedSpansWhere';

describe('linkedSpansWhere', () => {
  it('matches a link pair over the Links array on couchbase', () => {
    expect(reverseSpanLinksWhere('Links', 't1', 's1', 'couchbase')).toBe(
      "ANY l IN Links SATISFIES l.`TraceId` = 't1' AND l.`SpanId` = 's1' END",
    );
  });

  it('expands pair IN into ORs on couchbase', () => {
    expect(
      linkedSpanPairsWhere(
        'TraceId',
        'SpanId',
        [
          ['t1', 's1'],
          ['t2', 's2'],
        ],
        'couchbase',
      ),
    ).toBe(
      "TraceId IN ['t1', 't2'] AND ((TraceId = 't1' AND SpanId = 's1') OR (TraceId = 't2' AND SpanId = 's2'))",
    );
  });
});
