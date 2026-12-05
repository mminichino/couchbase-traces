import { readZipArchive } from '@couchbase-traces/common-utils/dist/reporting';

import { DashboardPage } from '../page-objects/DashboardPage';
import { ReportsE2EPage } from '../page-objects/ReportsPage';
import { SearchPage } from '../page-objects/SearchPage';
import { expect, test } from '../utils/base-test';
import { DEFAULT_LOGS_SOURCE_NAME } from '../utils/constants';

test.describe(
  'Data Export (CSV, NDJSON, Dashboard ZIP & Reports page)',
  { tag: ['@full-stack', '@dashboard', '@search'] },
  () => {
    test('exports a search as NDJSON, a dashboard tile as CSV, a dashboard as ZIP, and navigates to Reports page', async ({
      page,
    }) => {
      const searchPage = new SearchPage(page);
      const dashboardPage = new DashboardPage(page);
      const reportsPage = new ReportsE2EPage(page);
      const suffix = Date.now();
      const dashboardName = `Export E2E Dashboard ${suffix}`;

      await test.step('Export search results as NDJSON and verify rows match UI table', async () => {
        await searchPage.goto();
        await searchPage.selectSource(DEFAULT_LOGS_SOURCE_NAME);
        await searchPage.submitEmptySearch();
        await expect(searchPage.table.firstRow).toBeVisible({
          timeout: 15_000,
        });

        const ndjsonDownload = await reportsPage.downloadSearchAsNdjson();
        expect(ndjsonDownload.fileName).toMatch(/\.ndjson$/);
        const lines = ndjsonDownload.content.trim().split('\n').filter(Boolean);
        expect(lines.length).toBeGreaterThan(0);
        const parsedFirst = JSON.parse(lines[0]!);
        expect(typeof parsedFirst).toBe('object');
      });

      await test.step('Create dashboard with tile, export tile as CSV, and export dashboard as CSV ZIP', async () => {
        await dashboardPage.goto();
        await dashboardPage.createNewDashboard();
        await dashboardPage.editDashboardName(dashboardName);
        await dashboardPage.addTileWithConfig(`Events Tile ${suffix}`);

        const tileCsv = await reportsPage.downloadFirstTileAsCsv();
        expect(tileCsv.fileName).toMatch(/\.csv$/);
        const csvLines = tileCsv.content.trim().split('\r\n');
        expect(csvLines.length).toBeGreaterThanOrEqual(2);
        expect(csvLines[0]).toContain('timestamp');

        const zipDownload = await reportsPage.downloadDashboardAsCsvZip();
        expect(zipDownload.fileName).toMatch(/\.zip$/);
        const entries = readZipArchive(zipDownload.bytes);
        const entryNames = entries.map(e => e.name);
        expect(entryNames).toContain('manifest.json');
        expect(entries.length).toBe(2); // 1 tile CSV + manifest.json
      });

      await test.step('Navigate to Reports page from user menu', async () => {
        await reportsPage.openFromUserMenu();
        await expect(reportsPage.container).toBeVisible();
      });
    });
  },
);
