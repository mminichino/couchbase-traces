import type { InstallationApiResponse } from '@couchbase-traces/common-utils/dist/types';
import express from 'express';
import { serializeError } from 'serialize-error';
import { z } from 'zod';
import { validateRequest } from 'zod-express-middleware';

import { buildOidcEndSessionRedirect } from '@/auth/sso/oidcProvider';
import {
  buildSamlSpLogoutRedirect,
  resolvePublicSamlUrls,
} from '@/auth/sso/samlProvider';
import * as config from '@/config';
import {
  createInitialAdminTeam,
  getTeam,
  isTeamExisting,
  removeTeam,
} from '@/controllers/team';
import {
  consumeTeamInvite,
  findTeamInviteByToken,
} from '@/controllers/teamInvite';
import { findUserByEmail, registerUser } from '@/controllers/user';
import { DuplicateKeyError, getMetadataStore } from '@/metadata';
import { authenticate } from '@/metadata/auth/localStrategy';
import { handleAuthError, redirectToDashboard } from '@/middleware/auth';
import { loginRateLimiter } from '@/middleware/loginRateLimiter';
import { recordAuditFromRequest } from '@/rbac';
import { setupTeamDefaults } from '@/setupDefaults';
import logger from '@/utils/logger';
import passport from '@/utils/passport';
import { readinessReport } from '@/utils/readiness';
import { passwordSchema } from '@/utils/validators';

