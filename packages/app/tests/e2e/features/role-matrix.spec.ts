import { AlertsPage } from '../page-objects/AlertsPage';
import { DashboardsListPage } from '../page-objects/DashboardsListPage';
import { FileUploadPage } from '../page-objects/FileUploadPage';
import {
  cleanupMultiTeamArtifacts,
  getE2ETestPassword,
  MultiTeamPage,
} from '../page-objects/MultiTeamPage';
import { ReportsE2EPage } from '../page-objects/ReportsPage';
import {
  parseNdjsonRows,
  seedRoleMatrixEnvironment,
  withLoggedInRoleUser,
} from '../page-objects/RoleMatrixHelper';
import { SearchPage } from '../page-objects/SearchPage';
import { TeamPage } from '../page-objects/TeamPage';
import { getApiUrl } from '../utils/api-helpers';
import { expect, test } from '../utils/base-test';

test.describe(
  'Role Matrix UI & API Enforcement (Built-in + Custom RLS/FLS & Data-Writer Roles)',
  { tag: ['@team', '@search', '@dashboard', '@alerts', '@full-stack'] },
  () => {
    test('enforces Search, Dashboards, Alerts, Uploads, Exports, Settings, and Security across built-in and custom roles', async ({
      browser,
      page,
    }) => {
      test.setTimeout(180_000);
      const apiUrl = getApiUrl();
      const ts = Date.now();
      const password = getE2ETestPassword();
      const teamName = `E2E Matrix Team ${ts}`;
      const sourceName = `Matrix Logs ${ts}`;
      const sourceAlias = `matrix-logs-${ts}`.slice(0, 28);

      let createdTeamId: string | undefined;
      let createdUserIds: string[] = [];
      let createdRoleIds: string[] = [];

      try {
        const env = await seedRoleMatrixEnvironment({
          page,
          apiUrl,
          ts,
          password,
          teamName,
          sourceName,
          sourceAlias,
        });
        createdTeamId = env.createdTeamId;
        createdUserIds = env.createdUserIds;
        createdRoleIds = env.createdRoleIds;

        let createdConnectionId = '';
        let createdSourceId = '';

        await test.step('Verify built-in admin role across UI and API', async () => {
          await withLoggedInRoleUser(
            browser,
            apiUrl,
            env.personas.admin.email,
            password,
            async rolePage => {
              const connRes = await rolePage.request.post(
                `${apiUrl}/connections`,
                {
                  data: {
                    name: `Matrix CB ${ts}`,
                    host: env.cbHost,
                    username: env.cbUsername,
                    password: env.cbPassword,
                    kind: 'couchbase',
                  },
                },
              );
              expect(connRes.ok()).toBe(true);
              createdConnectionId = (await connRes.json()).id;

              const srcRes = await rolePage.request.post(`${apiUrl}/sources`, {
                data: {
                  kind: 'log',
                  name: sourceName,
                  alias: sourceAlias,
                  connection: createdConnectionId,
                  from: { databaseName: 'default', tableName: 'e2e_otel_logs' },
                  timestampValueExpression: 'Timestamp',
                  defaultTableSelectExpression:
                    'Timestamp, ServiceName, SeverityText, Body',
                  serviceNameExpression: 'ServiceName',
                  severityTextExpression: 'SeverityText',
                  implicitColumnExpression: 'Body',
                },
              });
              expect(srcRes.ok()).toBe(true);
              createdSourceId = (await srcRes.json()).id;

              const search = new SearchPage(rolePage);
              const reports = new ReportsE2EPage(rolePage);
              const nav = new MultiTeamPage(rolePage);
              await search.goto();
              await expect(nav.navSearchLink).toBeVisible();
              await expect(nav.navDashboardsLink).toBeVisible();
              await expect(nav.navAlertsLink).toBeVisible();
              await expect(nav.navUploadLink).toBeVisible();
              await expect(reports.searchExportButton).toBeVisible();

              const teamSettings = new TeamPage(rolePage);
              await teamSettings.goto();
              await expect(teamSettings.dataTab).toBeVisible();
              await expect(teamSettings.advancedTab).toBeVisible();
              await expect(teamSettings.securityTab).toBeHidden();

              const secRolesRes = await rolePage.request.get(
                `${apiUrl}/security/roles`,
              );
              expect(secRolesRes.status()).toBe(403);
            },
          );
        });

        await test.step('Verify built-in editor and viewer roles across Dashboards, Alerts, Uploads, and Settings', async () => {
          await withLoggedInRoleUser(
            browser,
            apiUrl,
            env.personas.editor.email,
            password,
            async rolePage => {
              const dashboards = new DashboardsListPage(rolePage);
              await dashboards.goto();
              await expect(dashboards.newDashboardButton).toBeVisible();

              const alerts = new AlertsPage(rolePage);
              await alerts.goto();
              await expect(alerts.createAlertButton).toBeVisible();

              const connDenied = await rolePage.request.post(
                `${apiUrl}/connections`,
                {
                  data: {
                    name: 'Denied Conn',
                    host: env.cbHost,
                    username: env.cbUsername,
                    password: env.cbPassword,
                    kind: 'couchbase',
                  },
                },
              );
              expect(connDenied.status()).toBe(403);
            },
          );

          await withLoggedInRoleUser(
            browser,
            apiUrl,
            env.personas.viewer.email,
            password,
            async rolePage => {
              const dashboards = new DashboardsListPage(rolePage);
              await dashboards.goto();
              await expect(dashboards.newDashboardButton).toBeHidden();

              const uploads = new FileUploadPage(rolePage);
              await uploads.goto();
              await expect(uploads.accessDeniedAlert).toBeVisible();

              const dashDenied = await rolePage.request.post(
                `${apiUrl}/dashboards`,
                { data: { name: 'Denied Dash', tiles: [], tags: [] } },
              );
              expect(dashDenied.status()).toBe(403);

              const uploadDenied = await rolePage.request.post(
                `${apiUrl}/uploads/sessions`,
                { data: { fileName: 'denied.csv', totalBytes: 32 } },
              );
              expect(uploadDenied.status()).toBe(403);
            },
          );
        });

        await test.step('Verify custom RLS + FLS role enforces row/field security and blocks export/writes', async () => {
          await withLoggedInRoleUser(
            browser,
            apiUrl,
            env.personas.scoped.email,
            password,
            async rolePage => {
              const search = new SearchPage(rolePage);
              const reports = new ReportsE2EPage(rolePage);
              const nav = new MultiTeamPage(rolePage);

              await search.goto();
              await expect(nav.navSearchLink).toBeVisible();
              await expect(nav.navDashboardsLink).toBeVisible();
              await expect(nav.navAlertsLink).toBeHidden();
              await expect(nav.navUploadLink).toBeHidden();
              await expect(reports.searchExportButton).toBeHidden();

              const nowMs = Date.now();
              const dateRange = [
                new Date(nowMs - 7 * 86_400_000).toISOString(),
                new Date(nowMs + 86_400_000).toISOString(),
              ];
              const allowedQuery = await rolePage.request.post(
                `${apiUrl}/couchbase/query-config`,
                {
                  data: {
                    config: {
                      connection: createdConnectionId,
                      source: createdSourceId,
                      displayType: 'search',
                      select: 'Timestamp, ServiceName, Body',
                      from: {
                        databaseName: 'default',
                        tableName: 'e2e_otel_logs',
                      },
                      timestampValueExpression: 'Timestamp',
                      where: '',
                      whereLanguage: 'lucene',
                      dateRange,
                      limit: { limit: 25 },
                    },
                  },
                },
              );
              expect(allowedQuery.status()).toBe(200);
              const queryRows = parseNdjsonRows<{ ServiceName: string }>(
                await allowedQuery.text(),
              );
              expect(queryRows.length).toBeGreaterThan(0);
              for (const r of queryRows) {
                expect(r.ServiceName).toBe('frontend');
              }

              const ungrantedQuery = await rolePage.request.post(
                `${apiUrl}/couchbase/query-config`,
                {
                  data: {
                    config: {
                      connection: createdConnectionId,
                      source: createdSourceId,
                      displayType: 'search',
                      select: 'Timestamp, ResourceAttributes',
                      from: {
                        databaseName: 'default',
                        tableName: 'e2e_otel_logs',
                      },
                      timestampValueExpression: 'Timestamp',
                      where: '',
                      whereLanguage: 'lucene',
                      dateRange,
                      limit: { limit: 5 },
                    },
                  },
                },
              );
              expect(ungrantedQuery.status()).toBe(403);

              const exportDenied = await rolePage.request.post(
                `${apiUrl}/reports`,
                {
                  data: {
                    type: 'csv',
                    sourceObject: {
                      kind: 'search',
                      sourceId: createdSourceId,
                      select: 'Timestamp, Body',
                      where: '',
                      whereLanguage: 'lucene',
                      orderBy: '',
                      filters: [],
                      dateRange,
                    },
                  },
                },
              );
              expect(exportDenied.status()).toBe(403);
            },
          );
        });

        await test.step('Verify custom data-writer-only role allows Upload & Data API writes while denying Search/Dashboards/Alerts/Security', async () => {
          await withLoggedInRoleUser(
            browser,
            apiUrl,
            env.personas.writer.email,
            password,
            async rolePage => {
              const uploads = new FileUploadPage(rolePage);
              const nav = new MultiTeamPage(rolePage);

              await uploads.goto();
              await expect(uploads.accessDeniedAlert).toBeHidden();
              await expect(nav.navUploadLink).toBeVisible();
              await expect(nav.navSearchLink).toBeHidden();
              await expect(nav.navDashboardsLink).toBeHidden();
              await expect(nav.navAlertsLink).toBeHidden();

              const meRes = await rolePage.request.get(`${apiUrl}/me`);
              expect(meRes.ok()).toBe(true);
              const writerAccessKey: string = (await meRes.json()).accessKey;

              const docWriteRes = await rolePage.request.post(
                `${apiUrl}/api/v2/data/${sourceAlias}/_doc`,
                {
                  headers: { Authorization: `Bearer ${writerAccessKey}` },
                  data: {
                    Timestamp: new Date().toISOString(),
                    ServiceName: 'writer-svc',
                    SeverityText: 'INFO',
                    Body: `writer-only-e2e-${ts}`,
                  },
                },
              );
              expect(docWriteRes.status()).toBe(201);

              expect(
                (await rolePage.request.get(`${apiUrl}/dashboards`)).status(),
              ).toBe(403);
              expect(
                (await rolePage.request.get(`${apiUrl}/alerts`)).status(),
              ).toBe(403);
              expect(
                (
                  await rolePage.request.get(`${apiUrl}/security/roles`)
                ).status(),
              ).toBe(403);
            },
          );
        });
      } finally {
        await cleanupMultiTeamArtifacts(page, apiUrl, {
          teamId: createdTeamId,
          teamName,
          userIds: createdUserIds,
          roleIds: createdRoleIds,
        });
      }
    });
  },
);
