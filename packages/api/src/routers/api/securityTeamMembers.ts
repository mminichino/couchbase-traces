import { canManageSecurity } from '@couchbase-traces/common-utils/dist/rbac';
import { AddTeamMemberApiBodySchema } from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import pick from 'lodash/pick';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import { getTeam, getTeamInviteUrl } from '@/controllers/team';
import {
  deleteTeamInvite,
  getOrCreateTeamInvite,
  listTeamInvites,
} from '@/controllers/teamInvite';
import {
  deleteTeamMember,
  findUserByEmail,
  findUserById,
  findUsersByTeam,
} from '@/controllers/user';
import { getMetadataStore, LastSuperuserProtectedError } from '@/metadata';
import {
  assertCanModifyMembership,
  ensureValidRoleIds,
  recordAuditFromRequest,
  requireManageSecurity,
  requireManageTeamOrSecurity,
  resolveRequestEffectivePrivileges,
} from '@/rbac';
import { sendJson } from '@/utils/serialization';
import { idSchema } from '@/utils/zod';

const router = express.Router({ mergeParams: true });

const addMemberBodySchema = AddTeamMemberApiBodySchema.and(
  z.object({
    name: z.string().optional(),
    addExistingDirectly: z.boolean().optional(),
  }),
);

const updateMemberRolesSchema = z.object({
  roleIds: z.array(z.string().trim().min(1).max(64)).max(20),
});

