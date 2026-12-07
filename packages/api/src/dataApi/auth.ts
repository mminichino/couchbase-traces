import { DataApiError } from '@couchbase-traces/common-utils/dist/dataApi';
import { withQueryAttribution } from '@couchbase-traces/common-utils/dist/dataLayer/node';
import type { EffectivePrivileges } from '@couchbase-traces/common-utils/dist/rbac';
import type { NextFunction, Request, Response } from 'express';

import * as config from '@/config';
import { touchOrgApiKeyLastUsed } from '@/controllers/orgApiKey';
import { findUserByAccessKey, ORG_API_KEY_PREFIX } from '@/controllers/user';
import { getMetadataStore, metadataReadiness } from '@/metadata';
import { authenticate as authenticatePassword } from '@/metadata/auth/localStrategy';
import type { IUser } from '@/metadata/schemas/user';
import {
  isAccessibleTeam,
  LOCAL_APP_USER,
  resolveDefaultOrFirstTeam,
  TEAM_HEADER,
} from '@/middleware/auth';
import { resolveRequestEffectivePrivileges } from '@/rbac/resolve';
import {
  getActiveTraceId,
  getStaticFeatureFlags,
  setBusinessContext,
} from '@/utils/instrumentation';

import {
  assertPasswordAttemptAllowed,
  clearAccountFailures,
  isDataApiPasswordAuthEnabled,
  recordPasswordFailure,
} from './passwordAuthGuard';

async function resolvePrincipalFromHeader(
  authHeader: string,
  req: Request,
  res: Response,
): Promise<IUser | null> {
  const spaceIdx = authHeader.indexOf(' ');
  if (spaceIdx <= 0) return null;
  const scheme = authHeader.slice(0, spaceIdx).toLowerCase();
  const token = authHeader.slice(spaceIdx + 1).trim();
  if (!token) return null;

  if (scheme === 'bearer') {
    return findUserByAccessKey(token);
  }

  if (scheme === 'apikey') {
    let decoded: string;
    try {
      decoded = Buffer.from(token, 'base64').toString('utf8');
    } catch {
      return null;
    }
    const colonIdx = decoded.indexOf(':');
    if (colonIdx === -1) {
      return findUserByAccessKey(decoded);
    }
    const idPart = decoded.slice(0, colonIdx);
    const keyPart = decoded.slice(colonIdx + 1);
    if (!keyPart) return null;
    const user = await findUserByAccessKey(keyPart);
    if (!user) return null;
    if (
      idPart !== '' &&
      user._id !== idPart &&
      user.email.toLowerCase() !== idPart.toLowerCase()
    ) {
      return null;
    }
    return user;
  }

  if (scheme === 'basic') {
    let decoded: string;
    try {
      decoded = Buffer.from(token, 'base64').toString('utf8');
    } catch {
      return null;
    }
    const colonIdx = decoded.indexOf(':');
    if (colonIdx === -1) return null;
    const username = decoded.slice(0, colonIdx);
    const password = decoded.slice(colonIdx + 1);
    if (!password) return null;

    // 1. Check API key / org key passed in Basic password (standard shipper config:
    //    Fluent Bit HTTP_User/HTTP_Passwd, Vector auth.strategy = "basic")
    if (
      password.startsWith(ORG_API_KEY_PREFIX) ||
      username === 'api' ||
      username === 'apikey' ||
      username === 'api_key' ||
      username === '_key' ||
      username === ''
    ) {
      const byKey = await findUserByAccessKey(password);
      if (
        byKey &&
        (username === '' ||
          username === 'api' ||
          username === 'apikey' ||
          username === 'api_key' ||
          username === '_key' ||
          byKey._id === username ||
          byKey.email.toLowerCase() === username.toLowerCase())
      ) {
        return byKey;
      }
      if (password.startsWith(ORG_API_KEY_PREFIX)) return null;
    }

    // 2. Personal accessKey paired with user's email or _id as Basic username.
    //    Checked before the password so a key never counts as a failed password.
    const fallbackByKey = await findUserByAccessKey(password);
    if (
      fallbackByKey &&
      (fallbackByKey._id === username ||
        fallbackByKey.email.toLowerCase() === username.toLowerCase())
    ) {
      return fallbackByKey;
    }

    // 3. Human email + password via UserRepository scrypt verification
    if (!isDataApiPasswordAuthEnabled()) {
      throw new DataApiError({
        status: 401,
        type: 'authentication_exception',
        reason:
          'password authentication is disabled for the Data API; use an API key',
      });
    }
    assertPasswordAttemptAllowed(req, res, username);
    const authRes = await authenticatePassword(
      getMetadataStore().users,
      username,
      password,
    );
    if (authRes.user) {
      clearAccountFailures(username);
      return authRes.user;
    }
    recordPasswordFailure(req, username);
    return null;
  }

  return null;
}

