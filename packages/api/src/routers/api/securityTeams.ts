import {
  CreateTeamApiBodySchema,
  RenameTeamApiBodySchema,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import pick from 'lodash/pick';
import { serializeError } from 'serialize-error';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import {
  createTeam,
  getAllTeams,
  isUserAdmin,
  setTeamName,
  toTeamSummary,
} from '@/controllers/team';
import { findUserById } from '@/controllers/user';
import {
  AdminTeamProtectedError,
  DuplicateKeyError,
  getMetadataStore,
} from '@/metadata';
import {
  getTeamDeleteStatus,
  initiateTeamCascadeDelete,
} from '@/metadata/teamDelete';
import securityTeamMembersRouter from '@/routers/api/securityTeamMembers';
import { setupTeamDefaults } from '@/setupDefaults';
import logger from '@/utils/logger';
import { sendJson } from '@/utils/serialization';
import { idSchema } from '@/utils/zod';

const router = express.Router();

const createBodySchema = CreateTeamApiBodySchema.extend({
  memberUserIds: z.array(idSchema).optional(),
});

const requireAdmin: express.RequestHandler = async (req, res, next) => {
  try {
    if (!(await isUserAdmin(req.user))) {
      return res.status(403).json({
        message: 'Forbidden: Admin team membership required',
      });
    }
    next();
  } catch (err) {
    next(err);
  }
};

router.use(requireAdmin);

router.get('/', async (_req, res, next) => {
  try {
    const store = getMetadataStore();
    const teams = await getAllTeams();
    const data = await Promise.all(
      teams.map(async t =>
        toTeamSummary(t, await store.users.countPeople(t._id)),
      ),
    );
    return sendJson(res, { data });
  } catch (err) {
    next(err);
  }
});

router.get('/users', async (_req, res, next) => {
  try {
    const people = await getMetadataStore().users.listAllPeople();
    return sendJson(res, {
      data: people.map(u => pick(u, ['_id', 'email', 'name'])),
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  validateRequest({ body: createBodySchema }),
  async (req, res, next) => {
    try {
      const { name, seedDefaults, memberUserIds } = req.body;
      let team;
      try {
        team = await createTeam({
          name,
          collectorAuthenticationEnforced: true,
        });
      } catch (err) {
        if (err instanceof DuplicateKeyError) {
          return res
            .status(409)
            .json({ message: 'A team with that name already exists' });
        }
        throw err;
      }

      const store = getMetadataStore();
      let memberCount = 0;
      if (memberUserIds && memberUserIds.length > 0) {
        for (const uid of new Set(memberUserIds)) {
          const u = await findUserById(uid);
          if (u && !u.isVirtual) {
            await store.memberships.add({ teamId: team._id, userId: uid });
            memberCount++;
          }
        }
      }

      if (seedDefaults) {
        try {
          await setupTeamDefaults(team._id);
        } catch (err) {
          logger.warn(
            { err: serializeError(err), teamId: team._id },
            'Failed to seed team defaults on new team',
          );
        }
      }

      return res.status(201).json(toTeamSummary(team, memberCount));
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  '/:id',
  validateRequest({
    params: z.object({ id: idSchema }),
    body: RenameTeamApiBodySchema,
  }),
  async (req, res, next) => {
    try {
      let updated;
      try {
        updated = await setTeamName(req.params.id, req.body.name);
      } catch (err) {
        if (err instanceof DuplicateKeyError) {
          return res
            .status(409)
            .json({ message: 'A team with that name already exists' });
        }
        throw err;
      }
      if (!updated) return res.sendStatus(404);
      const count = await getMetadataStore().users.countPeople(updated._id);
      return sendJson(res, toTeamSummary(updated, count));
    } catch (err) {
      next(err);
    }
  },
);

router.delete(
  '/:id',
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      let outcome;
      try {
        outcome = await initiateTeamCascadeDelete(store, req.params.id, {
          onBackgroundError: err =>
            logger.error(
              { err: serializeError(err), teamId: req.params.id },
              'Background team cascade delete failed',
            ),
        });
      } catch (err) {
        if (err instanceof AdminTeamProtectedError) {
          return res.status(409).json({ message: err.message });
        }
        throw err;
      }

      if (!outcome.started) {
        return res.sendStatus(404);
      }

      return res.status(202).json({
        teamId: req.params.id,
        state: 'running',
      });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/:id/delete-status',
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const status = await getTeamDeleteStatus(
        getMetadataStore(),
        req.params.id,
      );
      if (!status) return res.sendStatus(404);
      return sendJson(res, status);
    } catch (err) {
      next(err);
    }
  },
);

router.use('/:id', securityTeamMembersRouter);

export default router;
