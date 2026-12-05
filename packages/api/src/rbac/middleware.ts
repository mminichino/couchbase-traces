import {
  canManageSecurity,
  canManageTeam,
  type EffectivePrivileges,
  type FeatureKey,
  hasFeature,
  hasSubFeature,
  type SubFeatures,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { withQueryAuthContext } from './queryAuthContext';
import { resolveRequestEffectivePrivileges } from './resolve';
import { priv, type RoutePrivilegeSpec } from './routeRegistry';

export const RBAC_SPEC_SYMBOL = Symbol.for('cbt.rbac.routePrivilegeSpec');

const handlerPrivilegeSpecs = new WeakMap<object, RoutePrivilegeSpec>();

export function getHandlerPrivilegeSpec(
  handle: unknown,
): RoutePrivilegeSpec | undefined {
  if (
    typeof handle === 'function' ||
    (typeof handle === 'object' && handle !== null)
  ) {
    return handlerPrivilegeSpecs.get(handle);
  }
  return undefined;
}

export interface AnnotatedPrivilegeMiddleware extends RequestHandler {
  [RBAC_SPEC_SYMBOL]: RoutePrivilegeSpec;
}

export function evaluateRoutePrivilegeSpec(
  eff: EffectivePrivileges | null | undefined,
  spec: RoutePrivilegeSpec,
): { allowed: boolean; reason?: string } {
  if (spec.kind === 'public') {
    return { allowed: true };
  }
  if (!eff) {
    return { allowed: false, reason: 'Authentication required' };
  }
  switch (spec.kind) {
    case 'authenticated':
      return { allowed: true };
    case 'feature':
      return hasFeature(eff, spec.feature, spec.level)
        ? { allowed: true }
        : {
            allowed: false,
            reason: `Missing required privilege: ${spec.feature} (${spec.level})`,
          };
    case 'anyFeature':
      return spec.features.some(f => hasFeature(eff, f, spec.level))
        ? { allowed: true }
        : {
            allowed: false,
            reason: `Missing required privilege: one of [${spec.features.join(', ')}] (${spec.level})`,
          };
    case 'allFeatures': {
      const missing = spec.requirements.find(
        r => !hasFeature(eff, r.feature, r.level),
      );
      return missing
        ? {
            allowed: false,
            reason: `Missing required privilege: ${missing.feature} (${missing.level})`,
          }
        : { allowed: true };
    }
    case 'subFeature':
      return hasSubFeature(eff, spec.subFeature)
        ? { allowed: true }
        : {
            allowed: false,
            reason: `Missing required sub-feature privilege: ${spec.subFeature}`,
          };
    case 'manageTeam':
      return canManageTeam(eff)
        ? { allowed: true }
        : {
            allowed: false,
            reason: 'Missing required privilege: manageTeam',
          };
    case 'manageTeamOrSecurity':
      return canManageTeam(eff) || canManageSecurity(eff)
        ? { allowed: true }
        : {
            allowed: false,
            reason: 'Missing required privilege: manageTeam or manageSecurity',
          };
    case 'manageSecurity':
      return canManageSecurity(eff)
        ? { allowed: true }
        : {
            allowed: false,
            reason: 'Missing required privilege: manageSecurity',
          };
    case 'rolePickerRead':
      return canManageSecurity(eff) ||
        canManageTeam(eff) ||
        hasFeature(eff, 'apiKeys', 'all')
        ? { allowed: true }
        : {
            allowed: false,
            reason:
              'Missing required privilege: manageSecurity, manageTeam, or apiKeys (all)',
          };
  }
}

export function requirePrivilege(
  spec: RoutePrivilegeSpec,
): AnnotatedPrivilegeMiddleware {
  const middleware: RequestHandler = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      if (spec.kind === 'public') {
        return next();
      }
      if (!req.user) {
        return res.status(401).json({ message: 'Unauthorized' });
      }
      const eff = await resolveRequestEffectivePrivileges(req);
      const decision = evaluateRoutePrivilegeSpec(eff, spec);
      if (!decision.allowed) {
        return res.status(403).json({
          message: decision.reason ?? 'Forbidden',
          error: decision.reason ?? 'Forbidden',
        });
      }
      if (eff && req.user?.team) {
        const authHeader = req.headers.authorization;
        const isBearerToken =
          typeof authHeader === 'string' &&
          authHeader.toLowerCase().startsWith('bearer ');
        return withQueryAuthContext(
          {
            teamId: String(req.user.team),
            effectivePrivileges: eff,
            actorId: req.user._id ? String(req.user._id) : null,
            actorEmail: req.user.email ?? null,
            actorType: isBearerToken ? 'org_key' : 'user',
            ip: req.ip ?? null,
            userAgent: req.get('user-agent') ?? null,
          },
          () => next(),
        );
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };

  const annotated = Object.assign(middleware, { [RBAC_SPEC_SYMBOL]: spec });
  handlerPrivilegeSpecs.set(annotated, spec);
  return annotated;
}

export const requirePublic = () => requirePrivilege(priv.public());
export const requireAuthenticated = () =>
  requirePrivilege(priv.authenticated());
export const requireFeature = (feature: FeatureKey, level: 'read' | 'all') =>
  requirePrivilege(priv.feature(feature, level));
export const requireAnyFeature = (
  features: readonly FeatureKey[],
  level: 'read' | 'all',
) => requirePrivilege(priv.anyFeature(features, level));
export const requireAllFeatures = (
  requirements: readonly { feature: FeatureKey; level: 'read' | 'all' }[],
) => requirePrivilege(priv.allFeatures(requirements));
export const requireSubFeature = (subFeature: keyof SubFeatures) =>
  requirePrivilege(priv.subFeature(subFeature));
export const requireManageTeam = () => requirePrivilege(priv.manageTeam());
export const requireManageTeamOrSecurity = () =>
  requirePrivilege(priv.manageTeamOrSecurity());
export const requireManageSecurity = () =>
  requirePrivilege(priv.manageSecurity());
export const requireRolePickerRead = () =>
  requirePrivilege(priv.rolePickerRead());
