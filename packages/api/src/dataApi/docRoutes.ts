import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import {
  DataApiError,
  parseConcurrencyQueryParams,
} from '@couchbase-traces/common-utils/dist/dataApi';
import type { NextFunction, Request, Response, Router } from 'express';

import { recordAuditFromRequest } from '@/rbac/audit';

import { requireEffectivePrivileges } from './auth';
import type { ConcurrencyGuard } from './kvGuards';
import {
  createDocInCollection,
  deleteDocInCollection,
  indexDocInCollection,
} from './kvOperations';
import { getSingleDocumentOp } from './kvRead';
import { updateDocInCollection } from './kvUpdate';
import { parseSourceProjectionQuery, sendDataApiJson } from './responseHelpers';
import {
  leaseSourceCollection,
  refreshKeyspaceIfRequested,
  resolveSingleTargetSource,
  resolveTargetSources,
} from './targetResolver';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

function assertJsonObjectBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new DataApiError({
      status: 400,
      type: 'mapper_parsing_exception',
      reason: 'failed to parse document body; expected a JSON object',
    });
  }
  return body;
}

function parseQueryGuard(query: Record<string, unknown>): ConcurrencyGuard {
  const cc = parseConcurrencyQueryParams(query);
  return {
    ifSeqNo: cc.seqNo,
    ifPrimaryTerm: cc.primaryTerm,
    expectedVersion: cc.expectedVersion,
  };
}

export function registerSingleDocumentRoutes(router: Router): void {
  const makeCreateHandler = (useParamId: boolean) =>
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const rawDoc = assertJsonObjectBody(req.body);
      const target = await resolveSingleTargetSource({
        teamId: String(req.user!.team),
        eff,
        target: req.params.target!,
        op: 'createDoc',
      });
      const { lease, collection } = await leaseSourceCollection(target.source);
      try {
        const out = await createDocInCollection({
          collection,
          target,
          id: useParamId ? req.params.id! : undefined,
          rawDoc,
        });
        await refreshKeyspaceIfRequested(target.source, req.query.refresh);
        sendDataApiJson(req, res, out.status, out.body);
      } finally {
        lease.release();
      }
    });

  router.post('/:target/_doc', makeCreateHandler(false));
  const handleCreateWithId = makeCreateHandler(true);
  router.put('/:target/_create/:id', handleCreateWithId);
  router.post('/:target/_create/:id', handleCreateWithId);

  const handleIndexWithId = asyncHandler(async (req, res) => {
    const eff = requireEffectivePrivileges(req);
    const rawDoc = assertJsonObjectBody(req.body);
    const opType = req.query.op_type ? String(req.query.op_type) : 'index';
    if (opType !== 'index' && opType !== 'create') {
      throw new DataApiError({
        status: 400,
        type: 'illegal_argument_exception',
        reason: `Invalid op_type [${opType}]; expected index or create`,
      });
    }
    const guard = parseQueryGuard(req.query);
    const target = await resolveSingleTargetSource({
      teamId: String(req.user!.team),
      eff,
      target: req.params.target!,
      op: opType === 'create' ? 'createDoc' : 'write',
    });
    const { lease, collection } = await leaseSourceCollection(target.source);
    try {
      const out =
        opType === 'create'
          ? await createDocInCollection({
              collection,
              target,
              id: req.params.id!,
              rawDoc,
            })
          : await indexDocInCollection({
              collection,
              target,
              id: req.params.id!,
              rawDoc,
              guard,
            });
      await refreshKeyspaceIfRequested(target.source, req.query.refresh);
      sendDataApiJson(req, res, out.status, out.body);
    } finally {
      lease.release();
    }
  });
  router.put('/:target/_doc/:id', handleIndexWithId);
  router.post('/:target/_doc/:id', handleIndexWithId);

  const readDocForRequest = async (req: Request) => {
    const eff = requireEffectivePrivileges(req);
    const target = await resolveSingleTargetSource({
      teamId: String(req.user!.team),
      eff,
      target: req.params.target!,
      op: 'read',
    });
    const out = await getSingleDocumentOp({
      target,
      id: req.params.id!,
      projection: parseSourceProjectionQuery(req.query),
    });
    return { target, out };
  };

  router.get(
    '/:target/_doc/:id',
    asyncHandler(async (req, res) => {
      const { out } = await readDocForRequest(req);
      if (req.method === 'HEAD') {
        res.status(out.found ? 200 : 404).end();
        return;
      }
      sendDataApiJson(req, res, out.found ? 200 : 404, out.envelope);
    }),
  );

  router.get(
    '/:target/_source/:id',
    asyncHandler(async (req, res) => {
      const { target, out } = await readDocForRequest(req);
      if (!out.found) {
        if (req.method === 'HEAD') {
          res.status(404).end();
          return;
        }
        throw new DataApiError({
          status: 404,
          type: 'document_missing_exception',
          reason: `[${req.params.id}]: document missing`,
          index: target.alias,
          id: req.params.id,
        });
      }
      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }
      sendDataApiJson(req, res, 200, out.projectedSource ?? {});
    }),
  );

  router.post(
    '/:target/_update/:id',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const bodyObj = assertJsonObjectBody(req.body);
      const guard = parseQueryGuard(req.query);
      const retryRaw = req.query.retry_on_conflict;
      const retryOnConflict =
        retryRaw !== undefined ? Math.max(0, Number(retryRaw) || 0) : 0;
      const target = await resolveSingleTargetSource({
        teamId: String(req.user!.team),
        eff,
        target: req.params.target!,
        op: 'write',
      });
      const { lease, collection } = await leaseSourceCollection(target.source);
      try {
        const out = await updateDocInCollection({
          collection,
          target,
          eff,
          id: req.params.id!,
          body: bodyObj,
          guard,
          retryOnConflict,
        });
        if (out.body.result === 'deleted') {
          await recordAuditFromRequest(req, {
            action: 'data_api.document.delete',
            targetType: 'document',
            targetId: `${target.alias}/${req.params.id}`,
            details: { via: 'script_update' },
          });
        }
        await refreshKeyspaceIfRequested(target.source, req.query.refresh);
        sendDataApiJson(req, res, out.status, out.body);
      } finally {
        lease.release();
      }
    }),
  );

  router.delete(
    '/:target/_doc/:id',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      const guard = parseQueryGuard(req.query);
      const target = await resolveSingleTargetSource({
        teamId: String(req.user!.team),
        eff,
        target: req.params.target!,
        op: 'delete',
      });
      const { lease, collection } = await leaseSourceCollection(target.source);
      try {
        const out = await deleteDocInCollection({
          collection,
          target,
          id: req.params.id!,
          guard,
        });
        if (out.body.result === 'deleted') {
          await recordAuditFromRequest(req, {
            action: 'data_api.document.delete',
            targetType: 'document',
            targetId: `${target.alias}/${req.params.id}`,
          });
        }
        await refreshKeyspaceIfRequested(target.source, req.query.refresh);
        sendDataApiJson(req, res, out.status, out.body);
      } finally {
        lease.release();
      }
    }),
  );

  router.head(
    '/:target',
    asyncHandler(async (req, res) => {
      const eff = requireEffectivePrivileges(req);
      await resolveTargetSources({
        teamId: String(req.user!.team),
        eff,
        target: req.params.target!,
        op: 'read',
        allowWildcard: false,
      });
      res.status(200).end();
    }),
  );
}
