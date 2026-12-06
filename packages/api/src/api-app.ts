import './dataLayerSetup';

import compression from 'compression';
import express from 'express';
import session from 'express-session';
import onHeaders from 'on-headers';

import { ssoAuthRouter } from './auth/sso';
import * as config from './config';
import { createDataApiRouter } from './dataApi/router';
import uploadsRouter from './fileUpload/router';
import mcpRouter from './mcp/app';
import { getMetadataStore } from './metadata';
import { MetadataSessionStore } from './metadata/sessionStore';
import {
  isUserAuthenticated,
  isUserOrAccessKeyAuthenticated,
} from './middleware/auth';
import defaultCors from './middleware/cors';
import { csrfSessionGuard } from './middleware/csrf';
import { appErrorHandler } from './middleware/error';
import { attachRoutePrivileges, HTTP_ROUTE_PRIVILEGES } from './rbac';
import { renderSessionRouter } from './reporting/renderSession';
import reportsRouter from './reporting/router';
import { reporterWorkerRouter } from './reporting/workerRouter';
import routers from './routers/api';
import connectionsRouter from './routers/api/connections';
import couchbaseRouter from './routers/api/couchbase';
import couchbaseClusterRouter from './routers/api/couchbaseCluster';
import favoritesRouter from './routers/api/favorites';
import iacRouter from './routers/api/iac';
import pinnedFiltersRouter from './routers/api/pinnedFilters';
import savedSearchRouter from './routers/api/savedSearch';
import sourcesRouter from './routers/api/sources';
import externalRoutersV2 from './routers/external-api/v2';
import { registerAITelemetry } from './utils/aiTelemetry';
import logger, { expressLogger } from './utils/logger';
import passport from './utils/passport';
import { captureProxyBody } from './utils/proxyBody';

registerAITelemetry();

const app: express.Application = express();

const sess: session.SessionOptions & { cookie: session.CookieOptions } = {
  // Use a slot-specific cookie name in dev so multiple worktrees on localhost
  // don't overwrite each other's session cookies.
  ...(config.IS_DEV && process.env.CBT_DEV_SLOT
    ? { name: `connect.sid.${process.env.CBT_DEV_SLOT}` }
    : {}),
  resave: false,
  saveUninitialized: false,
  secret: config.EXPRESS_SESSION_SECRET,
  cookie: {
    secure: false,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 30, // 30 days
  },
  rolling: true,
  store: new MetadataSessionStore(() => getMetadataStore().kv, {
    onTouchError: err => logger.warn({ err }, 'Session touch failed'),
  }),
};

app.set('trust proxy', 1);
if (!config.IS_CI && config.FRONTEND_URL) {
  const feUrl = new URL(config.FRONTEND_URL);
  sess.cookie.domain = feUrl.hostname;
  if (feUrl.protocol === 'https:') {
    sess.cookie.secure = true;
  }
}

const skipForDataApi =
  (mw: express.RequestHandler): express.RequestHandler =>
  (req, res, next) =>
    req.path === '/api/v2/data' || req.path.startsWith('/api/v2/data/')
      ? next()
      : mw(req, res, next);

app.disable('x-powered-by');
app.use(compression());
app.use(
  skipForDataApi(express.json({ limit: '32mb', verify: captureProxyBody })),
);
app.use(
  skipForDataApi(express.text({ limit: '32mb', verify: captureProxyBody })),
);
app.use(
  skipForDataApi(
    express.urlencoded({
      extended: false,
      limit: '32mb',
      verify: captureProxyBody,
    }),
  ),
);
app.use(session(sess));

app.use(passport.initialize());
app.use(passport.session());

if (!config.IS_CI) {
  app.use(expressLogger);
}
// Allows timing data from frontend package
// see: https://github.com/expressjs/cors/issues/102
app.use(function (req, res, next) {
  onHeaders(res, function () {
    const allowOrigin = res.getHeader('Access-Control-Allow-Origin');
    if (allowOrigin) {
      res.setHeader('Timing-Allow-Origin', allowOrigin);
    }
  });
  next();
});
app.use(defaultCors);
app.use(csrfSessionGuard);

// ---------------------------------------------------------------------
// ----------------------- Internal Routers ----------------------------
// ---------------------------------------------------------------------
// PUBLIC ROUTES
app.use('/', routers.rootRouter);
app.use('/auth', ssoAuthRouter);

// SELF-AUTHENTICATED ROUTES (validated via access key or internal worker token)
app.use('/mcp', mcpRouter);
app.use('/internal/reporter', reporterWorkerRouter);
app.use('/reports/render-session', renderSessionRouter);

// PRIVATE ROUTES
app.use('/ai', isUserAuthenticated, routers.aiRouter);
app.use('/alerts', isUserAuthenticated, routers.alertsRouter);
app.use('/dashboards', isUserAuthenticated, routers.dashboardRouter);
app.use('/me', isUserAuthenticated, routers.meRouter);
app.use('/security/teams', isUserAuthenticated, routers.securityTeamsRouter);
app.use('/security/users', isUserAuthenticated, routers.securityUsersRouter);
app.use('/security/roles', isUserAuthenticated, routers.securityRolesRouter);
app.use('/security/sso', isUserAuthenticated, routers.securitySsoRouter);
app.use(
  '/security/audit-logs',
  isUserAuthenticated,
  routers.securityAuditLogsRouter,
);
app.use('/team', isUserAuthenticated, routers.teamRouter);
app.use('/webhooks', isUserAuthenticated, routers.webhooksRouter);
app.use('/connections', isUserAuthenticated, connectionsRouter);
app.use('/sources', isUserAuthenticated, sourcesRouter);
app.use('/saved-search', isUserAuthenticated, savedSearchRouter);
app.use('/favorites', isUserAuthenticated, favoritesRouter);
app.use('/pinned-filters', isUserAuthenticated, pinnedFiltersRouter);
app.use('/couchbase/cluster', isUserAuthenticated, couchbaseClusterRouter);
app.use('/couchbase', isUserAuthenticated, couchbaseRouter);
app.use('/iac', isUserAuthenticated, iacRouter);
app.use('/uploads', isUserOrAccessKeyAuthenticated, uploadsRouter);
app.use('/reports', isUserOrAccessKeyAuthenticated, reportsRouter);
// ---------------------------------------------------------------------

// TODO: Separate external API routers from internal routers
// ---------------------------------------------------------------------
// ----------------------- External Routers ----------------------------
// ---------------------------------------------------------------------
// API v2
// Only initialize Swagger in development or if explicitly enabled
if (
  process.env.NODE_ENV !== 'production' &&
  process.env.ENABLE_SWAGGER === 'true'
) {
  // Will require a refactor to ESM to use import statements
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { setupSwagger } = require('./utils/swagger');
  setupSwagger(app);
  logger.info('Swagger UI setup and available at /api/v2/docs');
}

app.use('/api/v2/data', createDataApiRouter());
app.use('/api/v2', externalRoutersV2);

attachRoutePrivileges(app, HTTP_ROUTE_PRIVILEGES);

// error handling
app.use(appErrorHandler);

export default app;
