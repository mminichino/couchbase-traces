import {
  SecurityCreateUserBodySchema,
  SecurityUpdateUserBodySchema,
  type SecurityUserApi,
} from '@couchbase-traces/common-utils/dist/rbac';
import express from 'express';
import { z } from 'zod';
import { processRequest, validateRequest } from 'zod-express-middleware';

import { getMetadataStore, LastSuperuserProtectedError } from '@/metadata';
import { UserExistsError } from '@/metadata/auth/password';
import type { IUser } from '@/metadata/schemas/user';
import {
  assertCanDisableOrDeleteUser,
  countActiveSuperusers,
  recordAuditFromRequest,
  requireManageSecurity,
} from '@/rbac';
import { passwordSchema } from '@/utils/validators';
import { idSchema } from '@/utils/zod';

const router = express.Router();

const resetPasswordBodySchema = z.object({
  password: passwordSchema,
});

async function formatSecurityUsers(users: IUser[]): Promise<SecurityUserApi[]> {
  const store = getMetadataStore();
  const allTeams = await store.teams.listAll();
  const teamNameById = new Map(allTeams.map(t => [t._id, t.name]));

  return Promise.all(
    users.map(async u => {
      const memberships = await store.memberships.listByUser(u._id);
      const validMemberships = memberships
        .filter(m => teamNameById.has(m.teamId))
        .map(m => ({
          teamId: m.teamId,
          teamName: teamNameById.get(m.teamId) ?? m.teamId,
          roleIds: m.roleIds,
        }));

      return {
        id: u._id,
        email: u.email,
        name: u.name ?? '',
        isSuperuser: Boolean(u.isSuperuser),
        isDisabled: Boolean(u.isDisabled),
        hasPasswordAuth: Boolean(u.hasPasswordAuth),
        defaultTeam: u.defaultTeam ?? null,
        memberships: validMemberships,
        createdAt: u.createdAt.toISOString(),
        updatedAt: u.updatedAt.toISOString(),
      };
    }),
  );
}

router.get('/', requireManageSecurity(), async (_req, res, next) => {
  try {
    const users = await getMetadataStore().users.listAllPeople();
    const formatted = await formatSecurityUsers(users);
    return res.json({ data: formatted });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  requireManageSecurity(),
  processRequest({
    body: SecurityCreateUserBodySchema,
  }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      const { email, name, password, isSuperuser, memberships } =
        SecurityCreateUserBodySchema.parse(req.body);

      const pwValidation = passwordSchema.safeParse(password);
      if (!pwValidation.success) {
        return res.status(400).json({
          message: pwValidation.error.issues.map(i => i.message).join(', '),
        });
      }

      for (const m of memberships) {
        const team = await store.teams.getById(m.teamId);
        if (!team) {
          return res
            .status(404)
            .json({ message: `Team ${m.teamId} not found` });
        }
        const resolved = await store.roles.resolveMany(m.roleIds);
        if (resolved.missingIds.length > 0) {
          return res.status(400).json({
            message: `Unknown role(s): ${resolved.missingIds.join(', ')}`,
          });
        }
      }

      const primary = memberships[0];
      const created = await store.users.register(
        {
          email,
          name: name ?? email,
          team: primary.teamId,
          isSuperuser,
          roleIds: primary.roleIds,
        },
        password,
      );

      for (let i = 1; i < memberships.length; i++) {
        const m = memberships[i];
        await store.memberships.add({
          teamId: m.teamId,
          userId: created._id,
          roleIds: m.roleIds,
        });
      }

      await recordAuditFromRequest(req, {
        action: 'user.create',
        targetType: 'user',
        targetId: created._id,
        details: {
          email: created.email,
          isSuperuser,
          memberships,
        },
      });

      const [formatted] = await formatSecurityUsers([created]);
      return res.status(201).json({ data: formatted });
    } catch (err) {
      if (err instanceof UserExistsError) {
        return res
          .status(409)
          .json({ message: 'A user with this email already exists' });
      }
      next(err);
    }
  },
);

router.patch(
  '/:id',
  requireManageSecurity(),
  processRequest({
    params: z.object({ id: idSchema }),
    body: SecurityUpdateUserBodySchema,
  }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      const targetId = req.params.id;
      const existing = await store.users.getById(targetId);
      if (!existing || existing.isVirtual) {
        return res.status(404).json({ message: 'User not found' });
      }

      const { name, isSuperuser, isDisabled, newPassword, attributes } =
        req.body;

      if (isDisabled === true && !existing.isDisabled) {
        if (req.user?._id === targetId) {
          return res
            .status(400)
            .json({ message: 'You cannot disable your own account' });
        }
        await assertCanDisableOrDeleteUser(targetId, store);
      }

      if (isSuperuser === false && existing.isSuperuser) {
        // Simulate clearing `user.isSuperuser` to ensure at least one active superuser remains
        await store.users.setSuperuser(targetId, false);
        const remaining = await countActiveSuperusers({}, store);
        if (remaining < 1) {
          await store.users.setSuperuser(targetId, true);
          throw new LastSuperuserProtectedError();
        }
      } else if (isSuperuser === true && !existing.isSuperuser) {
        await store.users.setSuperuser(targetId, true);
      }

      if (newPassword !== undefined) {
        const pwCheck = passwordSchema.safeParse(newPassword);
        if (!pwCheck.success) {
          return res.status(400).json({
            message: pwCheck.error.issues.map(i => i.message).join(', '),
          });
        }
        await store.users.setPassword(targetId, newPassword);
      }

      if (name !== undefined) {
        await store.users.setName(targetId, name);
      }
      if (isDisabled !== undefined) {
        await store.users.setDisabled(targetId, isDisabled);
      }
      if (attributes !== undefined) {
        await store.users.setAttributes(targetId, attributes);
      }

      const updated = await store.users.getById(targetId);
      if (!updated) {
        return res.status(404).json({ message: 'User not found' });
      }

      const action =
        isDisabled === true
          ? 'user.disable'
          : isDisabled === false && existing.isDisabled
            ? 'user.enable'
            : 'user.update';

      await recordAuditFromRequest(req, {
        action,
        targetType: 'user',
        targetId,
        details: {
          name,
          isSuperuser,
          isDisabled,
          passwordChanged: newPassword !== undefined,
        },
      });

      const [formatted] = await formatSecurityUsers([updated]);
      return res.json({ data: formatted });
    } catch (err) {
      if (err instanceof LastSuperuserProtectedError) {
        return res.status(409).json({ message: err.message });
      }
      next(err);
    }
  },
);