router.get(
  '/members',
  requireManageTeamOrSecurity(),
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const eff = await resolveRequestEffectivePrivileges(req);
      if (!canManageSecurity(eff) && req.user?.team !== req.params.id) {
        return res
          .status(403)
          .json({ message: 'Forbidden: cannot inspect another team' });
      }
      const team = await getTeam(req.params.id);
      if (!team) return res.sendStatus(404);
      const store = getMetadataStore();
      const [members, memberships, invites, providers] = await Promise.all([
        findUsersByTeam(team._id),
        store.memberships.listByTeam(team._id),
        listTeamInvites(team._id),
        store.authProviders.listAll(),
      ]);
      const providerNameById = new Map(providers.map(p => [p._id, p.name]));
      const membershipByUser = new Map(memberships.map(m => [m.userId, m]));
      return sendJson(res, {
        members: members.map(u => {
          const m = membershipByUser.get(u._id);
          const origin = m?.origin || 'local';
          const ssoPid = origin.startsWith('sso:')
            ? origin.slice('sso:'.length)
            : undefined;
          const providerName = ssoPid
            ? providerNameById.get(ssoPid)
            : undefined;
          return {
            ...pick(u, ['_id', 'email', 'name', 'hasPasswordAuth']),
            roleIds: m?.roleIds ?? [],
            origin,
            ...(providerName ? { providerName } : {}),
            isCurrentUser: u._id === req.user?._id,
          };
        }),
        invitations: invites.map(ti => ({
          _id: ti._id,
          createdAt: ti.createdAt.toISOString(),
          email: ti.email,
          name: ti.name,
          url: getTeamInviteUrl(ti.token),
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/members',
  requireManageSecurity(),
  validateRequest({
    params: z.object({ id: idSchema }),
    body: addMemberBodySchema,
  }),
  async (req, res, next) => {
    try {
      const team = await getTeam(req.params.id);
      if (!team) return res.sendStatus(404);
      const store = getMetadataStore();
      const { userId, email, name, addExistingDirectly, roleIds } = req.body;

      await ensureValidRoleIds(roleIds, store);

      if (userId) {
        const user = await findUserById(userId);
        if (!user || user.isVirtual) return res.sendStatus(404);
        await store.memberships.add({
          teamId: team._id,
          userId: user._id,
          roleIds,
        });
        await recordAuditFromRequest(req, {
          action: 'membership.add',
          teamId: team._id,
          targetType: 'user',
          targetId: user._id,
          details: { email: user.email, roleIds: roleIds ?? [] },
        });
        return sendJson(res, {
          added: true,
          user: pick(user, ['_id', 'email', 'name']),
        });
      }

      const normalizedEmail = email!.toLowerCase();
      const existing = await findUserByEmail(normalizedEmail);
      if (existing) {
        if (await store.memberships.isMember(team._id, existing._id)) {
          return res
            .status(409)
            .json({ message: 'User is already a member of this team' });
        }
        if (addExistingDirectly) {
          await store.memberships.add({
            teamId: team._id,
            userId: existing._id,
            roleIds,
          });
          await recordAuditFromRequest(req, {
            action: 'membership.add',
            teamId: team._id,
            targetType: 'user',
            targetId: existing._id,
            details: { email: existing.email, roleIds: roleIds ?? [] },
          });
          return sendJson(res, {
            added: true,
            user: pick(existing, ['_id', 'email', 'name']),
          });
        }
      }

      const invite = await getOrCreateTeamInvite(team._id, {
        email: normalizedEmail,
        name,
      });
      await recordAuditFromRequest(req, {
        action: 'invitation.create',
        teamId: team._id,
        targetType: 'invitation',
        targetId: invite._id,
        details: { email: invite.email },
      });
      return sendJson(res, {
        added: false,
        invited: true,
        email: invite.email,
        invitationId: invite._id,
        url: getTeamInviteUrl(invite.token),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.patch(
  '/members/:userId',
  requireManageSecurity(),
  validateRequest({
    params: z.object({ id: idSchema, userId: idSchema }),
    body: updateMemberRolesSchema,
  }),
  async (req, res, next) => {
    try {
      const team = await getTeam(req.params.id);
      if (!team) return res.sendStatus(404);
      const store = getMetadataStore();

      const existingMembership = await store.memberships.get(
        team._id,
        req.params.userId,
      );
      if (existingMembership?.origin?.startsWith('sso:')) {
        return res.status(409).json({
          message:
            'Membership is managed by SSO — update IdP group membership or group mapping rules instead',
        });
      }

      await ensureValidRoleIds(req.body.roleIds, store);

      await assertCanModifyMembership(
        {
          teamId: team._id,
          userId: req.params.userId,
          nextRoleIds: req.body.roleIds,
        },
        store,
      );

      const updated = await store.memberships.setRoles(
        team._id,
        req.params.userId,
        req.body.roleIds,
      );
      if (!updated) return res.sendStatus(404);

      await recordAuditFromRequest(req, {
        action: 'membership.update',
        teamId: team._id,
        targetType: 'user',
        targetId: req.params.userId,
        details: { roleIds: updated.roleIds },
      });

      return sendJson(res, {
        teamId: updated.teamId,
        userId: updated.userId,
        roleIds: updated.roleIds,
      });
    } catch (err) {
      if (err instanceof LastSuperuserProtectedError) {
        return res.status(409).json({ message: err.message });
      }
      next(err);
    }
  },
);

router.delete(
  '/members/:userId',
  requireManageSecurity(),
  validateRequest({
    params: z.object({ id: idSchema, userId: idSchema }),
  }),
  async (req, res, next) => {
    try {
      const team = await getTeam(req.params.id);
      if (!team) return res.sendStatus(404);
      const actorId = req.user?._id;
      if (!actorId) return res.sendStatus(401);

      const store = getMetadataStore();
      const existingMembership = await store.memberships.get(
        team._id,
        req.params.userId,
      );
      if (existingMembership?.origin?.startsWith('sso:')) {
        return res.status(409).json({
          message:
            'Membership is managed by SSO — update IdP group membership or group mapping rules instead',
        });
      }
      await assertCanModifyMembership(
        {
          teamId: team._id,
          userId: req.params.userId,
          nextRoleIds: null,
        },
        store,
      );

      if (!team.isAdminTeam) {
        const count = await store.users.countPeople(team._id);
        if (count === 1) {
          const removed = await store.memberships.remove(
            team._id,
            req.params.userId,
          );
          if (!removed) return res.sendStatus(404);
          const u = await findUserById(req.params.userId);
          if (u && u.defaultTeam === team._id) {
            const remaining = await store.memberships.listByUser(u._id);
            if (remaining.length > 0) {
              await store.users.setDefaultTeam(u._id, remaining[0].teamId);
            }
          }
          await recordAuditFromRequest(req, {
            action: 'membership.remove',
            teamId: team._id,
            targetType: 'user',
            targetId: req.params.userId,
          });
          return sendJson(res, { message: 'Member removed' });
        }
      }

      const result = await deleteTeamMember(
        team._id,
        req.params.userId,
        actorId,
      );
      if (result === 'not_found') return res.sendStatus(404);
      if (result === 'last_member') {
        return res
          .status(400)
          .json({ message: 'Cannot remove the last member of the Admin team' });
      }

      await recordAuditFromRequest(req, {
        action: 'membership.remove',
        teamId: team._id,
        targetType: 'user',
        targetId: req.params.userId,
      });

      return sendJson(res, { message: 'Member removed' });
    } catch (err) {
      if (err instanceof LastSuperuserProtectedError) {
        return res.status(409).json({ message: err.message });
      }
      next(err);
    }
  },
);

router.delete(
  '/invitations/:inviteId',
  requireManageSecurity(),
  validateRequest({
    params: z.object({ id: idSchema, inviteId: idSchema }),
  }),
  async (req, res, next) => {
    try {
      const deleted = await deleteTeamInvite(
        req.params.id,
        req.params.inviteId,
      );
      if (!deleted) return res.sendStatus(404);
      await recordAuditFromRequest(req, {
        action: 'invitation.delete',
        teamId: req.params.id,
        targetType: 'invitation',
        targetId: req.params.inviteId,
      });
      return sendJson(res, { message: 'Invitation deleted' });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
