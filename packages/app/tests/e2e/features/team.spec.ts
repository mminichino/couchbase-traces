// seed: packages/app/tests/e2e/features/dashboard.spec.ts

import { DashboardsListPage } from '../page-objects/DashboardsListPage';
import {
  cleanupMultiTeamArtifacts,
  getE2ETestPassword,
  MultiTeamPage,
} from '../page-objects/MultiTeamPage';
import { TeamPage } from '../page-objects/TeamPage';
import { getApiUrl } from '../utils/api-helpers';
import { expect, test } from '../utils/base-test';

test.describe('Team Settings Page', { tag: ['@team', '@full-stack'] }, () => {
  let teamPage: TeamPage;

  test.beforeEach(async ({ page }) => {
    teamPage = new TeamPage(page);
    await teamPage.goto();
  });

  test('should load team page tabs and show all sections', async () => {
    await test.step('Verify page container is visible', async () => {
      await expect(teamPage.container).toBeVisible();
    });

    await test.step('Verify team settings tabs are visible', async () => {
      await expect(teamPage.dataTab).toBeVisible();
      await expect(teamPage.teamTab).toBeVisible();
      await expect(teamPage.apiAndAgentsTab).toBeVisible();
      await expect(teamPage.integrationsTab).toBeVisible();
      await expect(teamPage.advancedTab).toBeVisible();
    });

    await test.step('Verify data tab sections are visible', async () => {
      await teamPage.openDataTab();
      await expect(teamPage.sources).toBeVisible();
      await expect(teamPage.connections).toBeVisible();
    });

    await test.step('Verify data tab headings exist', async () => {
      await expect(
        teamPage.sources.getByText('Sources', { exact: true }),
      ).toBeVisible();
      await expect(
        teamPage.connections.getByText('Connections', { exact: true }),
      ).toBeVisible();
    });

    await test.step('Verify team name is in header', async () => {
      await expect(teamPage.teamNameValue).toBeVisible();
      await expect(teamPage.teamNameEditButton).toBeVisible();
    });

    await test.step('Verify members tab sections are visible', async () => {
      await teamPage.openTeamTab();
      await expect(teamPage.members).toBeVisible();
    });

    await test.step('Verify members tab heading exists', async () => {
      await expect(
        teamPage.members.getByText('Team Members', { exact: true }).first(),
      ).toBeVisible();
    });

    await test.step('Verify access tab content when available', async () => {
      if (await teamPage.hasAccessTab()) {
        await expect(teamPage.accessTab).toBeVisible();
        await teamPage.openAccessTab();
        await expect(teamPage.securityPolicies).toBeVisible();
      }
    });

    await test.step('Verify API & Agents tab sections are visible', async () => {
      await teamPage.openApiAndAgentsTab();
      await expect(teamPage.apiKeys).toBeVisible();
      await expect(teamPage.mcpServer).toBeVisible();
    });

    await test.step('Verify API & Agents tab headings exist', async () => {
      await expect(
        teamPage.apiKeys.getByText('API keys', { exact: true }),
      ).toBeVisible();
      await expect(
        teamPage.mcpServer.getByText('Connect your AI Agents', { exact: true }),
      ).toBeVisible();
    });

    await test.step('Verify integrations tab sections are visible', async () => {
      await teamPage.openIntegrationsTab();
      await expect(teamPage.integrations).toBeVisible();
    });

    await test.step('Verify integrations tab heading exists', async () => {
      await expect(
        teamPage.integrations.getByText('Integrations', { exact: true }),
      ).toBeVisible();
    });

    await test.step('Verify advanced tab content is visible', async () => {
      await teamPage.openAdvancedTab();
      await expect(teamPage.querySettings).toBeVisible();
    });
  });

  // Both tests rename the one shared team. In parallel, one's rename shows up
  // in the other's reads, so they run in order on one worker.
  test.describe('team name', () => {
    test.describe.configure({ mode: 'serial' });

    test('should change team name', async () => {
      test.setTimeout(90000);
      let originalName: string;

      await test.step('Read current team name', async () => {
        const text = await teamPage.getTeamNameText();
        originalName = (text ?? '').trim();
      });

      await test.step('Start editing and verify edit controls', async () => {
        await teamPage.startEditingTeamName();
        await expect(teamPage.teamNameSave).toBeVisible();
        await expect(teamPage.teamNameCancel).toBeVisible();
      });

      const newName = `E2E Team ${Date.now()}`;

      await test.step('Fill and save new team name', async () => {
        await teamPage.fillTeamName(newName);
        await teamPage.saveTeamName();
      });

      await test.step('Verify success notification and new name', async () => {
        await expect(
          teamPage.page.getByText('Updated team name'),
        ).toBeVisible();
        await expect(teamPage.teamNameValue).toHaveText(newName);
      });

      await test.step('Restore original team name', async () => {
        await teamPage.changeTeamName(originalName!);
        await expect(teamPage.teamNameValue).toHaveText(originalName!);
      });
    });

    test('should cancel team name editing', async () => {
      let originalName: string;

      await test.step('Read current team name', async () => {
        const text = await teamPage.getTeamNameText();
        originalName = (text ?? '').trim();
      });

      await test.step('Start editing and fill new name', async () => {
        await teamPage.startEditingTeamName();
        await teamPage.fillTeamName(`E2E Temp ${Date.now()}`);
      });

      await test.step('Cancel editing', async () => {
        await teamPage.cancelEditingTeamName();
      });

      await test.step('Verify original name is still displayed', async () => {
        await expect(teamPage.teamNameValue).toHaveText(originalName!);
        await expect(teamPage.teamNameSave).toBeHidden();
      });
    });
  });

  test('should display API keys', async () => {
    await test.step('Scroll to API keys section', async () => {
      await teamPage.openApiAndAgentsTab();
      await teamPage.apiKeys.scrollIntoViewIfNeeded();
    });

    await test.step('Verify API key labels are visible', async () => {
      await expect(
        teamPage.apiKeys.getByText('Ingestion API key'),
      ).toBeVisible();
      await expect(
        teamPage.apiKeys.getByText('Personal API access key'),
      ).toBeVisible();
    });

    await test.step('Verify rotate buttons are visible', async () => {
      await expect(teamPage.rotateButton).toBeVisible();
      await expect(teamPage.rotateAccessKeyTrigger).toBeVisible();
    });
  });

  // Both rotate flows are only opened and cancelled here, never confirmed.
  // Every spec shares one account via a single storageState, and
  // dashboard-external-api-*.spec.ts read the personal access key then fire
  // bearer requests — a confirmed rotation in a parallel worker would 401 them.
  // The confirm path is covered by packages/api me.int.test.ts.
  test('should open and cancel rotate API key modal', async () => {
    await test.step('Open rotate API key modal', async () => {
      await teamPage.openApiAndAgentsTab();
      await teamPage.clickRotateApiKey();
    });

    await test.step('Verify dialog shows irreversible warning', async () => {
      await expect(
        teamPage.confirmDialogBox.getByText(/invalidate your existing API key/),
      ).toBeVisible();
    });

    await test.step('Cancel and verify dialog closes', async () => {
      await teamPage.cancelConfirmDialog();
      await expect(
        teamPage.confirmDialogBox.getByText(/invalidate your existing API key/),
      ).toBeHidden();
    });
  });

  test('should open and cancel rotate personal access key dialog', async () => {
    await test.step('Open rotate personal access key dialog', async () => {
      await teamPage.openApiAndAgentsTab();
      await teamPage.clickRotateAccessKey();
    });

    await test.step('Verify dialog warns about irreversibility and agent configs', async () => {
      await expect(
        teamPage.confirmDialogBox.getByText(/not reversible/),
      ).toBeVisible();
      await expect(
        teamPage.confirmDialogBox.getByText(/MCP \/ AI agent configs/),
      ).toBeVisible();
    });

    await test.step('Cancel and verify dialog closes', async () => {
      await teamPage.cancelConfirmDialog();
      await expect(
        teamPage.confirmDialogBox.getByText(/MCP \/ AI agent configs/),
      ).toBeHidden();
    });
  });

  test('should create and delete a webhook', async () => {
    test.setTimeout(90000);
    const ts = Date.now();
    const webhookName = `E2E Webhook ${ts}`;
    const webhookUrl = `https://example.com/e2e-webhook-${ts}`;

    await test.step('Scroll to integrations and create webhook', async () => {
      await teamPage.openIntegrationsTab();
      await teamPage.integrations.scrollIntoViewIfNeeded();
      await teamPage.createWebhook({
        serviceType: 'Generic',
        name: webhookName,
        url: webhookUrl,
      });
    });

    await test.step('Verify webhook created successfully', async () => {
      await expect(
        teamPage.page.getByText('Webhook created successfully'),
      ).toBeVisible();
      await expect(teamPage.integrations.getByText(webhookName)).toBeVisible();

      // Original URL should NOT be visible (masked for security)
      await expect(teamPage.integrations.getByText(webhookUrl)).toBeHidden();
    });

    await test.step('Delete the webhook', async () => {
      await teamPage.deleteWebhookByName(webhookName);
      await teamPage.confirmDialog();
    });

    await test.step('Verify webhook deleted successfully', async () => {
      await expect(
        teamPage.page.getByText('Webhook deleted successfully'),
      ).toBeVisible();
      await expect(teamPage.integrations.getByText(webhookName)).toBeHidden();
    });
  });

  test('should redact webhook secrets and preserve on edit', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const ts = Date.now();
    const webhookName = `E2E Secret Webhook ${ts}`;
    const webhookUrl = `https://example.com/e2e-secret-${ts}`;
    const updatedName = `E2E Secret Renamed ${ts}`;
    const apiUrl = getApiUrl();

    await test.step('Create a Generic webhook with headers via API', async () => {
      const response = await page.request.post(`${apiUrl}/webhooks`, {
        data: {
          name: webhookName,
          service: 'generic',
          url: webhookUrl,
          description: 'E2E test webhook with secrets',
          headers: {
            Authorization: 'Bearer e2e-secret-token',
            'X-Api-Key': 'e2e-api-key-value',
          },
          body: '{"text": "test"}',
        },
      });
      expect(response.ok()).toBeTruthy();
    });

    await test.step('Navigate to integrations tab and verify masked URL', async () => {
      await teamPage.openIntegrationsTab();
      await teamPage.integrations.scrollIntoViewIfNeeded();

      // Webhook name should be visible
      await expect(teamPage.integrations.getByText(webhookName)).toBeVisible();

      // Original URL must NOT appear anywhere (masked for security)
      await expect(teamPage.integrations.getByText(webhookUrl)).toBeHidden();
    });

    await test.step('Edit webhook — verify masked URL in form', async () => {
      await teamPage.editWebhookByName(webhookName);
      await expect(teamPage.webhookUrlInput).toBeVisible();

      // URL input should contain the masked URL, not the original
      await expect(teamPage.webhookUrlInput).toHaveValue(/\*{4}/);
      await expect(teamPage.webhookUrlInput).not.toHaveValue(webhookUrl);
    });

    await test.step('Update only the name and save', async () => {
      await teamPage.webhookNameInput.clear();
      await teamPage.webhookNameInput.fill(updatedName);
      await teamPage.submitWebhookForm();
    });

    await test.step('Verify update succeeded', async () => {
      await expect(
        teamPage.page.getByText('Webhook updated successfully'),
      ).toBeVisible();
      await expect(teamPage.integrations.getByText(updatedName)).toBeVisible();
    });

    await test.step('Verify stored URL was preserved via API', async () => {
      const response = await page.request.get(
        `${apiUrl}/webhooks?service=generic`,
      );
      expect(response.ok()).toBeTruthy();
      const body = await response.json();
      const webhook = body.data.find(
        (w: { name: string }) => w.name === updatedName,
      );
      expect(webhook).toBeDefined();

      // API response should have masked URL
      expect(webhook.url).toContain('****');
      expect(webhook.url).not.toBe(webhookUrl);

      // API response should have redacted header values but preserved keys
      expect(webhook.headers).toBeDefined();
      expect(Object.keys(webhook.headers)).toContain('Authorization');
      expect(Object.keys(webhook.headers)).toContain('X-Api-Key');
      expect(webhook.headers.Authorization).toBe('****');
      expect(webhook.headers['X-Api-Key']).toBe('****');
    });

    await test.step('Clean up — delete webhook', async () => {
      await teamPage.deleteWebhookByName(updatedName);
      await teamPage.confirmDialog();
      await expect(
        teamPage.page.getByText('Webhook deleted successfully'),
      ).toBeVisible();
    });
  });

  test('should invite a team member and delete the invitation', async () => {
    test.setTimeout(90000);
    const email = `e2e-test-${Date.now()}@example.com`;

    await test.step('Verify current user is displayed', async () => {
      await teamPage.openTeamTab();
      await teamPage.members.scrollIntoViewIfNeeded();
      await expect(teamPage.members.getByText('You')).toBeVisible();
    });

    await test.step('Open invite modal and send invitation', async () => {
      await teamPage.clickInviteMember();
      await expect(
        teamPage.page.getByRole('dialog').getByText('Invite Team Member'),
      ).toBeVisible();
      await teamPage.fillInviteEmail(email);
      await teamPage.submitInvite();
    });

    await test.step('Verify invitation appears with pending badge', async () => {
      const row = teamPage.getInvitationRow(email);
      await expect(row).toBeVisible({ timeout: 10000 });
      await expect(row.getByText(email)).toBeVisible();
      await expect(row.getByText('Pending invite')).toBeVisible();
    });

    await test.step('Delete the invitation', async () => {
      await teamPage.deleteInvitationByEmail(email);
      await teamPage.confirmDeleteMember();
    });

    await test.step('Verify invitation deleted successfully', async () => {
      await expect(
        teamPage.page.getByText('Deleted team invite'),
      ).toBeVisible();
      await expect(teamPage.members.getByText(email)).toBeHidden();
    });
  });

  test('should display connection information', async () => {
    await test.step('Verify connections section is visible', async () => {
      await teamPage.openDataTab();
      await expect(teamPage.connections).toBeVisible();
    });

    await test.step('Verify connection details are visible', async () => {
      // Couchbase connections are configured by connection string, not host.
      await expect(
        teamPage.connections.getByText('Connection string:'),
      ).toBeVisible();
      await expect(teamPage.connections.getByText('Username:')).toBeVisible();
    });
  });

  test('should create a team, invite a user, switch active team, and enforce dashboard and source isolation', async ({
    browser,
    page,
  }) => {
    test.setTimeout(120000);
    const apiUrl = getApiUrl();
    const ts = Date.now();
    const secondTeamName = `E2E Team ${ts}`;
    const adminDashboardName = `E2E Admin Dashboard ${ts}`;
    const inviteeEmail = `e2e-multi-${ts}@example.com`;
    const e2ePassword = getE2ETestPassword();

    // Read current E2E user email and Admin team ID without mutating the shared storageState session.
    const meRes = await page.request.get(`${apiUrl}/me`);
    expect(meRes.ok()).toBe(true);
    const meBody = await meRes.json();
    const adminEmail: string = meBody.email;
    const adminTeamId: string = meBody.team.id;
    const adminTeamName: string = meBody.team.name;

    const adminSourcesRes = await page.request.get(`${apiUrl}/sources`);
    expect(adminSourcesRes.ok()).toBe(true);
    const adminSources: Array<{ name: string }> = await adminSourcesRes.json();
    expect(adminSources.length).toBeGreaterThan(0);

    // Isolated browser context with its own connect.sid so switching activeTeamId
    // never disturbs parallel E2E workers using the shared storageState cookie.
    const adminContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const inviteeContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const adminPage = await adminContext.newPage();
    const inviteePage = await inviteeContext.newPage();

    let createdDashboardId: string | undefined;
    let createdTeamId: string | undefined;
    let teamDeleted = false;

    try {
      await test.step('Sign in isolated admin session and seed an Admin-only dashboard', async () => {
        const loginRes = await adminPage.request.post(
          `${apiUrl}/login/password`,
          {
            data: { email: adminEmail, password: e2ePassword },
            failOnStatusCode: false,
          },
        );
        expect(loginRes.status()).toBeLessThan(400);

        const dashRes = await adminPage.request.post(`${apiUrl}/dashboards`, {
          data: {
            name: adminDashboardName,
            tiles: [],
            tags: ['e2e-isolation'],
          },
        });
        expect(dashRes.ok()).toBe(true);
        createdDashboardId = (await dashRes.json()).id;
      });

      const isoTeamPage = new TeamPage(adminPage);
      const multiTeam = new MultiTeamPage(adminPage);
      const dashboardsList = new DashboardsListPage(adminPage);

      await test.step('Create a second team and verify Admin team delete protection', async () => {
        await isoTeamPage.goto();
        await multiTeam.openTeamsTab();
        await expect(multiTeam.getTeamRow(adminTeamId)).toBeVisible();
        await expect(multiTeam.getDeleteTeamButton(adminTeamId)).toBeHidden();

        await multiTeam.createTeam(secondTeamName);

        const teamsRes = await adminPage.request.get(
          `${apiUrl}/security/teams`,
        );
        expect(teamsRes.ok()).toBe(true);
        const teamsBody = await teamsRes.json();
        const found = teamsBody.data.find(
          (t: { name: string }) => t.name === secondTeamName,
        );
        expect(found).toBeDefined();
        createdTeamId = found.id;

        await expect(multiTeam.getTeamRow(createdTeamId!)).toBeVisible();
        await expect(multiTeam.getTeamNameInput(createdTeamId!)).toHaveValue(
          secondTeamName,
        );
      });

      let invitePath = '';
      await test.step('Invite a second user to the new team', async () => {
        await multiTeam.inviteMemberInTeamModal(createdTeamId!, inviteeEmail);
        await expect(
          adminPage.getByRole('dialog').getByText(inviteeEmail),
        ).toBeVisible();

        const membersRes = await adminPage.request.get(
          `${apiUrl}/security/teams/${createdTeamId}/members`,
        );
        expect(membersRes.ok()).toBe(true);
        const membersBody = await membersRes.json();
        const inv = membersBody.invitations.find(
          (i: { email: string }) => i.email === inviteeEmail,
        );
        expect(inv).toBeDefined();
        const parsedUrl = new URL(inv.url);
        invitePath = `${parsedUrl.pathname}${parsedUrl.search}`;
        await multiTeam.closeActiveModal();
      });

      await test.step('Switch active team in nav and verify dashboard & source isolation', async () => {
        await multiTeam.switchTeamFromNav(createdTeamId!, secondTeamName);

        await dashboardsList.goto();
        await expect(
          dashboardsList.getDashboardCard(adminDashboardName),
        ).toBeHidden();
        await expect(dashboardsList.getEmptyState()).toBeVisible();

        await isoTeamPage.goto();
        await isoTeamPage.openDataTab();
        await expect(
          isoTeamPage.sources.getByText(adminSources[0].name, { exact: true }),
        ).toBeHidden();
      });

      await test.step('Accept invitation as second user and verify scoped membership', async () => {
        await inviteePage.goto(invitePath);
        await expect(
          inviteePage.getByTestId('join-team-heading'),
        ).toContainText(secondTeamName);
        await inviteePage.getByLabel('Password').fill(e2ePassword);
        await inviteePage.locator('[data-test-id="submit"]').click();
        await inviteePage.waitForURL(
          url => !url.pathname.includes('/join-team'),
        );

        const inviteeMulti = new MultiTeamPage(inviteePage);
        await expect(inviteeMulti.activeTeamName).toHaveText(secondTeamName);

        const inviteeDashboards = new DashboardsListPage(inviteePage);
        await inviteeDashboards.goto();
        await expect(
          inviteeDashboards.getDashboardCard(adminDashboardName),
        ).toBeHidden();
      });

      await test.step('Switch back to Admin, verify dashboard returns, and delete second team', async () => {
        await multiTeam.switchTeamFromNav(adminTeamId, adminTeamName);

        await dashboardsList.goto();
        await expect(
          dashboardsList.getDashboardCard(adminDashboardName),
        ).toBeVisible();

        await isoTeamPage.goto();
        await multiTeam.openTeamsTab();
        await multiTeam.deleteTeamByConfirmation(
          createdTeamId!,
          secondTeamName,
        );
        await expect(multiTeam.getTeamRow(createdTeamId!)).toBeHidden();
        teamDeleted = true;
      });
    } finally {
      await cleanupMultiTeamArtifacts(page, apiUrl, {
        dashboardId: createdDashboardId,
        teamId: createdTeamId,
        teamName: secondTeamName,
        teamDeleted,
      });
      await inviteeContext.close();
      await adminContext.close();
    }
  });

  test('should enforce UI gating across built-in roles (superuser, admin, editor, viewer)', async ({
    browser,
    page,
  }) => {
    test.setTimeout(120000);
    const apiUrl = getApiUrl();
    const ts = Date.now();
    const roleTeamName = `E2E Roles Team ${ts}`;
    const e2ePassword = getE2ETestPassword();

    const teamCreateRes = await page.request.post(`${apiUrl}/security/teams`, {
      data: { name: roleTeamName, roleIds: [] },
    });
    expect(teamCreateRes.ok()).toBe(true);
    const createdTeamId: string = (await teamCreateRes.json()).id;

    const createdUserIds: string[] = [];
    const roleUsers = [
      {
        roleId: 'admin',
        email: `e2e-role-admin-${ts}@example.com`,
        name: 'E2E Team Admin',
      },
      {
        roleId: 'editor',
        email: `e2e-role-editor-${ts}@example.com`,
        name: 'E2E Editor',
      },
      {
        roleId: 'viewer',
        email: `e2e-role-viewer-${ts}@example.com`,
        name: 'E2E Viewer',
      },
    ];

    try {
      await test.step('Verify superuser sees Security tab, Data tab, Query Settings tab, and dashboard actions', async () => {
        await expect(teamPage.securityTab).toBeVisible();
        await expect(teamPage.dataTab).toBeVisible();
        await expect(teamPage.advancedTab).toBeVisible();
      });

      await test.step('Create local users for admin, editor, and viewer roles', async () => {
        for (const u of roleUsers) {
          const userRes = await page.request.post(`${apiUrl}/security/users`, {
            data: {
              email: u.email,
              name: u.name,
              password: e2ePassword,
              memberships: [{ teamId: createdTeamId, roleIds: [u.roleId] }],
            },
          });
          expect(userRes.ok()).toBe(true);
          createdUserIds.push((await userRes.json()).id);
        }
      });

      await test.step('Log in as team admin and verify admin UI gating', async () => {
        const ctx = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });
        try {
          const rolePage = await ctx.newPage();
          const loginRes = await rolePage.request.post(
            `${apiUrl}/login/password`,
            {
              data: { email: roleUsers[0].email, password: e2ePassword },
              failOnStatusCode: false,
            },
          );
          expect(loginRes.status()).toBeLessThan(400);

          const dashboards = new DashboardsListPage(rolePage);
          await dashboards.goto();
          await expect(dashboards.newDashboardButton).toBeVisible();
          await expect(dashboards.importDashboardButton).toBeVisible();

          const roleNav = new MultiTeamPage(rolePage);
          await expect(roleNav.navSearchLink).toBeVisible();
          await expect(roleNav.navAlertsLink).toBeVisible();
          await expect(roleNav.navDashboardsLink).toBeVisible();

          const roleTeamPage = new TeamPage(rolePage);
          await roleTeamPage.goto();
          await expect(roleTeamPage.dataTab).toBeVisible();
          await roleTeamPage.openDataTab();
          await expect(roleTeamPage.addConnection).toBeVisible();
          await expect(roleTeamPage.advancedTab).toBeVisible();
          await expect(roleTeamPage.securityTab).toBeHidden();
        } finally {
          await ctx.close();
        }
      });

      await test.step('Log in as editor and verify editor UI gating', async () => {
        const ctx = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });
        try {
          const rolePage = await ctx.newPage();
          const loginRes = await rolePage.request.post(
            `${apiUrl}/login/password`,
            {
              data: { email: roleUsers[1].email, password: e2ePassword },
              failOnStatusCode: false,
            },
          );
          expect(loginRes.status()).toBeLessThan(400);

          const dashboards = new DashboardsListPage(rolePage);
          await dashboards.goto();
          await expect(dashboards.newDashboardButton).toBeVisible();
          await expect(dashboards.importDashboardButton).toBeVisible();

          const roleNav = new MultiTeamPage(rolePage);
          await expect(roleNav.navSearchLink).toBeVisible();
          await expect(roleNav.navAlertsLink).toBeVisible();
          await expect(roleNav.navDashboardsLink).toBeVisible();

          const roleTeamPage = new TeamPage(rolePage);
          await roleTeamPage.goto();
          await expect(roleTeamPage.dataTab).toBeVisible();
          await roleTeamPage.openDataTab();
          await expect(roleTeamPage.addConnection).toBeHidden();
          await expect(roleTeamPage.teamTab).toBeVisible();
          await expect(roleTeamPage.advancedTab).toBeHidden();
          await expect(roleTeamPage.securityTab).toBeHidden();
        } finally {
          await ctx.close();
        }
      });

      await test.step('Log in as viewer and verify viewer read-only UI gating', async () => {
        const ctx = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });
        try {
          const rolePage = await ctx.newPage();
          const loginRes = await rolePage.request.post(
            `${apiUrl}/login/password`,
            {
              data: { email: roleUsers[2].email, password: e2ePassword },
              failOnStatusCode: false,
            },
          );
          expect(loginRes.status()).toBeLessThan(400);

          const dashboards = new DashboardsListPage(rolePage);
          await dashboards.goto();
          await expect(dashboards.newDashboardButton).toBeHidden();
          await expect(dashboards.importDashboardButton).toBeHidden();

          const roleNav = new MultiTeamPage(rolePage);
          await expect(roleNav.navSearchLink).toBeVisible();
          await expect(roleNav.navDashboardsLink).toBeVisible();

          const roleTeamPage = new TeamPage(rolePage);
          await roleTeamPage.goto();
          await expect(roleTeamPage.dataTab).toBeVisible();
          await roleTeamPage.openDataTab();
          await expect(roleTeamPage.addConnection).toBeHidden();
          await expect(roleTeamPage.teamTab).toBeVisible();
          await expect(roleTeamPage.advancedTab).toBeHidden();
          await expect(roleTeamPage.securityTab).toBeHidden();
          await expect(roleTeamPage.teamNameEditButton).toBeHidden();
        } finally {
          await ctx.close();
        }
      });
    } finally {
      await cleanupMultiTeamArtifacts(page, apiUrl, {
        teamId: createdTeamId,
        teamName: roleTeamName,
        userIds: createdUserIds,
      });
    }
  });
});
