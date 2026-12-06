import type { LocalLoginPolicy } from '@couchbase-traces/common-utils/dist/sso';
import type { Request } from 'express';

import * as config from '@/config';
import { getMetadataStore } from '@/metadata';
import type { IAuthProvider } from '@/metadata/repos/authProviders';
import type { IUser } from '@/metadata/schemas/user';

export function getLocalLoginPolicy(
  env: Record<string, string | undefined> = process.env,
): LocalLoginPolicy {
  const raw = env.CBT_LOCAL_LOGIN?.trim().toLowerCase();
  return raw === 'superusers' ? 'superusers' : 'all';
}

/**
 * Decision D7: checks whether `user` holds superuser authority either via the
 * `isSuperuser` flag or via any membership / team default role granting the
 * built-in `'superuser'` role (e.g. members of the Admin team).
 */
export async function isEffectiveSuperuserForLogin(
  user: IUser,
  store = getMetadataStore(),
): Promise<boolean> {
  if (user.isSuperuser) return true;
  if (user.roleIds?.includes('superuser')) return true;

  const memberships = await store.memberships.listByUser(user._id);
  for (const m of memberships) {
    if (m.roleIds.includes('superuser')) return true;
  }
  if (memberships.length === 0) return false;

  const teams = await store.teams.listAll();
  const teamMap = new Map(teams.map(t => [t._id, t]));
  for (const m of memberships) {
    const team = teamMap.get(m.teamId);
    if (team?.isAdminTeam || team?.roleIds?.includes('superuser')) return true;
  }
  return false;
}

/**
 * Rejects open redirects, protocol-relative URLs (`//evil.com`), backslashes,
 * control characters, normalized host escapes, and auth loop paths.
 */
export function sanitizeReturnTo(
  raw: unknown,
  fallback: string = '/search',
): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    trimmed.includes('\\') ||
    trimmed.length > 1024 ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, 'http://cbt-internal.invalid');
    if (
      parsed.origin !== 'http://cbt-internal.invalid' ||
      parsed.pathname.startsWith('//')
    ) {
      return fallback;
    }
  } catch {
    return fallback;
  }
  if (
    trimmed.startsWith('/login') ||
    trimmed.startsWith('/register') ||
    (trimmed === '/' && fallback !== '/')
  ) {
    return fallback;
  }
  return trimmed;
}

export function resolveFrontendRedirectUrl(pathWithQuery: string): string {
  const base = config.FRONTEND_REDIRECT_BASE || '';
  return `${base}${pathWithQuery}`;
}

export function resolvePublicAuthCallbackUrl(
  req: Request,
  provider: Pick<IAuthProvider, '_id' | 'type'>,
): string {
  const suffix =
    provider.type === 'oidc'
      ? `/oidc/${provider._id}/callback`
      : `/saml/${provider._id}/acs`;

  const explicitBase = process.env.CBT_SSO_PUBLIC_BASE_URL?.trim();
  if (explicitBase) {
    return `${explicitBase.replace(/\/+$/, '')}/api/auth${suffix}`;
  }

  if (config.FRONTEND_URL && !config.IS_CI) {
    return `${config.FRONTEND_URL.replace(/\/+$/, '')}/api/auth${suffix}`;
  }

  const rawProto = req.headers['x-forwarded-proto'];
  const protoHeader = Array.isArray(rawProto) ? rawProto[0] : rawProto;
  const proto = protoHeader?.split(',')[0]?.trim() || req.protocol || 'http';

  const rawHost = req.headers['x-forwarded-host'];
  const hostHeader = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  const host =
    hostHeader?.split(',')[0]?.trim() || req.get('host') || 'localhost';
  return `${proto}://${host}/auth${suffix}`;
}
