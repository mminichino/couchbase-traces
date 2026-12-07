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

import { getMetadataStore } from '@/metadata';
import { AlertSource } from '@/metadata/schemas/alert';
import { withQueryAuthContext } from '@/rbac';
import { assertAlertInputAuthorized } from '@/rbac/authorizeAlertInput';

import {
  appFor,
  authFor,
  baseConfig,
  dataStatements as statementsOf,
  installCluster,
  loose,
  resetStore,
  setup,
} from './sqlFragmentHarness';
import { SQL_BREAKOUT_PAYLOADS } from './sqlFragmentPayloads';

describe('v1.2.1: SQL++ fragment policy', () => {
  const executed: string[] = [];
  const dataStatements = () => statementsOf(executed);
  beforeEach(() => installCluster(mockClusterQuery, executed));
  afterEach(resetStore);

  it('refuses an invalid fragment with 403 and an audit entry', async () => {
    const { team, conn, viewer } = await setup();
    const res = await request(appFor(viewer, team._id))
      .post('/couchbase/query-config')
      .send({
        config: baseConfig(conn._id, {
          where: '1=1) OR (1=1',
          whereLanguage: 'sql',
        }),
      });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PERMISSION_DENIED');
    expect(dataStatements()).toHaveLength(0);
    const audits = await getMetadataStore().auditLogs.query({
      action: 'query.denied',
      limit: 50,
      offset: 0,
    });
    expect(audits.data.length).toBeGreaterThanOrEqual(1);
  });

  it('keeps the EXPLAIN keyspace check for a rawQuery user with a failing fragment', async () => {
    const { team, conn, analyst } = await setup();
    const app = appFor(analyst, team._id);
    const mapped = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: baseConfig(conn._id, {
          where:
            'ServiceName IN (SELECT RAW l.ServiceName FROM `otel`.`default`.`otel_logs` AS l)',
          whereLanguage: 'sql',
        }),
      });
    expect(mapped.status).toBe(200);
    executed.length = 0;
    const unmapped = await request(app)
      .post('/couchbase/query-config')
      .send({
        config: baseConfig(conn._id, {
          where:
            'ServiceName IN (SELECT RAW u.name FROM `cbt_meta`.`app`.`users` AS u)',
          whereLanguage: 'sql',
        }),
      });
    expect(unmapped.status).toBe(403);
    expect(dataStatements()).toHaveLength(0);
  });

  describe.each(SQL_BREAKOUT_PAYLOADS)(
    'alert input with payload %j',
    payload => {
      it('is refused for a user without rawQuery', async () => {
        const { team, viewer, source } = await setup();
        const auth = await authFor(viewer._id, team._id);
        await withQueryAuthContext(auth, async () => {
          await expect(
            assertAlertInputAuthorized({
              teamId: team._id,
              sourceKind: AlertSource.INLINE,
              chartConfig: loose({
                displayType: 'line',
                source: source._id,
                select: [{ aggFn: 'count', valueExpression: '' }],
                where: payload,
                whereLanguage: 'sql',
              }),
            }),
          ).rejects.toMatchObject({ statusCode: 403 });
          await expect(
            assertAlertInputAuthorized({
              teamId: team._id,
              sourceKind: AlertSource.SAVED_SEARCH,
              savedSearch: {
                source: source._id,
                where: payload,
                whereLanguage: 'sql',
              },
            }),
          ).rejects.toMatchObject({ statusCode: 403 });
        });
        expect(dataStatements()).toHaveLength(0);
      });
    },
  );

  it('accepts a validated fragment in an alert without rawQuery', async () => {
    const { team, viewer, source } = await setup();
    const auth = await authFor(viewer._id, team._id);
    await withQueryAuthContext(auth, async () => {
      await expect(
        assertAlertInputAuthorized({
          teamId: team._id,
          sourceKind: AlertSource.SAVED_SEARCH,
          savedSearch: {
            source: source._id,
            where: "ServiceName = 'checkout'",
            whereLanguage: 'sql',
          },
        }),
      ).resolves.toBeUndefined();
    });
  });
});
