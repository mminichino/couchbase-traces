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
import { getMetadataStore } from '@/metadata';
import { sendJson } from '@/utils/serialization';
import { idSchema } from '@/utils/zod';

const router = express.Router({ mergeParams: true });

const addMemberBodySchema = AddTeamMemberApiBodySchema.and(
  z.object({
    name: z.string().optional(),
    addExistingDirectly: z.boolean().optional(),
  }),
);

router.get(
  '/members',
  validateRequest({ params: z.object({ id: idSchema }) }),
  async (req, res, next) => {
    try {
      const team = await getTeam(req.params.id);
      if (!team) return res.sendStatus(404);
      const [members, invites] = await Promise.all([
        findUsersByTeam(team._id),
        listTeamInvites(team._id),
      ]);
      return sendJson(res, {
        members: members.map(u => ({
          ...pick(u, ['_id', 'email', 'name', 'hasPasswordAuth']),
          isCurrentUser: u._id === req.user?._id,
        })),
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
  validateRequest({
    params: z.object({ id: idSchema }),
    body: addMemberBodySchema,
  }),
  async (req, res, next) => {
    try {
      const team = await getTeam(req.params.id);
      if (!team) return res.sendStatus(404);
      const store = getMetadataStore();
      const { userId, email, name, addExistingDirectly } = req.body;

      if (userId) {
        const user = await findUserById(userId);
        if (!user || user.isVirtual) return res.sendStatus(404);
        await store.memberships.add({ teamId: team._id, userId: user._id });
        if (team.isAdminTeam && !user.isSuperuser) {
          await store.users.setSuperuser(user._id, true);
        }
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
          });
          if (team.isAdminTeam && !existing.isSuperuser) {
            await store.users.setSuperuser(existing._id, true);
          }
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

router.delete(
  '/members/:userId',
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
      return sendJson(res, { message: 'Member removed' });
    } catch (err) {
      next(err);
    }
  },
);

router.delete(
  '/invitations/:inviteId',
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
      return sendJson(res, { message: 'Invitation deleted' });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
