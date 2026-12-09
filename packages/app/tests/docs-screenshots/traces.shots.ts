import type { Page } from '@playwright/test';

import { SearchPage } from '../e2e/page-objects/SearchPage';
import { expect } from '../e2e/utils/base-test';
import { DEFAULT_TRACES_SOURCE_NAME } from '../e2e/utils/constants';

import { shot } from './shot';

async function openTraceSource(page: Page): Promise<SearchPage> {
  const search = new SearchPage(page);
  await page.waitForLoadState('networkidle');
  await page.getByTestId('source-selector').click();
  await page
    .getByRole('option', { name: DEFAULT_TRACES_SOURCE_NAME, exact: true })
    .click();
  // Rows from the previous source stay on screen until the trace query
  // returns, so rerun the search and wait for columns only spans have.
  await page.waitForLoadState('networkidle');
  await search.submitButton.click();
  await expect(page.getByTestId('search-results-table')).toContainText(
    /SpanName|Duration|StatusCode/,
  );
  await search.table.waitForRowsToPopulate();
  return search;
}

shot({
  area: 'traces',
  name: 'span-search',
  path: '/search',
  setup: async page => {
    await openTraceSource(page);
  },
  ready: page => page.locator('[data-testid^="table-row-"]'),
});

shot({
  area: 'traces',
  name: 'waterfall',
  path: '/search',
  async setup(page) {
    const search = await openTraceSource(page);
    // Pick a backend span: browser spans have no duration and a bare waterfall.
    await page
      .locator('[data-testid^="table-row-"]')
      .filter({ hasText: 'http.request' })
      .first()
      .click();
    await search.sidePanel.clickTab('trace');
    await page
      .getByText('Loading Traces...')
      .waitFor({ state: 'hidden', timeout: 30_000 });
  },
  ready: page => page.getByTestId('side-panel-tab-trace'),
});

shot({
  area: 'traces',
  name: 'service-map',
  path: '/service-map',
  ready: page => page.getByTestId('service-map-sampling-slider'),
});