router.post(
  '/:id/reset-password',
  requireManageSecurity(),
  validateRequest({
    params: z.object({ id: idSchema }),
    body: resetPasswordBodySchema,
  }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      const targetId = req.params.id;
      const existing = await store.users.getById(targetId);
      if (!existing || existing.isVirtual) {
        return res.status(404).json({ message: 'User not found' });
      }

      await store.users.setPassword(targetId, req.body.password);

      await recordAuditFromRequest(req, {
        action: 'user.password_reset',
        targetType: 'user',
        targetId,
        details: { email: existing.email },
      });

      return res.json({ status: 'ok' });
    } catch (err) {
      next(err);
    }
  },
);

router.delete(
  '/:id',
  requireManageSecurity(),
  validateRequest({
    params: z.object({ id: idSchema }),
  }),
  async (req, res, next) => {
    try {
      const store = getMetadataStore();
      const targetId = req.params.id;
      if (req.user?._id === targetId) {
        return res
          .status(400)
          .json({ message: 'You cannot delete your own account' });
      }

      const existing = await store.users.getById(targetId);
      if (!existing || existing.isVirtual) {
        return res.status(404).json({ message: 'User not found' });
      }

      await assertCanDisableOrDeleteUser(targetId, store);

      const memberships = await store.memberships.listByUser(targetId);
      for (const m of memberships) {
        const count = await store.users.countPeople(m.teamId);
        if (count <= 1) {
          const team = await store.teams.getById(m.teamId);
          return res.status(409).json({
            message: `Cannot delete user because they are the sole member of team "${team?.name ?? m.teamId}"`,
          });
        }
      }

      await store.users.remove(targetId);

      await recordAuditFromRequest(req, {
        action: 'user.delete',
        targetType: 'user',
        targetId,
        details: { email: existing.email },
      });

      return res.status(204).send();
    } catch (err) {
      if (err instanceof LastSuperuserProtectedError) {
        return res.status(409).json({ message: err.message });
      }
      next(err);
    }
  },
);

export default router;
