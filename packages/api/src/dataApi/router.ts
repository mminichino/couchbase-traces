import './openapiDoc';

import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import express, {
  type NextFunction,
  type Request,
  type Response,
  Router,
} from 'express';

import { recordAuditFromRequest } from '@/rbac/audit';
import rateLimiter, { rateLimiterKeyGenerator } from '@/utils/rateLimiter';

import { authenticateDataApi, requireEffectivePrivileges } from './auth';
import { executeBulkRequest } from './bulkExecutor';
import { executeByQuery } from './byQueryExecutor';
import { getDataApiConfig } from './config';
import { executeCountQuery } from './countExecutor';
import { registerSingleDocumentRoutes } from './docRoutes';
import { executeMultiGet } from './kvRead';
import {
  dataApiErrorHandler,
  parseSourceProjectionQuery,
  sendDataApiJson,
} from './responseHelpers';
import {
  cancelDataTaskById,
  DATA_API_NODE_ID,
  getDataTaskById,
} from './taskHandlers';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

const UNSUPPORTED_GLOBAL_PATTERNS: readonly [RegExp, string][] = [
  [
    /^\/_(?:index_template|template|component_template)(?:\/|$)/,
    'index templates',
  ],
  [/^\/(?:_ilm|_plugins\/_ism)(?:\/|$)/, 'lifecycle policies'],
  [/^\/_aliases(?:\/|$)/, 'aliases API'],
  [/^\/_reindex(?:\/|$)/, '_reindex'],
  [
    /^\/[^/]+\/_(?:mapping|mappings|settings)(?:\/|$)/,
    'mapping and settings changes',
  ],
  [/^\/[^/]+\/_(?:alias|aliases)(?:\/|$)/, 'aliases API'],
];

function rejectUnsupportedDdlMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const path = req.path || '/';
  for (const [rx, feature] of UNSUPPORTED_GLOBAL_PATTERNS) {
    if (rx.test(path)) {
      next(
        new DataApiError({
          status: 400,
          type: 'illegal_argument_exception',
          reason: `${feature} is not supported by Couchbase Traces Data API`,
        }),
      );
      return;
    }
  }
  next();
}

