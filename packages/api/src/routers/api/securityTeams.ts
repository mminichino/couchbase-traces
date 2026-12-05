import { canManageSecurity } from '@couchbase-traces/common-utils/dist/rbac';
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
  getTeam,
  getTeamsForUser,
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
import {
  recordAuditFromRequest,
  requireAuthenticated,
  requireManageSecurity,
  requireManageTeamOrSecurity,
  resolveRequestEffectivePrivileges,
} from '@/rbac';
import securityTeamMembersRouter from '@/routers/api/securityTeamMembers';
import { setupTeamDefaults } from '@/setupDefaults';
import logger from '@/utils/logger';
import { sendJson } from '@/utils/serialization';
import { idSchema } from '@/utils/zod';

const router = express.Router();

const createBodySchema = CreateTeamApiBodySchema.extend({
  memberUserIds: z.array(idSchema).optional(),
});

router.get('/', requireAuthenticated(), async (req, res, next) => {
  try {
    const eff = await resolveRequestEffectivePrivileges(req);
    const store = getMetadataStore();
    const teams = canManageSecurity(eff)
      ? await getAllTeams()
      : req.user
        ? await getTeamsForUser(req.user._id)
        : [];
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

router.get('/users', requireManageSecurity(), async (_req, res, next) => {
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
  requireManageSecurity(),
  validateRequest({ body: createBodySchema }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      const { name, seedDefaults, memberUserIds, roleIds } = req.body;
      if (roleIds && roleIds.length > 0) {
        const resolved = await store.roles.resolveMany(roleIds);
        if (resolved.missingIds.length > 0) {
          return res.status(400).json({
            message: `Unknown role(s): ${resolved.missingIds.join(', ')}`,
          });
        }
      }

      let team;
      try {
        team = await createTeam({
          name,
          collectorAuthenticationEnforced: true,
          roleIds,
        });
      } catch (err) {
        if (err instanceof DuplicateKeyError) {
          return res
            .status(409)
            .json({ message: 'A team with that name already exists' });
        }
        throw err;
      }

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

      await recordAuditFromRequest(req, {
        action: 'team.create',
        teamId: team._id,
        targetType: 'team',
        targetId: team._id,
        details: { name: team.name, roleIds: team.roleIds, memberCount },
      });

      return res.status(201).json(toTeamSummary(team, memberCount));
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  '/:id',
  requireManageTeamOrSecurity(),
  validateRequest({
    params: z.object({ id: idSchema }),
    body: RenameTeamApiBodySchema,
  }),
  async (req, res, next) => {
    try {
      const eff = await resolveRequestEffectivePrivileges(req);
      const isSecurityAdmin = canManageSecurity(eff);
      if (!isSecurityAdmin && req.user?.team !== req.params.id) {
        return res
          .status(403)
          .json({ message: 'Forbidden: cannot modify another team' });
      }
      if (req.body.roleIds !== undefined && !isSecurityAdmin) {
        return res.status(403).json({
          message: 'Forbidden: manageSecurity required to change team roles',
        });
      }

      const store = getMetadataStore();
      let updated = await getTeam(req.params.id);
      if (!updated) return res.sendStatus(404);

      if (req.body.roleIds !== undefined) {
        const resolved = await store.roles.resolveMany(req.body.roleIds);
        if (resolved.missingIds.length > 0) {
          return res.status(400).json({
            message: `Unknown role(s): ${resolved.missingIds.join(', ')}`,
          });
        }
        try {
          updated = await store.teams.setRoles(req.params.id, req.body.roleIds);
        } catch (err) {
          if (err instanceof AdminTeamProtectedError) {
            return res.status(409).json({ message: err.message });
          }
          throw err;
        }
        if (!updated) return res.sendStatus(404);
      }

      if (req.body.name !== undefined) {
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
      }

      await recordAuditFromRequest(req, {
        action: 'team.update',
        teamId: updated._id,
        targetType: 'team',
        targetId: updated._id,
        details: {
          name: req.body.name,
          roleIds: req.body.roleIds,
        },
      });

      const count = await store.users.countPeople(updated._id);
      return sendJson(res, toTeamSummary(updated, count));
    } catch (err) {
      next(err);
    }
  },
);

router.delete(
  '/:id',
  requireManageSecurity(),
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      const existing = await getTeam(req.params.id);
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

      await recordAuditFromRequest(req, {
        action: 'team.delete',
        teamId: req.params.id,
        targetType: 'team',
        targetId: req.params.id,
        details: { name: existing?.name },
      });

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
  requireManageSecurity(),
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
