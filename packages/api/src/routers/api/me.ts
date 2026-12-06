import type {
  MeApiResponse,
  OnboardingDataApiResponse,
  RotateAccessKeyApiResponse,
} from '@couchbase-traces/common-utils/dist/types';
import {
  CompleteOnboardingTaskApiBodySchema,
  DismissOnboardingApiBodySchema,
  OnboardingDataSchema,
  SwitchActiveTeamApiBodySchema,
} from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { validateRequest } from 'zod-express-middleware';

import * as config from '@/config';
import { AI_API_KEY, ANTHROPIC_API_KEY } from '@/config';
import {
  getTeam,
  getTeamsForUser,
  LOCAL_APP_TEAM,
  toTeamSummary,
} from '@/controllers/team';
import {
  completeOnboardingTask,
  rotateUserAccessKey,
  setOnboardingDismissed,
} from '@/controllers/user';
import { getMetadataStore } from '@/metadata';
import {
  recordAuditFromRequest,
  resolveRequestEffectivePrivileges,
} from '@/rbac';
import { Api404Error } from '@/utils/errors';
import { sendJson } from '@/utils/serialization';

const router = express.Router();

router.get('/', async (req, res: express.Response<MeApiResponse>, next) => {
  try {
    if (req.user == null) {
      throw new Api404Error('Request without user found');
    }

    const {
      _id: id,
      accessKey,
      createdAt,
      email,
      name,
      onboardingData,
      team: teamId,
      isSuperuser,
    } = req.user;

    const [team, accessibleTeams, effectivePrivileges] = await Promise.all([
      getTeam(teamId),
      getTeamsForUser(id),
      resolveRequestEffectivePrivileges(req),
    ]);
    if (team == null) {
      throw new Api404Error(`Team not found for user ${id}`);
    }

    const teams = accessibleTeams.map(t => toTeamSummary(t));
    const superuser = Boolean(
      effectivePrivileges?.superuser ??
        (config.IS_LOCAL_APP_MODE ||
          Boolean(isSuperuser) ||
          accessibleTeams.some(t => t.isAdminTeam)),
    );
    const isAdminUser =
      superuser || Boolean(effectivePrivileges?.teamAdmin.manageSecurity);

    const publicEffectivePrivileges = effectivePrivileges
      ? (({ principal: _principal, ...rest }) => rest)(effectivePrivileges)
      : undefined;

    return sendJson(res, {
      accessKey,
      createdAt,
      email,
      id,
      name: name ?? '',
      onboardingData: OnboardingDataSchema.parse(onboardingData ?? {}),
      team,
      teams,
      isAdminUser,
      isSuperuser: superuser,
      hasPasswordAuth: config.IS_LOCAL_APP_MODE
        ? false
        : Boolean(req.user.hasPasswordAuth),
      ssoProvisioned: Boolean(req.user.ssoProvisioned),
      ...(publicEffectivePrivileges
        ? { effectivePrivileges: publicEffectivePrivileges }
        : {}),
      aiAssistantEnabled: !!(AI_API_KEY || ANTHROPIC_API_KEY),
    });
  } catch (e) {
    next(e);
  }
});

router.post(
  '/active-team',
  validateRequest({ body: SwitchActiveTeamApiBodySchema }),
  async (req, res, next) => {
    try {
      const userId = req.user?._id;
      if (userId == null) {
        throw new Api404Error('Request without user found');
      }

      if (config.IS_LOCAL_APP_MODE) {
        return sendJson(res, {
          team: toTeamSummary(LOCAL_APP_TEAM),
        });
      }

      const { teamId } = req.body;
      const [targetTeam, isMember] = await Promise.all([
        getTeam(teamId),
        getMetadataStore().memberships.isMember(teamId, userId),
      ]);

      if (!targetTeam || !isMember) {
        return res.status(403).json({
          message: 'Forbidden: you are not a member of the requested team',
        });
      }

      req.session.activeTeamId = targetTeam._id;
      await new Promise<void>((resolve, reject) => {
        req.session.save(err => (err ? reject(err) : resolve()));
      });

      await recordAuditFromRequest(req, {
        action: 'me.switch_team',
        targetType: 'team',
        targetId: targetTeam._id,
        teamId: targetTeam._id,
        details: { teamName: targetTeam.name },
      });

      return sendJson(res, {
        team: toTeamSummary(targetTeam),
      });
    } catch (e) {
      next(e);
    }
  },
);

type RotateAccessKeyExpRes = express.Response<RotateAccessKeyApiResponse>;

router.patch('/accessKey', async (req, res: RotateAccessKeyExpRes, next) => {
  try {
    const userId = req.user?._id;
    if (userId == null) {
      throw new Api404Error('Request without user found');
    }

    const user = await rotateUserAccessKey(userId);
    if (user?.accessKey == null) {
      throw new Error(`Failed to rotate access key for user ${userId}`);
    }

    await recordAuditFromRequest(req, {
      action: 'me.rotate_access_key',
      targetType: 'user',
      targetId: userId,
    });

    return sendJson(res, { newAccessKey: user.accessKey });
  } catch (e) {
    next(e);
  }
});

type OnboardingExpRes = express.Response<OnboardingDataApiResponse>;

router.post(
  '/onboarding/task',
  validateRequest({ body: CompleteOnboardingTaskApiBodySchema }),
  async (req, res: OnboardingExpRes, next) => {
    try {
      const userId = req.user?._id;
      if (userId == null) {
        throw new Api404Error('Request without user found');
      }

      const user = await completeOnboardingTask(userId, req.body.taskId);
      return sendJson(res, {
        onboardingData: OnboardingDataSchema.parse(user?.onboardingData ?? {}),
      });
    } catch (e) {
      next(e);
    }
  },
);

router.patch(
  '/onboarding/dismiss',
  validateRequest({ body: DismissOnboardingApiBodySchema }),
  async (req, res: OnboardingExpRes, next) => {
    try {
      const userId = req.user?._id;
      if (userId == null) {
        throw new Api404Error('Request without user found');
      }

      const user = await setOnboardingDismissed(userId, req.body.isDismissed);
      return sendJson(res, {
        onboardingData: OnboardingDataSchema.parse(user?.onboardingData ?? {}),
      });
    } catch (e) {
      next(e);
    }
  },
);

export default router;