export function createDataApiRouter(): Router {
  const router = Router();
  const cfg = getDataApiConfig();
  const jsonParser = express.json({
    limit: `${Math.max(cfg.maxDocBytes * 2, 2 * 1024 * 1024)}b`,
    type: ['application/json', 'application/*+json'],
  });
  const dataRateLimiter = rateLimiter({
    windowMs: 60 * 1000,
    max: () => getDataApiConfig().rateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: req =>
      req.user?._id ? `user:${req.user._id}` : rateLimiterKeyGenerator(req),
    handler: (req, res) => {
      const err = new DataApiError({
        status: 429,
        type: 'rejected_execution_exception',
        reason: 'Data API rate limit exceeded for principal; retry shortly',
      });
      sendDataApiJson(req, res, 429, err.toEnvelope());
    },
  });

  router.use(authenticateDataApi);
  router.use(dataRateLimiter);
  router.use(rejectUnsupportedDdlMiddleware);

  router.get('/', (req, res) => {
    sendDataApiJson(req, res, 200, {
      name: DATA_API_NODE_ID,
      cluster_name: 'couchbase-traces',
      cluster_uuid: 'cbt-data-api-v1',
      version: {
        number: '7.10.2',
        build_flavor: 'oss',
        build_type: 'docker',
        build_hash: '0000000',
        build_date: '2026-01-01T00:00:00.000000Z',
        build_snapshot: false,
        lucene_version: '9.0.0',
        minimum_wire_compatibility_version: '6.8.0',
        minimum_index_compatibility_version: '6.0.0-beta1',
      },
      tagline: 'You Know, for Search',
    });
  });

  const handleClusterHealth = (req: Request, res: Response) => {
    sendDataApiJson(req, res, 200, {
      cluster_name: 'couchbase-traces',
      status: 'green',
      timed_out: false,
      number_of_nodes: 1,
      number_of_data_nodes: 1,
    });
  };
  router.get('/_cluster/health', handleClusterHealth);
  router.get('/_cluster/health/:target', handleClusterHealth);

  // Bulk NDJSON ingestion (before express.json so raw stream is read)
  const handleBulk = asyncHandler(async (req, res) => {
    const eff = requireEffectivePrivileges(req);
    const out = await executeBulkRequest({
      req,
      teamId: String(req.user!.team),
      eff,
      defaultTarget: req.params.target,
      refresh: req.query.refresh,
    });
    sendDataApiJson(req, res, 200, out);
  });
  router.post('/_bulk', handleBulk);
  router.put('/_bulk', handleBulk);
  router.post('/:target/_bulk', handleBulk);
  router.put('/:target/_bulk', handleBulk);

  router.use(jsonParser);

  router.get(
    '/_tasks/:taskId',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const out = await getDataTaskById({
        teamId: String(req.user!.team),
        userId: String(req.user!._id),
        eff,
        rawTaskId: req.params.taskId!,
      });
      sendDataApiJson(req, res, 200, out);
    }),
  );

  router.post(
    '/_tasks/:taskId/_cancel',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const out = await cancelDataTaskById({
        teamId: String(req.user!.team),
        userId: String(req.user!._id),
        eff,
        rawTaskId: req.params.taskId!,
      });
      sendDataApiJson(req, res, 200, out);
    }),
  );

  const handleMget = asyncHandler(async (req, res) => {
    const eff = requireEffectivePrivileges(req);
    const out = await executeMultiGet({
      teamId: String(req.user!.team),
      eff,
      defaultTarget: req.params.target,
      body: req.body,
      defaultProjection: parseSourceProjectionQuery(req.query),
    });
    sendDataApiJson(req, res, 200, out);
  });
  router.get('/_mget', handleMget);
  router.post('/_mget', handleMget);
  router.get('/:target/_mget', handleMget);
  router.post('/:target/_mget', handleMget);

  const handleCount = asyncHandler(async (req, res) => {
    const eff = requireEffectivePrivileges(req);
    const out = await executeCountQuery({
      teamId: String(req.user!.team),
      eff,
      target: req.params.target,
      body: req.body,
      queryParams: req.query,
    });
    sendDataApiJson(req, res, 200, out);
  });
  router.get('/_count', handleCount);
  router.post('/_count', handleCount);
  router.get('/:target/_count', handleCount);
  router.post('/:target/_count', handleCount);

  router.post(
    '/:target/_delete_by_query',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const out = await executeByQuery({
        mode: 'delete',
        teamId: String(req.user!.team),
        userId: String(req.user!._id),
        eff,
        target: req.params.target!,
        body: req.body,
        queryParams: req.query,
      });
      await recordAuditFromRequest(req, {
        action: 'data_api.delete_by_query',
        targetType: 'source',
        targetId: req.params.target!,
        details: {
          deleted: out.body.deleted ?? 0,
          task: out.body.task ?? null,
        },
      });
      sendDataApiJson(req, res, out.status, out.body);
    }),
  );

  router.post(
    '/:target/_update_by_query',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const out = await executeByQuery({
        mode: 'update',
        teamId: String(req.user!.team),
        userId: String(req.user!._id),
        eff,
        target: req.params.target!,
        body: req.body,
        queryParams: req.query,
      });
      await recordAuditFromRequest(req, {
        action: 'data_api.update_by_query',
        targetType: 'source',
        targetId: req.params.target!,
        details: {
          updated: out.body.updated ?? 0,
          deleted: out.body.deleted ?? 0,
          task: out.body.task ?? null,
        },
      });
      sendDataApiJson(req, res, out.status, out.body);
    }),
  );

  registerSingleDocumentRoutes(router);

  router.use((req, _res, next) => {
    next(
      new DataApiError({
        status: 404,
        type: 'illegal_argument_exception',
        reason: `No handler found for uri [${req.originalUrl}] and method [${req.method}]`,
      }),
    );
  });

  router.use(dataApiErrorHandler);
  return router;
}
