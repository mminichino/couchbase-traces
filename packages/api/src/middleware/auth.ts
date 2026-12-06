import { withQueryAttribution } from '@couchbase-traces/common-utils/dist/dataLayer/node';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import type { Connection } from '@couchbase-traces/common-utils/dist/types';
import type { NextFunction, Request, Response } from 'express';
import { serializeError } from 'serialize-error';

import * as config from '@/config';
import { touchOrgApiKeyLastUsed } from '@/controllers/orgApiKey';
import { findUserByAccessKey, ORG_API_KEY_PREFIX } from '@/controllers/user';
import { getMetadataStore, metadataReadiness } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import { recordAudit, recordAuditFromRequest } from '@/rbac/audit';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';
import {
  isAllowedRenderSessionRequest,
  type RenderSessionScope,
  resolveRenderSessionUser,
} from '@/reporting/renderSession';
import {
  getActiveTraceId,
  getCounter,
  getStaticFeatureFlags,
  setBusinessContext,
} from '@/utils/instrumentation';
import logger from '@/utils/logger';

export const TEAM_HEADER = 'x-cbt-team';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface User extends IUser {}
    interface Request {
      _cbt_connection?: Connection;
      effectivePrivileges?: EffectivePrivileges;
      renderSession?: RenderSessionScope;
    }
  }
}

declare module 'express-session' {
  interface Session {
    messages: string[];
    passport: { user: string };
    activeTeamId?: string;
    renderSession?: RenderSessionScope;
    ssoProviderId?: string;
    ssoIdToken?: string;
    ssoSamlNameId?: string;
    ssoSamlSessionIndex?: string;
  }
}

export function redirectToDashboard(req: Request, res: Response) {
  if (req?.user?.team) {
    void recordAuditFromRequest(req, {
      action: 'auth.login.success',
      details: { method: 'password' },
    });
    const rawReturnTo =
      typeof req.query?.returnTo === 'string'
        ? req.query.returnTo
        : typeof req.body === 'object' &&
            req.body !== null &&
            typeof req.body.returnTo === 'string'
          ? req.body.returnTo
          : '';
    const safePath =
      rawReturnTo.startsWith('/') &&
      !rawReturnTo.startsWith('//') &&
      !rawReturnTo.startsWith('/\\') &&
      !rawReturnTo.startsWith('/login') &&
      !rawReturnTo.startsWith('/register')
        ? rawReturnTo
        : '/';
    return res.redirect(303, `${config.FRONTEND_REDIRECT_BASE}${safePath}`);
  } else {
    logger.error(
      { userId: req?.user?._id },
      'Password login for user failed, user or team not found',
    );
    res.redirect(303, `${config.FRONTEND_REDIRECT_BASE}/login?err=unknown`);
  }
}

export function handleAuthError(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  logger.debug({ authErr: serializeError(err) }, 'Auth error');
  if (res.headersSent) {
    return next(err);
  }

  const lastMessage = req.session.messages?.at(-1);
  logger.debug(`Auth error last message: ${lastMessage}`);

  const returnErr =
    lastMessage === 'Password or username is incorrect'
      ? 'authFail'
      : lastMessage ===
          'Authentication method password is not allowed by your team admin.'
        ? 'passwordAuthNotAllowed'
        : 'unknown';

  const submittedEmail =
    typeof req.body === 'object' &&
    req.body !== null &&
    'email' in req.body &&
    typeof req.body.email === 'string'
      ? req.body.email
      : null;

  void recordAudit({
    action: 'auth.login.failure',
    outcome: 'deny',
    actorType: 'anonymous',
    actorEmail: submittedEmail,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
    details: { reason: returnErr },
  });

  res.redirect(303, `${config.FRONTEND_REDIRECT_BASE}/login?err=${returnErr}`);
}

export function getAccessKeyFromRequest(req: Request): string | undefined {
  return req.headers.authorization?.split('Bearer ')[1];
}

