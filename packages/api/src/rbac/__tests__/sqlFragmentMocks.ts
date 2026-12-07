// Kept free of app imports: jest.mock factories load this file while the
// modules under test are still being resolved.
type Query = (...args: unknown[]) => unknown;

/** Replacement for the Couchbase node module: no network, canned rows. */
export function couchbaseNodeMock(mockClusterQuery: Query) {
  const actual = jest.requireActual(
    '@couchbase-traces/common-utils/dist/couchbase/node',
  );
  return {
    ...actual,
    executeQuery: (arg: { inputs?: { query?: string } }) => {
      if (arg?.inputs?.query) mockClusterQuery(arg.inputs.query);
      return (async function* () {
        yield { type: 'meta', meta: [{ name: 'ServiceName', type: 'String' }] };
        yield { type: 'rows', rows: [{ ServiceName: 'checkout' }] };
        yield { type: 'end', rows: 1, statistics: {} };
      })();
    },
    clusterCache: {
      invalidate: jest.fn(),
      closeAll: jest.fn(),
      lease: jest.fn(async () => ({
        cluster: { query: (...a: unknown[]) => mockClusterQuery(...a) },
        release: jest.fn(),
      })),
    },
  };
}

export function dataLayerNodeMock(
  mockClusterQuery: (
    ...a: unknown[]
  ) => Promise<{ rows?: unknown[] } | undefined>,
) {
  const actual: Record<string, unknown> = jest.requireActual(
    '@couchbase-traces/common-utils/dist/dataLayer/node',
  );
  return {
    ...actual,
    NodeDataClient: class MockNodeDataClient {
      requestTimeoutMs = 30_000;
      async query(inputs: { query: string; query_params?: unknown }) {
        const res = await mockClusterQuery(inputs.query, inputs.query_params);
        const rows = res?.rows ?? [];
        return {
          query_id: 'mock-q',
          json: async () => ({ data: rows, meta: [], rows: rows.length }),
          text: async () => JSON.stringify(rows),
          stream: () => (async function* () {})(),
          close: () => {},
        };
      }
      async close() {}
    },
  };
}
