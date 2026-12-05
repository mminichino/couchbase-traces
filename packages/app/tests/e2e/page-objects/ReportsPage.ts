import fs from 'node:fs/promises';
import { expect, Locator, Page } from '@playwright/test';

export class ReportsE2EPage {
  readonly page: Page;
  readonly container: Locator;
  readonly userMenuTrigger: Locator;
  readonly reportsMenuItem: Locator;
  readonly searchExportButton: Locator;
  readonly searchExportNdjsonItem: Locator;
  readonly searchExportCsvItem: Locator;
  readonly dashboardMenuButton: Locator;
  readonly exportDashboardCsvZipItem: Locator;

  constructor(page: Page) {
    this.page = page;
    this.container = page.getByTestId('reports-page');
    this.userMenuTrigger = page.getByTestId('user-menu-trigger');
    this.reportsMenuItem = page.getByTestId('reports-menu-item');
    this.searchExportButton = page.getByTestId('search-export-button');
    this.searchExportNdjsonItem = page.getByTestId('search-export-ndjson-item');
    this.searchExportCsvItem = page.getByTestId('search-export-csv-item');
    this.dashboardMenuButton = page.getByTestId('dashboard-menu-button');
    this.exportDashboardCsvZipItem = page.getByTestId(
      'export-dashboard-csv-zip-menu-item',
    );
  }

  async openFromUserMenu() {
    await this.userMenuTrigger.click();
    await expect(this.reportsMenuItem).toBeVisible();
    await this.reportsMenuItem.click();
    await expect(this.container).toBeVisible();
  }

  async downloadSearchAsNdjson(): Promise<{
    fileName: string;
    content: string;
  }> {
    await expect(this.searchExportButton).toBeVisible();
    await this.searchExportButton.click();
    const downloadPromise = this.page.waitForEvent('download');
    await this.searchExportNdjsonItem.click();
    const download = await downloadPromise;
    const filePath = await download.path();
    const content = filePath ? await fs.readFile(filePath, 'utf8') : '';
    return {
      fileName: download.suggestedFilename(),
      content,
    };
  }

  async downloadFirstTileAsCsv(): Promise<{
    fileName: string;
    content: string;
  }> {
    const firstTile = this.page
      .locator('[data-testid^="dashboard-tile-"]')
      .first();
    await firstTile.hover();
    const actionsBtn = firstTile
      .locator('[data-testid^="tile-actions-button-"]')
      .first();
    await actionsBtn.click();
    const exportCsvBtn = this.page
      .locator('[data-testid^="tile-export-csv-button-"]')
      .first();
    await expect(exportCsvBtn).toBeVisible();
    const downloadPromise = this.page.waitForEvent('download');
    await exportCsvBtn.click();
    const download = await downloadPromise;
    const filePath = await download.path();
    const content = filePath ? await fs.readFile(filePath, 'utf8') : '';
    return {
      fileName: download.suggestedFilename(),
      content,
    };
  }

  async downloadDashboardAsCsvZip(): Promise<{
    fileName: string;
    bytes: Buffer;
  }> {
    await this.dashboardMenuButton.click();
    await expect(this.exportDashboardCsvZipItem).toBeVisible();
    const downloadPromise = this.page.waitForEvent('download');
    await this.exportDashboardCsvZipItem.click();
    const download = await downloadPromise;
    const filePath = await download.path();
    const bytes = filePath ? await fs.readFile(filePath) : Buffer.alloc(0);
    return {
      fileName: download.suggestedFilename(),
      bytes,
    };
  }
}