function getRequestedTeamHeader(req: Request): string | undefined {
  const val = req.get(TEAM_HEADER);
  const trimmed = val?.trim();
  return trimmed ? trimmed : undefined;
}

export async function isAccessibleTeam(
  teamId: string,
  user: IUser,
): Promise<boolean> {
  const store = getMetadataStore();
  const team = await store.teams.getById(teamId);
  if (!team || team.deletingAt) return false;
  return store.memberships.isMember(teamId, user._id);
}

export async function resolveDefaultOrFirstTeam(
  user: IUser,
): Promise<string | null> {
  const store = getMetadataStore();
  const defaultTeam = user.defaultTeam ?? user.team;
  if (defaultTeam && (await isAccessibleTeam(defaultTeam, user))) {
    return defaultTeam;
  }
  const accessible = await store.teams.listForUser(user._id);
  return accessible[0]?._id ?? null;
}

export async function validateUserAccessKey(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const key = getAccessKeyFromRequest(req);
  if (!key) {
    return res.sendStatus(401);
  }

  try {
    const user = await findUserByAccessKey(key);
    if (!user || user.isDisabled) {
      if (key.startsWith(ORG_API_KEY_PREFIX)) {
        orgApiKeyAuthFailures.add(1);
      }
      return res.sendStatus(401);
    }

    const headerTeam = getRequestedTeamHeader(req);
    let activeTeamId = user.team;

    if (metadataReadiness().state !== 'disabled') {
      if (user.isVirtual) {
        // Org API keys are statically bound to their owning team.
        if (headerTeam && headerTeam !== user.team) {
          return res.status(403).json({
            message: 'Organization API keys cannot switch teams',
          });
        }
        const owningTeam = await getMetadataStore().teams.getById(user.team);
        if (!owningTeam) {
          orgApiKeyAuthFailures.add(1);
          return res.sendStatus(401);
        }
      } else {
        if (headerTeam) {
          if (!(await isAccessibleTeam(headerTeam, user))) {
            return res.status(403).json({
              message: 'Forbidden: user is not a member of the requested team',
            });
          }
          activeTeamId = headerTeam;
        } else {
          const resolved = await resolveDefaultOrFirstTeam(user);
          if (!resolved) {
            return res.status(403).json({
              message: 'User is not a member of any active team',
            });
          }
          activeTeamId = resolved;
        }
      }
    } else if (headerTeam) {
      activeTeamId = headerTeam;
    }

    req.user = { ...user, team: activeTeamId };
    await resolveRequestEffectivePrivileges(req);
    if (user.isVirtual) {
      touchOrgApiKeyLastUsed(req.user);
    }

    setBusinessContext({
      teamId: activeTeamId?.toString(),
      userId: user._id?.toString(),
      email: user.email,
      'cbt.user.is_virtual': user.isVirtual || undefined,
      ...getStaticFeatureFlags(),
    });
  } catch (err) {
    return next(err);
  }

  nextWithQueryAttribution(req, next);
}

const orgApiKeyAuthFailures = getCounter('cbt.org_api_key.auth_failures', {
  description:
    'Bearer requests with an org API key that is unknown, revoked, or expired.',
});

function nextWithQueryAttribution(req: Request, next: NextFunction): void {
  withQueryAttribution(
    {
      surface: 'api',
      label: req.baseUrl || undefined,
      trace: getActiveTraceId(),
    },
    () => next(),
  );
}

