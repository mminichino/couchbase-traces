import { getMetadata } from '@couchbase-traces/common-utils/dist/dataLayer';
import { DisplayType } from '@couchbase-traces/common-utils/dist/types';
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
import { callTool, createTestClient } from '@/mcp/__tests__/mcpTestUtils';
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
import { SQL_BREAKOUT_PAYLOADS } from './sqlFragmentPayloads';

describe('v1.2.1: SQL++ fragment bypass suite', () => {
  const executed: string[] = [];
  const dataStatements = () => statementsOf(executed);
  beforeEach(() => installCluster(mockClusterQuery, executed));
  afterEach(resetStore);

  describe.each(SQL_BREAKOUT_PAYLOADS)('payload %j', payload => {
    it('is refused on query-config for a viewer in every SQL slot', async () => {
      const { team, conn, viewer } = await setup();
      const app = appFor(viewer, team._id);
      const slots: Record<string, unknown>[] = [
        { where: payload, whereLanguage: 'sql' },
        { filters: [{ type: 'sql', condition: payload }] },
        {
          select: [
            {
              aggFn: 'count',
              valueExpression: '',
              aggCondition: payload,
              aggConditionLanguage: 'sql',
            },
          ],
          displayType: DisplayType.Table,
          groupBy: 'ServiceName',
        },
        {
          select: [{ aggFn: 'count', valueExpression: '' }],
          displayType: DisplayType.Table,
          groupBy: payload,
        },
        { orderBy: payload },
        {
          having: payload,
          groupBy: 'ServiceName',
          displayType: DisplayType.Table,
          select: [{ aggFn: 'count', valueExpression: '' }],
        },
      ];
      for (const slot of slots) {
        executed.length = 0;
        const res = await request(app)
          .post('/couchbase/query-config')
          .send({ config: baseConfig(conn._id, slot) });
        expect([400, 403]).toContain(res.status);
        expect(dataStatements().some(s => s.includes(payload))).toBe(false);
      }
    });

    it('is refused for a restricted user even when they hold rawQuery', async () => {
      const { team, conn, scoped } = await setup();
      const res = await request(appFor(scoped, team._id))
        .post('/couchbase/query-config')
        .send({
          config: baseConfig(conn._id, {
            where: payload,
            whereLanguage: 'sql',
          }),
        });
      expect(res.status).toBe(403);
      expect(dataStatements()).toHaveLength(0);
    });

    it('never reaches the data store through alerts or DataClient (v2, exports)', async () => {
      const { team, conn, viewer, source } = await setup();
      const auth = await authFor(viewer._id, team._id);
      const config = {
        ...baseConfig(conn._id, { where: payload, whereLanguage: 'sql' }),
        source: source._id,
        dateRange: [new Date(RANGE[0]), new Date(RANGE[1])] as [Date, Date],
      };
      await withQueryAuthContext(auth, async () => {
        const dc = new DataClient({});
        await expect(
          renderChartConfigInActiveAuthContext({
            config: asConfig(config),
            metadata: getMetadata(dc),
          }),
        ).rejects.toThrow(/Missing required privilege|not allowed/);
        await expect(
          dc.queryChartConfig({
            config: asConfig(config),
            metadata: getMetadata(dc),
            querySettings: undefined,
          }),
        ).rejects.toThrow(/Missing required privilege|not allowed/);
      });
      expect(dataStatements()).toHaveLength(0);
    });

    it('never reaches the data store through MCP', async () => {
      const { team, viewer, source } = await setup();
      const client = await createTestClient({
        teamId: team._id,
        userId: viewer._id,
        effectivePrivileges: (await authFor(viewer._id, team._id))
          .effectivePrivileges,
      });
      const res = await callTool(client, 'cbt_search', {
        sourceId: source._id,
        where: payload,
        whereLanguage: 'sql',
        startTime: RANGE[0],
        endTime: RANGE[1],
      });
      expect(res.isError).toBe(true);
      expect(dataStatements().some(s => s.includes(payload))).toBe(false);
      await client.close();
    });
  });

  it('lets a viewer run a validated SQL filter without rawQuery', async () => {
    const { team, conn, viewer } = await setup();
    const res = await request(appFor(viewer, team._id))
      .post('/couchbase/query-config')
      .send({
        config: baseConfig(conn._id, {
          where: "ServiceName = 'checkout' AND Duration > 5",
          whereLanguage: 'sql',
        }),
      });
    expect(res.status).toBe(200);
    expect(dataStatements().some(s => s.includes('ServiceName'))).toBe(true);
  });

  it('renders the row predicate as its own group ahead of the user filter', async () => {
    const { team, conn, source, scoped } = await setup();
    const auth = await authFor(scoped._id, team._id);
    const rendered = await withQueryAuthContext(auth, async () =>
      renderChartConfigInActiveAuthContext({
        config: asConfig({
          ...baseConfig(conn._id, { where: 'SeverityText:ERROR' }),
          source: source._id,
          dateRange: [new Date(RANGE[0]), new Date(RANGE[1])],
        }),
        metadata: getMetadata(new DataClient({})),
      }),
    );
    expect(rendered).not.toBeNull();
    // The row predicate is one parenthesised group; whatever the user adds
    // sits in the second group, so it cannot widen the first.
    expect(rendered!.sql).toMatch(
      /WHERE \(+d\.`ServiceName` = \$p\d+\)+ AND \(d\.Timestamp/,
    );
  });
});
