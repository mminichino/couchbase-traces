import { CouchbaseQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { CouchbaseNodeClient } from '@couchbase-traces/common-utils/dist/couchbase/node';
import type { RemoteMetadataOp } from '@couchbase-traces/common-utils/dist/couchbase/types';
import express from 'express';
import { z } from 'zod';

import { getSources } from '@/controllers/sources';
import { getTeamQuerySettings } from '@/controllers/teamQuerySettings';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { executeAuthorizedMetadataOp } from '@/rbac';

import {
  bodyTooLarge,
  loadTeamConnection,
  reqAuthContext,
  resolveReqPrivileges,
  sendCouchbaseError,
  zodMessage,
} from './couchbaseStream';

const router = express.Router();

const REMOTE_METADATA_OPS: readonly [RemoteMetadataOp, ...RemoteMetadataOp[]] =
  [
    'inferFields',
    'mapKeys',
    'mapValues',
    'keyValues',
    'valuesDistribution',
    'metricNames',
    'listKeyspaces',
    'serverVersion',
    'validateExpression',
  ];

const metadataBodySchema = z
  .object({
    op: z.enum(REMOTE_METADATA_OPS),
  })
  .passthrough();

router.post('/metadata', async (req, res, next) => {
  try {
    const teamId = getNonNullUserWithTeam(req).teamId.toString();
    if (bodyTooLarge(req)) {
      return sendCouchbaseError(
        res,
        'PARSING_FAILED',
        'Request body exceeds 1 MB',
      );
    }
    const parsed = metadataBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return sendCouchbaseError(
        res,
        'PARSING_FAILED',
        zodMessage(parsed.error),
      );
    }
    const { op, ...payload } = parsed.data;
    const ccConnection =
      payload.chartConfig &&
      typeof payload.chartConfig === 'object' &&
      'connection' in payload.chartConfig &&
      typeof payload.chartConfig.connection === 'string'
        ? payload.chartConfig.connection
        : undefined;
    const connectionId = String(payload.connectionId ?? ccConnection ?? '');
    const conn = await loadTeamConnection(res, teamId, connectionId);
    if (conn == null) return;

    const [eff, teamSources, team] = await Promise.all([
      resolveReqPrivileges(req),
      getSources(teamId),
      getTeamQuerySettings(teamId),
    ]);
    const authCtx = reqAuthContext(req, teamId, eff);
    const rawClient = new CouchbaseNodeClient({ conn, team });
    try {
      const result = await executeAuthorizedMetadataOp({
        op,
        payload,
        rawClient,
        teamId,
        effectivePrivileges: eff,
        teamSources,
        sampleSize: team?.metadataMaxRowsToRead,
        authCtx,
      });
      return res.json(result);
    } finally {
      await rawClient.close();
    }
  } catch (e) {
    if (e instanceof CouchbaseQueryError) {
      return sendCouchbaseError(res, e.code, e.message);
    }
    next(e);
  }
});

export default router;