const registrationSchema = z
  .object({
    email: z.string().email(),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine(data => data.password === data.confirmPassword, {
    message: "Passwords don't match",
    path: ['confirmPassword'],
  });

const router = express.Router();

router.get('/health', async (req, res) => {
  res.send({
    data: 'OK',
    version: config.CODE_VERSION,
    ip: req.ip,
    env: config.NODE_ENV,
  });
});

router.get('/ready', async (_req, res) => {
  const report = readinessReport();
  if (report.ready) {
    return res.send({
      data: 'OK',
      version: config.CODE_VERSION,
      env: config.NODE_ENV,
    });
  }
  res.status(503).send({
    status: 'unavailable',
    metadata: report.metadata,
  });
});

type InstallationEspRes = express.Response<InstallationApiResponse>;
router.get('/installation', async (_, res: InstallationEspRes, next) => {
  try {
    const _isTeamExisting = await isTeamExisting();
    return res.json({
      isTeamExisting: _isTeamExisting,
    });
  } catch (e) {
    next(e);
  }
});

router.post(
  '/login/password',
  loginRateLimiter,
  passport.authenticate('local', {
    failWithError: true,
    failureMessage: true,
  }),
  redirectToDashboard,
  handleAuthError,
);

router.post(
  '/register/password',
  loginRateLimiter,
  validateRequest({ body: registrationSchema }),
  async (req, res, next) => {
    try {
      const { email, password } = req.body;

      if (await isTeamExisting()) {
        return res.status(409).json({ error: 'teamAlreadyExists' });
      }

      let team;
      try {
        team = await createInitialAdminTeam({
          name: 'Admin',
          collectorAuthenticationEnforced: true,
        });
      } catch (err) {
        if (err instanceof DuplicateKeyError) {
          return res.status(409).json({ error: 'teamAlreadyExists' });
        }
        throw err;
      }

      try {
        await registerUser(
          {
            email,
            name: email,
            team: team._id,
            isSuperuser: true,
          },
          password,
        );
      } catch (err) {
        logger.error({ err: serializeError(err) }, 'User registration error');
        await removeTeam(team._id, { allowAdminRollback: true });
        return res.status(400).json({ error: 'invalid' });
      }

      try {
        await setupTeamDefaults(team._id);
      } catch (error) {
        logger.error(
          { err: serializeError(error) },
          'Failed to setup team defaults',
        );
      }

      return passport.authenticate('local')(req, res, () => {
        if (req?.user?.team) {
          req.session.activeTeamId = team._id;
          void recordAuditFromRequest(req, {
            action: 'auth.register',
            teamId: team._id,
            targetType: 'user',
            targetId: req.user._id,
            details: { email },
          });
          return res.status(200).json({ status: 'success' });
        }

        logger.error(
          { userId: req?.user?._id },
          'Password login for user failed, user or team not found',
        );
        return res.status(400).json({ error: 'invalid' });
      });
    } catch (e) {
      next(e);
    }
  },
);

router.get('/logout', (req, res, next) => {
  const ssoProviderId = req.session?.ssoProviderId;
  const ssoIdToken = req.session?.ssoIdToken;
  const ssoSamlNameId = req.session?.ssoSamlNameId;
  const ssoSamlSessionIndex = req.session?.ssoSamlSessionIndex;
  void recordAuditFromRequest(req, { action: 'auth.logout' });
  req.logout(function (err) {
    if (err) {
      return next(err);
    }
    const defaultLoginUrl = `${config.FRONTEND_REDIRECT_BASE}/login`;
    const finishRedirect = async () => {
      if (ssoProviderId) {
        try {
          const store = getMetadataStore();
          const provider = await store.authProviders.getById(ssoProviderId);
          if (provider && provider.type === 'oidc') {
            const rpLogoutUrl = await buildOidcEndSessionRedirect({
              provider,
              idTokenHint: ssoIdToken,
              defaultPostLogoutUri: config.FRONTEND_URL
                ? `${config.FRONTEND_URL.replace(/\/+$/, '')}/login`
                : `${req.protocol}://${req.get('host')}/login`,
            });
            if (rpLogoutUrl) {
              return res.redirect(rpLogoutUrl);
            }
          } else if (provider && provider.type === 'saml') {
            const urls = resolvePublicSamlUrls(req, provider);
            const samlLogoutUrl = await buildSamlSpLogoutRedirect({
              provider,
              urls,
              kv: store.kv,
              nameId: ssoSamlNameId,
              sessionIndex: ssoSamlSessionIndex,
            });
            if (samlLogoutUrl) {
              return res.redirect(samlLogoutUrl);
            }
          }
        } catch {
          // Fall back to local login page if IdP logout URL generation fails
        }
      }
      return res.redirect(defaultLoginUrl);
    };
    if (typeof req.session?.destroy === 'function') {
      req.session.destroy(() => {
        void finishRedirect();
      });
    } else {
      void finishRedirect();
    }
  });
});

/** Public lookup of invitation metadata so JoinTeamPage can show the team name. */
router.get('/team/invite/:token', async (req, res, next) => {
  try {
    const invite = await findTeamInviteByToken(req.params.token);
    if (!invite) {
      return res
        .status(404)
        .json({ message: 'Invitation not found or expired' });
    }
    const team = await getTeam(invite.teamId);
    if (!team) {
      return res.status(404).json({ message: 'Invited team no longer exists' });
    }
    const existing = await findUserByEmail(invite.email);
    const isLoggedInAsInvitee =
      req.isAuthenticated?.() &&
      req.user?.email.toLowerCase() === invite.email.toLowerCase();
    return res.json({
      email: invite.email,
      teamId: team._id,
      teamName: team.name,
      existingUser: existing != null,
      isLoggedInAsInvitee: Boolean(isLoggedInAsInvitee),
    });
  } catch (e) {
    next(e);
  }
});

router.post('/team/setup/:token', loginRateLimiter, async (req, res, next) => {
  try {
    const { password } = req.body;
    const { token } = req.params;

    const teamInvite = await findTeamInviteByToken(token);
    if (!teamInvite) {
      return res.status(401).send('Invalid token');
    }

    const invitedTeam = await getTeam(teamInvite.teamId);
    if (!invitedTeam) {
      return res.status(404).send('Team not found');
    }

    const existingUser = await findUserByEmail(teamInvite.email);
    let user = existingUser;

    if (existingUser) {
      const loggedInSameUser =
        req.isAuthenticated?.() &&
        req.user?._id === existingUser._id &&
        req.user?.email.toLowerCase() === teamInvite.email.toLowerCase();

      if (!loggedInSameUser) {
        if (!password || typeof password !== 'string') {
          return res.redirect(
            `${config.FRONTEND_REDIRECT_BASE}/join-team?err=authFail&token=${token}`,
          );
        }
        const authResult = await authenticate(
          getMetadataStore().users,
          teamInvite.email,
          password,
        );
        if (!authResult.user) {
          return res.redirect(
            `${config.FRONTEND_REDIRECT_BASE}/join-team?err=authFail&token=${token}`,
          );
        }
      }

      await getMetadataStore().memberships.add({
        teamId: teamInvite.teamId,
        userId: existingUser._id,
      });
      if (!existingUser.defaultTeam) {
        await getMetadataStore().users.setDefaultTeam(
          existingUser._id,
          teamInvite.teamId,
        );
      }
    } else {
      const passwordResult = passwordSchema.safeParse(password);
      if (!passwordResult.success) {
        const reasonParams = passwordResult.error.issues
          .map(issue => `reason=${encodeURIComponent(issue.message)}`)
          .join('&');
        return res.redirect(
          `${config.FRONTEND_REDIRECT_BASE}/join-team?err=invalid&${reasonParams}&token=${token}`,
        );
      }

      try {
        user = await registerUser(
          {
            email: teamInvite.email,
            name: teamInvite.name ?? teamInvite.email,
            team: teamInvite.teamId,
            isSuperuser: invitedTeam.isAdminTeam,
          },
          password,
        );
      } catch (err) {
        logger.error({ err: serializeError(err) }, 'Team setup error');
        return res.redirect(
          `${config.FRONTEND_REDIRECT_BASE}/join-team?token=${token}&err=500`,
        );
      }
    }

    await consumeTeamInvite(teamInvite._id);

    req.login({ ...user!, team: teamInvite.teamId }, err => {
      if (err) {
        return next(err);
      }
      req.session.activeTeamId = teamInvite.teamId;
      req.user = { ...user!, team: teamInvite.teamId };
      void recordAuditFromRequest(req, {
        action: 'auth.invite_accept',
        teamId: teamInvite.teamId,
        targetType: 'user',
        targetId: user!._id,
      });
      redirectToDashboard(req, res);
    });
  } catch (e) {
    next(e);
  }
});

export default router;
