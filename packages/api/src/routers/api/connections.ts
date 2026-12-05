import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { keyspaceList } from '@couchbase-traces/common-utils/dist/couchbase/metadataSql';
import {
  clusterCache,
  CouchbaseNodeClient,
} from '@couchbase-traces/common-utils/dist/couchbase/node';
import type { Keyspace } from '@couchbase-traces/common-utils/dist/couchbase/types';
import {
  ConnectionSchema,
  ConnectionSchemaNoId,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import {
  buildCouchbaseConnectionUpdate,
  createConnection,
  deleteConnection,
  getConnectionById,
  getConnectionsByTeam,
  updateConnection,
} from '@/controllers/connection';
import { getSources } from '@/controllers/sources';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import {
  evaluateCredentialScopeWarning,
  executeAuthorizedMetadataOp,
  resolveRequestEffectivePrivileges,
  withInternalMetadataBypass,
} from '@/rbac';
import {
  loadTeamConnection,
  reqAuthContext,
  resolveReqPrivileges,
  sendCouchbaseError,
} from '@/routers/api/couchbaseStream';
import logger from '@/utils/logger';
import { rejectPromqlBody } from '@/utils/rejectPromql';
import { idSchema } from '@/utils/zod';

const router = express.Router();

function connectionForClient(
  doc: Awaited<ReturnType<typeof getConnectionsByTeam>>[number],
) {
  const json: Record<string, unknown> = { ...doc };
  const {
    password: _password,
    tlsCaCertificate: _tls,
    monitorPassword: _monitorPassword,
    ...rest
  } = json;
  return rest;
}

async function invalidateCouchbaseCluster(connectionId: string) {
  try {
    await clusterCache.invalidate(connectionId);
  } catch (e) {
    logger.warn({ connectionId, err: e }, 'Failed to close Couchbase cluster');
  }
}

router.get('/', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);

    const connections = await getConnectionsByTeam(teamId.toString());

    res.json(connections.map(connectionForClient));
  } catch (e) {
    next(e);
  }
});

router.post(
  '/',
  rejectPromqlBody,
  validateRequest({
    body: ConnectionSchemaNoId,
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);

      // `platformProvisioned` records how a connection came to exist and
      // decides whether IaC export treats it as safe to `terraform import`, so
      // it is server-owned. `validateRequest` only validates — it does not
      // replace `req.body` — so a client-supplied value would otherwise reach
      // the model. Re-parsing rather than omitting the one key by name: zod
      // strips every unknown key, so this holds for the next server-owned
      // field too, and lodash's `omit` types its key as `keyof any` rather
      // than `keyof T`, so a typo in the name would compile silently.
      const body = ConnectionSchemaNoId.parse(req.body);

      const connection = await createConnection(teamId.toString(), {
        ...body,
        password: body.password ?? '',
        kind: 'couchbase',
        managementPort:
          typeof body.managementPort === 'number'
            ? body.managementPort
            : undefined,
        monitorPassword: body.monitorPassword || undefined,
        cbtSettingPrefix: body.cbtSettingPrefix ?? undefined,
      });

      res.status(200).send({ id: connection._id.toString() });
    } catch (e) {
      next(e);
    }
  },
);

router.put(
  '/:id',
  rejectPromqlBody,
  validateRequest({
    body: ConnectionSchema,
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);

      const connection = await getConnectionById(
        teamId.toString(),
        req.params.id,
        true,
      );

      if (!connection) {
        res.status(404).send();
        return;
      }

      // `platformProvisioned` is server-owned — see the POST handler above.
      const body = ConnectionSchema.parse(req.body);

      const { update: newConnection, unsetFields } =
        buildCouchbaseConnectionUpdate(body, connection);

      const updatedConnection = await updateConnection(
        teamId.toString(),
        req.params.id,
        newConnection,
        unsetFields,
      );

      if (!updatedConnection) {
        res.status(404).send();
        return;
      }

      await invalidateCouchbaseCluster(req.params.id);

      res.status(200).send();
    } catch (e) {
      next(e);
    }
  },
);

router.delete('/:id', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);

    const deleted = await deleteConnection(teamId.toString(), req.params.id);

    if (deleted?.kind === 'couchbase') {
      await invalidateCouchbaseCluster(req.params.id);
    }

    res.status(200).send();
  } catch (e) {
    next(e);
  }
});

async function loadRequestConnection(
  req: express.Request<{ id: string }>,
  res: express.Response,
) {
  const teamId = getNonNullUserWithTeam(req).teamId.toString();
  const connectionId = req.params.id;
  const conn = await loadTeamConnection(res, teamId, connectionId);
  return conn == null ? null : { teamId, connectionId, conn };
}

function connectionMetadataHandler(
  op: 'listKeyspaces' | 'serverVersion',
): express.RequestHandler<{ id: string }> {
  return async (req, res, next) => {
    try {
      const loaded = await loadRequestConnection(req, res);
      if (loaded == null) return;
      const { teamId, connectionId, conn } = loaded;
      const [eff, teamSources] = await Promise.all([
        resolveReqPrivileges(req),
        getSources(teamId),
      ]);
      const rawClient = new CouchbaseNodeClient({ conn });
      try {
        const result = await executeAuthorizedMetadataOp({
          op,
          payload: { connectionId },
          rawClient,
          teamId,
          effectivePrivileges: eff,
          teamSources,
          authCtx: reqAuthContext(req, teamId, eff),
        });
        res.json(result);
      } finally {
        await rawClient.close();
      }
    } catch (e) {
      if (e instanceof CouchbaseQueryError) {
        sendCouchbaseError(res, e.code, e.message);
        return;
      }
      next(e);
    }
  };
}

router.get(
  '/:id/keyspaces',
  validateRequest({ params: z.object({ id: idSchema }) }),
  connectionMetadataHandler('listKeyspaces'),
);

router.get(
  '/:id/version',
  validateRequest({ params: z.object({ id: idSchema }) }),
  connectionMetadataHandler('serverVersion'),
);

router.get(
  '/:id/credential-scope',
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const loaded = await loadRequestConnection(req, res);
      if (loaded == null) return;
      const { teamId, connectionId, conn } = loaded;
      await resolveRequestEffectivePrivileges(req);
      const teamSources = await getSources(teamId);
      let accessibleKeyspaces: Keyspace[] = [];
      const rawClient = new CouchbaseNodeClient({ conn });
      try {
        const ksSql = keyspaceList();
        const rs = await withInternalMetadataBypass(() =>
          rawClient.query({
            query: ksSql.statement,
            query_params: ksSql.parameters,
            format: 'JSON',
          }),
        );
        const json = await rs.json<unknown>();
        accessibleKeyspaces = (json.data ?? [])
          .map(row => {
            const val = Array.isArray(row)
              ? row
              : row && typeof row === 'object'
                ? Object.values(row)[0]
                : null;
            return Array.isArray(val)
              ? {
                  bucket: String(val[0] ?? ''),
                  scope: String(val[1] ?? ''),
                  collection: String(val[2] ?? ''),
                }
              : { bucket: '', scope: '', collection: '' };
          })
          .filter(k => k.bucket && k.scope !== '_system');
      } catch {
        // Best-effort check when user lacks system:all_keyspaces
      } finally {
        await rawClient.close();
      }
      const scopeWarning =
        evaluateCredentialScopeWarning({
          accessibleKeyspaces,
          teamSources,
          connectionId,
        }) ?? null;
      res.json({ scopeWarning });
    } catch (e) {
      next(e);
    }
  },
);

export default router;
