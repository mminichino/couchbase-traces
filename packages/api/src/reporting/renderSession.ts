import express from 'express';
import { z } from 'zod';

import * as config from '@/config';
import { getMetadataStore, metadataReadiness } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import { LOCAL_APP_USER } from '@/middleware/auth';
import { recordAudit } from '@/rbac/audit';

import { consumeRenderToken } from './renderTokens';

export interface RenderSessionScope {
  jobId: string;
  userId: string;
  teamId: string;
  dashboardId: string;
  expiresAt: number;
}

const ExchangeRenderTokenBodySchema = z.object({
  token: z.string().min(16).max(256),
});

const READ_ONLY_GET_PREFIXES = new Set([
  '/me',
  '/team',
  '/dashboards',
  '/sources',
  '/connections',
  '/favorites',
  '/pinned-filters',
  '/alerts',
]);

const READ_ONLY_COUCHBASE_POST_PATHS = new Set([
  '/query-config',
  '/query',
  '/metadata',
  '/service-map',
  '/sessions-list',
]);

function normalizePath(p: string): string {
  if (!p || p === '/') return '';
  return p.endsWith('/') ? p.slice(0, -1) : p;
}

/**
 * Enforces strict read-only and single-dashboard isolation for ephemeral
 * reporting render sessions. Rejects all write/mutation endpoints and any
 * cross-dashboard or cross-team access with 403 Forbidden.
 */
export function isAllowedRenderSessionRequest(
  req: Pick<express.Request, 'method' | 'baseUrl' | 'path'>,
  scope: RenderSessionScope,
): boolean {
  const method = req.method.toUpperCase();
  const baseUrl = normalizePath(req.baseUrl);
  const subPath = normalizePath(req.path);

  if (method === 'GET' || method === 'HEAD') {
    if (!READ_ONLY_GET_PREFIXES.has(baseUrl)) {
      return false;
    }
    if (baseUrl === '/team' && subPath !== '') {
      // Disallow /team/invitations, /team/members, etc.
      return false;
    }
    if (baseUrl === '/dashboards') {
      if (subPath === '') {
        // List endpoint is filtered to [scope.dashboardId] in dashboards.ts
        return true;
      }
      if (subPath.startsWith('/preset/') && subPath.endsWith('/filters')) {
        return true;
      }
      // Single dashboard read `/dashboards/:id` must match scope.dashboardId
      const requestedId = decodeURIComponent(subPath.slice(1));
      return requestedId === scope.dashboardId;
    }
    return true;
  }

  if (method === 'POST' && baseUrl === '/couchbase') {
    return READ_ONLY_COUCHBASE_POST_PATHS.has(subPath);
  }

  return false;
}

export async function resolveRenderSessionUser(
  scope: RenderSessionScope,
): Promise<IUser | null> {
  if (config.IS_LOCAL_APP_MODE || scope.userId === '_local_user_') {
    return { ...LOCAL_APP_USER, team: scope.teamId };
  }
  if (metadataReadiness().state === 'disabled') {
    return null;
  }
  const store = getMetadataStore();
  const user = await store.users.getById(scope.userId);
  if (!user || user.isDisabled) {
    return null;
  }
  const team = await store.teams.getById(scope.teamId);
  if (!team || team.deletingAt) {
    return null;
  }
  if (!user.isSuperuser) {
    const isMember = await store.memberships.isMember(scope.teamId, user._id);
    if (!isMember) return null;
  }
  return { ...user, team: scope.teamId };
}

export const renderSessionRouter = express.Router();

renderSessionRouter.post('/', async (req, res, next) => {
  try {
    const parsed = ExchangeRenderTokenBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Invalid render token payload' });
    }

    const tokenDoc = await consumeRenderToken(parsed.data.token);
    if (!tokenDoc) {
      void recordAudit({
        action: 'report.render_session.denied',
        outcome: 'deny',
        actorType: 'anonymous',
        ip: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
        details: { reason: 'invalid_or_expired_or_replayed_token' },
      });
      return res
        .status(401)
        .json({ message: 'Invalid or expired render token' });
    }

    const scope: RenderSessionScope = {
      jobId: tokenDoc.jobId,
      userId: tokenDoc.userId,
      teamId: tokenDoc.teamId,
      dashboardId: tokenDoc.dashboardId,
      expiresAt: Math.min(
        Date.parse(tokenDoc.expiresAt),
        Date.now() + 2 * 60_000,
      ),
    };

    const user = await resolveRenderSessionUser(scope);
    if (!user) {
      return res
        .status(403)
        .json({ message: 'Render job owner no longer has access' });
    }

    await new Promise<void>((resolve, reject) => {
      req.session.regenerate(err => (err ? reject(err) : resolve()));
    });

    req.session.renderSession = scope;
    req.session.activeTeamId = scope.teamId;
    req.session.cookie.domain = undefined;
    req.session.cookie.secure = req.secure;
    req.session.cookie.maxAge = Math.max(1_000, scope.expiresAt - Date.now());

    await new Promise<void>((resolve, reject) => {
      req.session.save(err => (err ? reject(err) : resolve()));
    });

    return res.json({
      ok: true,
      dashboardId: scope.dashboardId,
      teamId: scope.teamId,
      expiresAt: scope.expiresAt,
    });
  } catch (err) {
    return next(err);
  }
});
