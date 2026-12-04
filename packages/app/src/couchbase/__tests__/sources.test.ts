import { COUCHBASE_SLICES } from '@couchbase-traces/common-utils/dist/dataLayer';

import { filterSourcesForSliceWithConnections } from '@/couchbase/sources';

describe('filterSearchSources', () => {
  const sources = [
    { id: 'a', connection: 'cb1', name: 'CB1' },
    { id: 'b', connection: 'cb2', name: 'CB2' },
  ] as { id: string; connection: string; name: string }[];
  const connections = [
    { id: 'cb1', kind: 'couchbase' as const },
    { id: 'cb2', kind: 'couchbase' as const },
  ];

  it('keeps Couchbase sources when search slice is enabled', () => {
    expect(COUCHBASE_SLICES.search).toBe(true);
    const out = filterSourcesForSliceWithConnections(
      sources,
      'search',
      connections,
    );
    expect(out).toHaveLength(2);
  });
});