export const LOCAL_APP_USER: IUser = {
  _id: '_local_user_',
  email: 'local-user@example.com',
  team: '_local_team_',
  defaultTeam: '_local_team_',
  isSuperuser: true,
  isDisabled: false,
  roleIds: ['superuser'],
  name: '',
  accessKey: '',
  isVirtual: false,
  hasPasswordAuth: false,
  onboardingData: { completedTasks: [], isDismissed: false },
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

export async function isUserAuthenticated(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const renderScope = req.session?.renderSession;
  if (renderScope) {
    if (Date.now() >= renderScope.expiresAt) {
      delete req.session.renderSession;
      return res.status(401).json({ message: 'Render session expired' });
    }
    const headerTeam = getRequestedTeamHeader(req);
    if (headerTeam && headerTeam !== renderScope.teamId) {
      return res.status(403).json({
        message: 'Render sessions cannot switch teams.',
      });
    }
    if (!isAllowedRenderSessionRequest(req, renderScope)) {
      return res.status(403).json({
        message:
          'Render sessions are read-only and scoped to a single dashboard.',
      });
    }
    try {
      const renderUser = await resolveRenderSessionUser(renderScope);
      if (!renderUser) {
        return res.status(403).json({
          message: 'Render session owner no longer has access.',
        });
      }
      req.renderSession = renderScope;
      req.user = renderUser;
      await resolveRequestEffectivePrivileges(req);
      setBusinessContext({
        teamId: renderScope.teamId,
        userId: renderUser._id,
        email: renderUser.email,
        'cbt.render_session': true,
        ...getStaticFeatureFlags(),
      });
      return nextWithQueryAttribution(req, next);
    } catch (err) {
      return next(err);
    }
  }

  if (config.IS_LOCAL_APP_MODE) {
    logger.warn('Skipping authentication in local app mode');
    req.user = LOCAL_APP_USER;
    await resolveRequestEffectivePrivileges(req);
    setBusinessContext({
      teamId: '_local_team_',
      userId: '_local_user_',
      'cbt.local_mode': true,
      ...getStaticFeatureFlags(),
    });
    return nextWithQueryAttribution(req, next);
  }

  if (!req.isAuthenticated() || !req.user || req.user.isDisabled) {
    return res.sendStatus(401);
  }

  try {
    const user = req.user;
    let activeTeamId = user.team;

    if (metadataReadiness().state !== 'disabled') {
      const memberships = await getMetadataStore().memberships.listByUser(
        user._id,
      );
      if (memberships.length === 0) {
        return res.status(403).json({
          message: 'User is not a member of any active team',
        });
      }

      const headerTeam = getRequestedTeamHeader(req);
      const isAdminRoute = req.baseUrl.startsWith('/security');

      if (headerTeam && !isAdminRoute) {
        if (!(await isAccessibleTeam(headerTeam, user))) {
          return res.status(403).json({
            message: 'Forbidden: user is not a member of the requested team',
          });
        }
        activeTeamId = headerTeam;
      } else {
        const sessionTeam = req.session?.activeTeamId;
        if (sessionTeam && (await isAccessibleTeam(sessionTeam, user))) {
          activeTeamId = sessionTeam;
        } else {
          const fallback = await resolveDefaultOrFirstTeam(user);
          if (!fallback) {
            return res.status(403).json({
              message: 'User is not a member of any active team',
            });
          }
          activeTeamId = fallback;
          if (req.session && sessionTeam && sessionTeam !== fallback) {
            req.session.activeTeamId = fallback;
          }
        }
      }
    }

    req.user = { ...user, team: activeTeamId };
    await resolveRequestEffectivePrivileges(req);
    setBusinessContext({
      teamId: activeTeamId?.toString(),
      userId: user._id?.toString(),
      email: user.email,
      ...getStaticFeatureFlags(),
    });

    return nextWithQueryAttribution(req, next);
  } catch (err) {
    return next(err);
  }
}

export async function isUserOrAccessKeyAuthenticated(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (getAccessKeyFromRequest(req)) {
    return validateUserAccessKey(req, res, next);
  }
  return isUserAuthenticated(req, res, next);
}

export function getNonNullUserWithTeam(req: Request) {
  const user = req.user;

  if (!user) {
    throw new Error('User is not authenticated');
  }

  if (!user.team) {
    throw new Error(`User ${user._id} is not associated with a team`);
  }

  return { teamId: user.team, userId: user._id, email: user.email };
}
