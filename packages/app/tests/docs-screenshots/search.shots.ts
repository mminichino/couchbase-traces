import { SearchPage } from '../e2e/page-objects/SearchPage';

import { shot } from './shot';

const resultsTable = '[data-testid="search-results-table"]';

shot({
  area: 'search',
  name: 'results',
  path: '/search',
  ready: page => page.locator('[data-testid^="table-row-"]'),
});

shot({
  area: 'search',
  name: 'row-detail',
  path: '/search',
  async setup(page) {
    const search = new SearchPage(page);
    await search.table.waitForRowsToPopulate();
    await search.table.clickFirstRow();
  },
  ready: page => page.getByTestId('row-side-panel'),
});

shot({
  area: 'search',
  name: 'results-table',
  path: '/search',
  ready: page => page.locator('[data-testid^="table-row-"]'),
  target: page => page.locator(resultsTable),
});

shot({
  area: 'search',
  name: 'event-patterns',
  path: '/search',
  async setup(page) {
    const search = new SearchPage(page);
    await search.table.waitForRowsToPopulate();
    await search.switchToEventPatterns();
  },
  ready: page => page.locator('[data-testid^="table-row-"]'),
});
