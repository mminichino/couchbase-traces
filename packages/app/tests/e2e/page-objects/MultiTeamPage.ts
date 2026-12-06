import { expect, Locator, Page } from '@playwright/test';

export class MultiTeamPage {
  readonly page: Page;
  readonly securityTabButton: Locator;
  readonly teamsTabButton: Locator;
  readonly teamsSection: Locator;
  readonly addTeamButton: Locator;
  readonly createTeamNameInput: Locator;
  readonly createTeamSubmitButton: Locator;
  readonly confirmDeleteTeamInput: Locator;
  readonly confirmDeleteTeamButton: Locator;
  readonly modalInviteEmailInput: Locator;
  readonly modalSendInviteButton: Locator;
  readonly teamSwitcherTrigger: Locator;
  readonly activeTeamName: Locator;
  readonly teamSwitcherMenu: Locator;
  readonly navSearchLink: Locator;
  readonly navSavedSearchesLink: Locator;
  readonly navAlertsLink: Locator;
  readonly navDashboardsLink: Locator;
  readonly navUploadLink: Locator;
  readonly navTeamSettingsLink: Locator;

  constructor(page: Page) {
    this.page = page;
    this.securityTabButton = page.getByRole('tab', {
      name: 'Security',
      exact: true,
    });
    this.teamsTabButton = page.getByRole('tab', { name: 'Teams', exact: true });
    this.teamsSection = page.getByTestId('teams-management-section');
    this.addTeamButton = page.getByTestId('add-team-button');
    this.createTeamNameInput = page.getByTestId('create-team-name-input');
    this.createTeamSubmitButton = page.getByTestId('create-team-submit-button');
    this.confirmDeleteTeamInput = page.getByTestId('confirm-delete-team-input');
    this.confirmDeleteTeamButton = page.getByTestId(
      'confirm-delete-team-button',
    );
    this.modalInviteEmailInput = page.getByTestId(
      'team-modal-invite-email-input',
    );
    this.modalSendInviteButton = page.getByTestId(
      'team-modal-send-invite-button',
    );
    this.teamSwitcherTrigger = page.getByTestId('team-switcher-trigger');
    this.activeTeamName = page.getByTestId('active-team-name');
    this.teamSwitcherMenu = page.getByTestId('team-switcher-menu');
    this.navSearchLink = page.getByTestId('nav-link-search');
    this.navSavedSearchesLink = page.getByTestId('nav-link-search-list');
    this.navAlertsLink = page.getByTestId('nav-link-alerts');
    this.navDashboardsLink = page.getByTestId('nav-link-dashboards-list');
    this.navUploadLink = page.getByTestId('nav-link-upload');
    this.navTeamSettingsLink = page.getByTestId('nav-link-team');
  }

  async openTeamsTab() {
    await this.securityTabButton.click();
    await this.teamsTabButton.click();
    await expect(this.teamsSection).toBeVisible();
  }

  async createTeam(name: string) {
    await this.addTeamButton.click();
    await expect(this.createTeamNameInput).toBeVisible();
    await this.createTeamNameInput.fill(name);
    await this.createTeamSubmitButton.click();
    await expect(this.createTeamNameInput).toBeHidden();
  }

  getTeamRow(teamId: string): Locator {
    return this.page.getByTestId(`team-row-${teamId}`);
  }

  getTeamNameInput(teamId: string): Locator {
    return this.page.getByTestId(`team-inline-name-${teamId}`);
  }

  getDeleteTeamButton(teamId: string): Locator {
    return this.page.getByTestId(`delete-team-${teamId}`);
  }

  async switchTeamFromNav(teamId: string, expectedName: string) {
    await this.teamSwitcherTrigger.click();
    await expect(this.teamSwitcherMenu).toBeVisible();
    await this.page.getByTestId(`team-switcher-option-${teamId}`).click();
    await expect(this.activeTeamName).toHaveText(expectedName);
  }

  async inviteMemberInTeamModal(teamId: string, email: string) {
    await this.page.getByTestId(`manage-team-members-${teamId}`).click();
    await expect(this.modalInviteEmailInput).toBeVisible();
    await this.modalInviteEmailInput.fill(email);
    await this.modalSendInviteButton.click();
  }

  async closeActiveModal() {
    await this.page.keyboard.press('Escape');
  }

  async deleteTeamByConfirmation(teamId: string, teamName: string) {
    await this.getDeleteTeamButton(teamId).click();
    await expect(this.confirmDeleteTeamInput).toBeVisible();
    await this.confirmDeleteTeamInput.fill(teamName);
    await this.confirmDeleteTeamButton.click();
  }
}

export function getE2ETestPassword(): string {
  return process.env.E2E_TEST_USER_PASSWORD || 'TestPassword123!';
}

export async function cleanupMultiTeamArtifacts(
  page: Page,
  apiUrl: string,
  ids: {
    dashboardId?: string;
    teamId?: string;
    teamName?: string;
    teamDeleted?: boolean;
    userIds?: string[];
    roleIds?: string[];
  },
) {
  if (ids.dashboardId) {
    await page.request
      .delete(`${apiUrl}/dashboards/${ids.dashboardId}`)
      .catch(() => {});
  }
  if (ids.userIds) {
    for (const userId of ids.userIds) {
      await page.request
        .delete(`${apiUrl}/security/users/${userId}`)
        .catch(() => {});
    }
  }
  if (ids.roleIds) {
    for (const roleId of ids.roleIds) {
      await page.request
        .delete(`${apiUrl}/security/roles/${roleId}`)
        .catch(() => {});
    }
  }
  if (ids.teamDeleted) {
    return;
  }
  let targetTeamId = ids.teamId;
  if (!targetTeamId && ids.teamName) {
    const res = await page.request
      .get(`${apiUrl}/security/teams`)
      .catch(() => null);
    if (res?.ok()) {
      const body = await res.json();
      const match = body.data?.find(
        (t: { name: string }) => t.name === ids.teamName,
      );
      targetTeamId = match?.id;
    }
  }
  if (targetTeamId) {
    await page.request
      .delete(`${apiUrl}/security/teams/${targetTeamId}`)
      .catch(() => {});
  }
}
