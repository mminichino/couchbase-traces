import { validateSourceForConnectionKind } from '@couchbase-traces/common-utils/dist/couchbase/source';
import {
  SourceSchema,
  SourceSchemaNoId,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import {
  getConnectionById,
  validateConnectionId,
} from '@/controllers/connection';
import {
  createSource,
  deleteSource,
  getSources,
  updateSource,
} from '@/controllers/sources';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';
import { canSeeSource } from '@/rbac/sourceAccess';
import { rejectPromqlBody } from '@/utils/rejectPromql';
import { idSchema } from '@/utils/zod';

const router = express.Router();

/** Applies the per-connection-kind source rules; null when the source is valid. */
async function checkSourceForConnection(
  teamId: string,
  source: Parameters<typeof validateSourceForConnectionKind>[0] & {
    connection: string;
  },
): Promise<string | null> {
  const connection = await getConnectionById(teamId, source.connection);
  return validateSourceForConnectionKind(
    source,
    connection?.kind ?? 'couchbase',
  );
}

router.get('/', async (req, res, next) => {
  try {
    const { teamId } = getNonNullUserWithTeam(req);
    const eff = await resolveRequestEffectivePrivileges(req);
    const sources = await getSources(teamId.toString());

    return res.json(eff ? sources.filter(s => canSeeSource(eff, s)) : sources);
  } catch (e) {
    next(e);
  }
});

async function validateSourceRequest(
  teamId: string,
  body: Parameters<typeof checkSourceForConnection>[1],
  res: express.Response,
): Promise<boolean> {
  const connectionCheck = await validateConnectionId(body.connection, teamId);
  if (!connectionCheck.ok) {
    res
      .status(connectionCheck.status)
      .json({ message: connectionCheck.message });
    return false;
  }

  const sourceError = await checkSourceForConnection(teamId, body);
  if (sourceError) {
    res.status(400).json({ message: sourceError });
    return false;
  }

  return true;
}

router.post(
  '/',
  rejectPromqlBody,
  validateRequest({
    body: SourceSchemaNoId,
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      if (!(await validateSourceRequest(teamId.toString(), req.body, res))) {
        return;
      }

      const source = await createSource(teamId.toString(), {
        ...req.body,
        team: teamId.toString(),
      });

      res.json(source);
    } catch (e) {
      next(e);
    }
  },
);

router.put(
  '/:id',
  rejectPromqlBody,
  validateRequest({
    body: SourceSchema,
    params: z.object({
      id: idSchema,
    }),
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      if (!(await validateSourceRequest(teamId.toString(), req.body, res))) {
        return;
      }

      const source = await updateSource(teamId.toString(), req.params.id, {
        ...req.body,
        team: teamId.toString(),
      });

      if (!source) {
        res.status(404).send('Source not found');
        return;
      }

      return res.status(200).send();
    } catch (e) {
      next(e);
    }
  },
);

router.delete(
  '/:id',
  validateRequest({
    params: z.object({
      id: idSchema,
    }),
  }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);

      await deleteSource(teamId.toString(), req.params.id);

      return res.status(200).send();
    } catch (e) {
      next(e);
    }
  },
);

export default router;
