import { withQueryAttribution } from '@couchbase-traces/common-utils/dist/dataLayer/node';
import type { Connection } from '@couchbase-traces/common-utils/dist/types';
import type { NextFunction, Request, Response } from 'express';
import { serializeError } from 'serialize-error';

import * as config from '@/config';
import { touchOrgApiKeyLastUsed } from '@/controllers/orgApiKey';
import { findUserByAccessKey, ORG_API_KEY_PREFIX } from '@/controllers/user';
import { getMetadataStore, metadataReadiness } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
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
    }
  }
}

declare module 'express-session' {
  interface Session {
    messages: string[];
    passport: { user: string };
    activeTeamId?: string;
  }
}

export function redirectToDashboard(req: Request, res: Response) {
  if (req?.user?.team) {
    return res.redirect(303, `${config.FRONTEND_REDIRECT_BASE}/`);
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

async function isActiveMember(
  teamId: string,
  userId: string,
): Promise<boolean> {
  const store = getMetadataStore();
  const [team, member] = await Promise.all([
    store.teams.getById(teamId),
    store.memberships.isMember(teamId, userId),
  ]);
  return team != null && member;
}

async function resolveDefaultOrFirstTeam(user: IUser): Promise<string | null> {
  const defaultTeam = user.defaultTeam ?? user.team;
  if (defaultTeam && (await isActiveMember(defaultTeam, user._id))) {
    return defaultTeam;
  }
  const accessible = await getMetadataStore().teams.listForUser(user._id);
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
    if (!user) {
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
      } else if (headerTeam) {
        if (!(await isActiveMember(headerTeam, user._id))) {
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
    } else if (headerTeam) {
      activeTeamId = headerTeam;
    }

    req.user = { ...user, team: activeTeamId };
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

const LOCAL_APP_USER: IUser = {
  _id: '_local_user_',
  email: 'local-user@example.com',
  team: '_local_team_',
  defaultTeam: '_local_team_',
  isSuperuser: true,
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
  if (config.IS_LOCAL_APP_MODE) {
    logger.warn('Skipping authentication in local app mode');
    req.user = LOCAL_APP_USER;
    setBusinessContext({
      teamId: '_local_team_',
      userId: '_local_user_',
      'cbt.local_mode': true,
      ...getStaticFeatureFlags(),
    });
    return nextWithQueryAttribution(req, next);
  }

  if (!req.isAuthenticated() || !req.user) {
    return res.sendStatus(401);
  }

  try {
    const user = req.user;
    let activeTeamId = user.team;

    if (metadataReadiness().state !== 'disabled') {
      const headerTeam = getRequestedTeamHeader(req);
      const isAdminRoute = req.baseUrl.startsWith('/security');

      if (headerTeam && !isAdminRoute) {
        if (!(await isActiveMember(headerTeam, user._id))) {
          return res.status(403).json({
            message: 'Forbidden: user is not a member of the requested team',
          });
        }
        activeTeamId = headerTeam;
      } else {
        const sessionTeam = req.session?.activeTeamId;
        if (sessionTeam && (await isActiveMember(sessionTeam, user._id))) {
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
