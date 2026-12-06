import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import { type Browser, expect, type Page } from '@playwright/test';

export async function withLoggedInRoleUser(
  browser: Browser,
  apiUrl: string,
  email: string,
  password: string,
  fn: (rolePage: Page) => Promise<void>,
) {
  const ctx = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  try {
    const rolePage = await ctx.newPage();
    const loginRes = await rolePage.request.post(`${apiUrl}/login/password`, {
      data: { email, password },
      failOnStatusCode: false,
    });
    expect(loginRes.status()).toBeLessThan(400);
    await fn(rolePage);
  } finally {
    await ctx.close();
  }
}

export async function seedRoleMatrixEnvironment(opts: {
  page: Page;
  apiUrl: string;
  ts: number;
  password: string;
  teamName: string;
  sourceName: string;
  sourceAlias: string;
}) {
  const { page, apiUrl, ts, password, teamName, sourceName, sourceAlias } =
    opts;
  const createdUserIds: string[] = [];
  const createdRoleIds: string[] = [];

  const adminConnsRes = await page.request.get(`${apiUrl}/connections`);
  expect(adminConnsRes.ok()).toBe(true);
  const adminConns = await adminConnsRes.json();
  expect(adminConns.length).toBeGreaterThan(0);
  const cbHost: string = adminConns[0].host;
  const cbUsername: string = adminConns[0].username;
  const cbPassword = process.env.CBT_E2E_CB_PASSWORD || 'cbt-test-admin';

  const adminSourcesRes = await page.request.get(`${apiUrl}/sources`);
  expect(adminSourcesRes.ok()).toBe(true);
  const adminSources = await adminSourcesRes.json();
  const adminLogSource = adminSources.find(
    (s: { kind?: string }) => s.kind === 'log',
  );
  expect(adminLogSource).toBeTruthy();
  const logFrom: {
    databaseName: string;
    scopeName?: string;
    tableName: string;
  } = adminLogSource.from;
  const logTimestampFormat: string =
    adminLogSource.timestampFormat ?? 'iso8601';

  const teamRes = await page.request.post(`${apiUrl}/security/teams`, {
    data: { name: teamName, roleIds: [] },
  });
  expect(teamRes.ok()).toBe(true);
  const createdTeamId: string = (await teamRes.json()).id;

  const scopedRoleRes = await page.request.post(`${apiUrl}/security/roles`, {
    data: {
      name: `Scoped Analyst ${ts}`,
      description: 'RLS + FLS read-only analyst without export',
      features: buildFeaturesMap('none', {
        search: 'read',
        dashboards: 'read',
        sources: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: [sourceAlias, sourceName],
          privileges: ['read'],
          rowFilter: {
            language: 'sqlpp',
            expression: "ServiceName = 'frontend'",
          },
          fieldGrant: {
            allow: ['Timestamp', 'Body', 'ServiceName', 'SeverityText'],
          },
        },
      ],
      systemKeyspaces: false,
    },
  });
  expect(scopedRoleRes.ok()).toBe(true);
  const scopedRoleId: string = (await scopedRoleRes.json()).data.id;
  createdRoleIds.push(scopedRoleId);

  const writerRoleRes = await page.request.post(`${apiUrl}/security/roles`, {
    data: {
      name: `Data Writer Only ${ts}`,
      description: 'Ingest & file upload writer with zero query read',
      features: buildFeaturesMap('none', {
        fileUpload: 'all',
        sources: 'read',
      }),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['*'],
          privileges: ['write'],
        },
      ],
      systemKeyspaces: false,
    },
  });
  expect(writerRoleRes.ok()).toBe(true);
  const writerRoleId: string = (await writerRoleRes.json()).data.id;
  createdRoleIds.push(writerRoleId);

  const personas = {
    admin: { email: `matrix-admin-${ts}@example.com`, roleId: 'admin' },
    editor: { email: `matrix-editor-${ts}@example.com`, roleId: 'editor' },
    viewer: { email: `matrix-viewer-${ts}@example.com`, roleId: 'viewer' },
    scoped: { email: `matrix-scoped-${ts}@example.com`, roleId: scopedRoleId },
    writer: { email: `matrix-writer-${ts}@example.com`, roleId: writerRoleId },
  } as const;

  for (const [label, p] of Object.entries(personas)) {
    const uRes = await page.request.post(`${apiUrl}/security/users`, {
      data: {
        email: p.email,
        name: `Matrix ${label}`,
        password,
        memberships: [{ teamId: createdTeamId, roleIds: [p.roleId] }],
      },
    });
    expect(uRes.ok()).toBe(true);
    createdUserIds.push((await uRes.json()).id);
  }

  return {
    createdTeamId,
    createdUserIds,
    createdRoleIds,
    cbHost,
    cbUsername,
    cbPassword,
    logFrom,
    logTimestampFormat,
    personas,
  };
}

export async function bootstrapTeamTelemetryResources(opts: {
  rolePage: Page;
  apiUrl: string;
  ts: number;
  sourceName: string;
  sourceAlias: string;
  cbHost: string;
  cbUsername: string;
  cbPassword: string;
  logFrom: { databaseName: string; scopeName?: string; tableName: string };
  logTimestampFormat: string;
}): Promise<{ connectionId: string; sourceId: string }> {
  const {
    rolePage,
    apiUrl,
    ts,
    sourceName,
    sourceAlias,
    cbHost,
    cbUsername,
    cbPassword,
    logFrom,
    logTimestampFormat,
  } = opts;
  const connRes = await rolePage.request.post(`${apiUrl}/connections`, {
    data: {
      name: `Matrix CB ${ts}`,
      host: cbHost,
      username: cbUsername,
      password: cbPassword,
      kind: 'couchbase',
    },
  });
  expect(connRes.ok()).toBe(true);
  const connJson = await connRes.json();
  const connectionId: string = connJson.id ?? connJson._id;

  const srcRes = await rolePage.request.post(`${apiUrl}/sources`, {
    data: {
      kind: 'log',
      name: sourceName,
      alias: sourceAlias,
      connection: connectionId,
      from: logFrom,
      timestampFormat: logTimestampFormat,
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression:
        'Timestamp, ServiceName, SeverityText, Body',
      serviceNameExpression: 'ServiceName',
      severityTextExpression: 'SeverityText',
      implicitColumnExpression: 'Body',
    },
  });
  expect(srcRes.ok()).toBe(true);
  const srcJson = await srcRes.json();
  const sourceId: string = srcJson.id ?? srcJson._id;
  return { connectionId, sourceId };
}

export function parseNdjsonRows<T>(rawNdjson: string): T[] {
  return rawNdjson
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter((f: { type?: string }) => f.type === 'rows')
    .flatMap((f: { rows?: T[] }) => f.rows ?? []);
}
