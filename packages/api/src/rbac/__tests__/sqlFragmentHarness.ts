import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import {
  DisplayType,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';

import apiApp from '@/api-app';
import type { renderChartConfigInActiveAuthContext } from '@/dataClient';
import { setMetadataStoreForTests } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { clearExplainPlanCache, resolveUserPrivilegesInTeam } from '@/rbac';

export const FROM = {
  databaseName: 'otel',
  scopeName: 'default',
  tableName: 'otel_logs',
};
export const RANGE = ['2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z'];
export type Cfg = Parameters<
  typeof renderChartConfigInActiveAuthContext
>[0]['config'];
/**
 * Hands a deliberately malformed payload to an API typed for valid input,
 * which is the point of the bypass tests. `Reflect.get` returns `any`, so no
 * type assertion is needed.
 */
export function loose<T>(value: unknown): T {
  const box: object = { value };
  return Reflect.get(box, 'value');
}
export const asConfig = (c: object): Cfg => loose<Cfg>(c);

function explainPlan(sql: string) {
  const re = /`([^`]+)`\s*\.\s*`([^`]+)`\s*\.\s*`([^`]+)`/g;
  const children: Record<string, unknown>[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    children.push({
      '#operator': 'IndexScan3',
      bucket: m[1],
      scope: m[2],
      keyspace: m[3],
    });
  }
  return {
    rows: [{ plan: { '#operator': 'Sequence', '~children': children } }],
  };
}

/** Records every statement; EXPLAIN gets a plan built from its keyspaces. */
export function installCluster(
  mockClusterQuery: jest.Mock,
  executed: string[],
) {
  jest.clearAllMocks();
  executed.length = 0;
  clearExplainPlanCache();
  mockClusterQuery.mockImplementation(async (sql: string) => {
    executed.push(sql);
    if (/^\s*EXPLAIN\b/i.test(sql)) return explainPlan(sql);
    return { rows: [{ ServiceName: 'checkout' }] };
  });
}

/** EXPLAIN, INFER and the unfiltered metadata sample are not user queries. */
export const dataStatements = (executed: string[]) =>
  executed.filter(
    s => !/^\s*(EXPLAIN|INFER)\b/i.test(s) && /\bWHERE\b/i.test(s),
  );

export const resetStore = () => setMetadataStoreForTests(null);

export async function setup() {
  const store = createMemoryStore();
  setMetadataStoreForTests(store);
  await store.teams.createInitialAdmin({ name: 'Root' });
  const team = await store.teams.create({ name: 'Acme', roleIds: [] });
  const conn = await store.connections.create(team._id, {
    name: 'CB',
    host: 'couchbase://cb.internal',
    username: 'reader',
    password: 'pw',
  });
  const source = await store.sources.create(team._id, {
    kind: SourceKind.Log,
    name: 'Logs Prod',
    connection: conn._id,
    from: FROM,
    timestampValueExpression: 'Timestamp',
    defaultTableSelectExpression: 'Timestamp, ServiceName, Body',
    implicitColumnExpression: 'Body',
  });
  const features = {
    search: 'read',
    charts: 'read',
    dashboards: 'read',
    traces: 'read',
    sources: 'read',
    mcp: 'read',
    alerts: 'all',
  } as const;
  const subFeatures = {
    searchExportData: false,
    dashboardsExportData: false,
    dashboardsExportPdf: false,
  };
  const teamAdmin = { manageTeam: false, manageSecurity: false };
  const mkRole = (
    name: string,
    extra: { rawQuery?: 'read'; restricted?: boolean },
  ) =>
    store.roles.create({
      name,
      description: name,
      features: buildFeaturesMap('none', {
        ...features,
        ...(extra.rawQuery ? { rawQuery: extra.rawQuery } : {}),
      }),
      subFeatures,
      teamAdmin,
      systemKeyspaces: false,
      sourceGrants: [
        {
          sourcePatterns: ['Logs Prod'],
          privileges: ['read'],
          ...(extra.restricted
            ? {
                rowFilter: {
                  language: 'lucene' as const,
                  expression: 'ServiceName:"checkout"',
                },
                fieldGrant: { allow: ['ServiceName', 'SeverityText'] },
              }
            : {}),
        },
      ],
    });
  const mkUser = (email: string, roleId: string) =>
    store.users.register(
      {
        email,
        name: email,
        team: team._id,
        isSuperuser: false,
        roleIds: [roleId],
      },
      'Password123!',
    );
  const viewer = await mkUser(
    'viewer@acme.io',
    (await mkRole('Log reader', {}))._id,
  );
  const analyst = await mkUser(
    'analyst@acme.io',
    (await mkRole('Analyst', { rawQuery: 'read' }))._id,
  );
  const scoped = await mkUser(
    'scoped@acme.io',
    (await mkRole('Scoped', { rawQuery: 'read', restricted: true }))._id,
  );
  return { team, conn, source, viewer, analyst, scoped };
}

export function appFor(user: IUser, teamId: string) {
  const wrapper = express();
  wrapper.use((req, _res, next) => {
    req.user = { ...user };
    Object.assign(req, {
      isAuthenticated: () => true,
      session: { activeTeamId: teamId, save: (cb?: () => void) => cb?.() },
    });
    next();
  });
  wrapper.use(apiApp);
  return wrapper;
}

export const baseConfig = (
  conn: string,
  over: Record<string, unknown> = {},
) => ({
  displayType: DisplayType.Search,
  connection: conn,
  from: FROM,
  timestampValueExpression: 'Timestamp',
  select: 'ServiceName',
  where: '',
  whereLanguage: 'lucene',
  dateRange: RANGE,
  ...over,
});

export async function authFor(userId: string, teamId: string) {
  const eff = await resolveUserPrivilegesInTeam(userId, teamId);
  expect(eff).not.toBeNull();
  return { teamId, actorId: userId, effectivePrivileges: eff! };
}
