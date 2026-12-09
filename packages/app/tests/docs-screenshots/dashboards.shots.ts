import { shot } from './shot';

shot({
  area: 'dashboards',
  name: 'list',
  path: '/dashboards/list',
  ready: page => page.getByTestId('dashboards-list-page'),
});

shot({
  area: 'dashboards',
  name: 'services',
  path: '/services',
  ready: page => page.locator('.recharts-responsive-container'),
});

shot({
  area: 'dashboards',
  name: 'kubernetes',
  path: '/kubernetes',
  ready: page => page.getByTestId('kubernetes-dashboard-page'),
});

shot({
  area: 'charts',
  name: 'explorer',
  path: '/chart',
  ready: page => page.locator('.recharts-responsive-container'),
});
