import compression from 'compression';
import express, { type Express } from 'express';

import { attachRoutePrivileges, HTTP_ROUTE_PRIVILEGES } from '@/rbac';

import { createDataApiRouter } from './router';

/**
 * Standalone Express application for the dedicated Data API listener
 * (`CBT_DATA_API_PORT`, default `4330`). Mirrors the exact router mounted at
 * `/api/v2/data` on the primary API server.
 */
export function createDataApiApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(compression());
  app.use('/', createDataApiRouter());
  attachRoutePrivileges(app, HTTP_ROUTE_PRIVILEGES, { keyNamespace: 'data:' });
  return app;
}

const dataApiApp = createDataApiApp();
export default dataApiApp;
