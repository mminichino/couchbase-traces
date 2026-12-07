import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import request from 'supertest';

const mockClusterQuery = jest.fn();

jest.mock('@couchbase-traces/common-utils/dist/couchbase/node', () =>
  jest
    .requireActual<typeof import('./sqlFragmentMocks')>('./sqlFragmentMocks')
    .couchbaseNodeMock(mockClusterQuery),
);
jest.mock('@couchbase-traces/common-utils/dist/dataLayer/node', () =>
  jest
    .requireActual<typeof import('./sqlFragmentMocks')>('./sqlFragmentMocks')
    .dataLayerNodeMock(mockClusterQuery),
);

import { renderChartConfigInActiveAuthContext } from '@/dataClient';
import {
  callTool,
  createTestClient,
  getFirstText,
} from '@/mcp/__tests__/mcpTestUtils';
import { DataClient } from '@/query';
import { withQueryAuthContext } from '@/rbac';

import {
  appFor,
  asConfig,
  authFor,
  baseConfig,
  dataStatements as statementsOf,
  installCluster,
  RANGE,
  resetStore,
  setup,
} from './sqlFragmentHarness';
import { TIMESTAMP_PAYLOADS } from './sqlFragmentPayloads';

describe('v1.2.1: timestamp expressions come from the source', () => {
  const executed: string[] = [];
  const dataStatements = () => statementsOf(executed);
  beforeEach(() => installCluster(mockClusterQuery, executed));
  afterEach(resetStore);

  describe.each(TIMESTAMP_PAYLOADS)('timestamp payload %j', payload => {
    it('has no effect on query-config, alerts, or DataClient', async () => {
      const { team, conn, source, analyst } = await setup();
      const config = (extra: Record<string, unknown> = {}) =>
        baseConfig(conn._id, {
          source: source._id,
          timestampValueExpression: payload,
          bucketTimestampValueExpression: payload,
          ...extra,
        });
      const res = await request(appFor(analyst, team._id))
        .post('/couchbase/query-config')
        .send({ config: config() });
      expect(res.status).toBe(200);
      const auth = await authFor(analyst._id, team._id);
      const alertSql = await withQueryAuthContext(auth, async () =>
        renderChartConfigInActiveAuthContext({
          config: asConfig(
            config({
              dateRange: [new Date(RANGE[0]), new Date(RANGE[1])],
            }),
          ),
          metadata: getMetadata(new DataClient({})),
        }),
      );
      await withQueryAuthContext(auth, async () => {
        const dc = new DataClient({});
        await dc.queryChartConfig({
          config: asConfig(
            config({ dateRange: [new Date(RANGE[0]), new Date(RANGE[1])] }),
          ),
          metadata: getMetadata(dc),
          querySettings: undefined,
        });
      });
      const all = [...dataStatements(), alertSql!.sql];
      for (const sql of all) {
        expect(sql).not.toContain(payload);
        expect(sql).not.toMatch(/OR \(1=1/);
        expect(sql).not.toMatch(/DROP|system:/i);
        expect(sql).toContain('Timestamp');
      }
    });
  });

  it('exposes no timestamp input through MCP', async () => {
    const { team, viewer, source } = await setup();
    const client = await createTestClient({
      teamId: team._id,
      userId: viewer._id,
      effectivePrivileges: (await authFor(viewer._id, team._id))
        .effectivePrivileges,
    });
    const res = await callTool(client, 'cbt_search', {
      sourceId: source._id,
      timestampValueExpression: 'Timestamp) OR (1=1',
      startTime: RANGE[0],
      endTime: RANGE[1],
    });
    expect(dataStatements().some(s => s.includes('1=1'))).toBe(false);
    if (!res.isError) expect(getFirstText(res)).not.toContain('1=1');
    await client.close();
  });
});