export async function authenticateDataApi(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (config.IS_LOCAL_APP_MODE) {
      req.user = LOCAL_APP_USER;
      await resolveRequestEffectivePrivileges(req);
      return withQueryAttribution(
        { surface: 'api', label: 'data-api', trace: getActiveTraceId() },
        () => next(),
      );
    }

    let user: IUser | null = null;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.trim() !== '') {
      user = await resolvePrincipalFromHeader(authHeader.trim(), req, res);
    } else if (
      typeof req.isAuthenticated === 'function' &&
      req.isAuthenticated() &&
      req.user
    ) {
      user = req.user;
    }

    if (!user || user.isDisabled) {
      throw new DataApiError({
        status: 401,
        type: 'authentication_exception',
        reason: authHeader
          ? 'unable to authenticate credentials for Data API request'
          : 'missing authentication credentials for Data API request',
      });
    }

    const headerTeam = req.get(TEAM_HEADER)?.trim() || undefined;
    let activeTeamId = user.team;

    if (metadataReadiness().state !== 'disabled') {
      if (user.isVirtual) {
        if (headerTeam && headerTeam !== user.team) {
          throw new DataApiError({
            status: 403,
            type: 'security_exception',
            reason: 'Organization API keys cannot switch teams',
          });
        }
        const owningTeam = await getMetadataStore().teams.getById(user.team);
        if (!owningTeam || owningTeam.deletingAt) {
          throw new DataApiError({
            status: 401,
            type: 'authentication_exception',
            reason: 'Owning team for API key is no longer active',
          });
        }
      } else if (headerTeam) {
        if (!(await isAccessibleTeam(headerTeam, user))) {
          throw new DataApiError({
            status: 403,
            type: 'security_exception',
            reason: `User is not a member of requested team [${headerTeam}]`,
          });
        }
        activeTeamId = headerTeam;
      } else {
        const sessionTeam = req.session?.activeTeamId;
        if (sessionTeam && (await isAccessibleTeam(sessionTeam, user))) {
          activeTeamId = sessionTeam;
        } else {
          const resolved = await resolveDefaultOrFirstTeam(user);
          if (!resolved) {
            throw new DataApiError({
              status: 403,
              type: 'security_exception',
              reason: 'User is not a member of any active team',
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
      teamId: activeTeamId,
      userId: user._id,
      email: user.email,
      'cbt.user.is_virtual': user.isVirtual || undefined,
      ...getStaticFeatureFlags(),
    });

    withQueryAttribution(
      { surface: 'api', label: 'data-api', trace: getActiveTraceId() },
      () => next(),
    );
  } catch (err) {
    next(err);
  }
}

export function requireEffectivePrivileges(req: Request): EffectivePrivileges {
  if (!req.effectivePrivileges) {
    throw new DataApiError({
      status: 403,
      type: 'security_exception',
      reason: 'No effective privileges resolved for Data API principal',
    });
  }
  return req.effectivePrivileges;
}
