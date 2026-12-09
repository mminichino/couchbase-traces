import { shot } from './shot';

shot({
  area: 'alerts',
  name: 'list',
  path: '/alerts',
  ready: page => page.locator('[data-testid^="alert-card-"]'),
});

shot({
  area: 'sessions',
  name: 'list',
  path: '/sessions',
  async setup(page) {
    await page.locator('input[placeholder="Data Source"]').click();
    await page.getByText('E2E Sessions').click();
    await page
      .locator('[data-testid="sessions-search-form"]')
      .getByRole('button', { name: 'Run' })
      .click();
  },
  ready: page => page.locator('[data-testid^="session-card-"]'),
});

shot({
  area: 'administer',
  name: 'team',
  path: '/team',
  ready: page => page.getByTestId('team-page'),
  // Member emails are unique per run.
  mask: ['[data-testid="team-page"] a[href^="mailto:"]'],
});
