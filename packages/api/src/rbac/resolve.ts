import {
  BUILT_IN_ROLES,
  type EffectivePrivileges,
  getBuiltInRole,
  type PrincipalContext,
  resolveEffectivePrivileges,
  type RoleDefinition,
  SUPERUSER_EFFECTIVE_PRIVILEGES,
  unionRoleDefinitions,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { Request } from 'express';

import * as config from '@/config';
import { getMetadataStore, metadataReadiness } from '@/metadata';
import type { IUser } from '@/metadata/schemas/user';
import type { MetadataStore } from '@/metadata/types';
import { getCachedPrivilege, setCachedPrivilege } from '@/rbac/privilegeCache';

export const EMPTY_EFFECTIVE_PRIVILEGES: EffectivePrivileges =
  unionRoleDefinitions([]);

function resolveOfflineRoles(roleIds: readonly string[]): RoleDefinition[] {
  const out: RoleDefinition[] = [];
  for (const id of roleIds) {
    const builtIn = getBuiltInRole(id);
    if (builtIn) out.push(builtIn);
  }
  return out;
}

/**
 * Returns true if `user` holds global `superuser` privileges either directly
 * (`user.isSuperuser`) or through any active team/membership carrying the
 * `superuser` role (including the `Admin` team).
 */
export async function isGlobalSuperuser(
  user: Pick<IUser, '_id' | 'isVirtual' | 'isDisabled' | 'isSuperuser'>,
  store: MetadataStore = getMetadataStore(),
): Promise<boolean> {
  if (config.IS_LOCAL_APP_MODE) return true;
  if (user.isVirtual || user.isDisabled) return false;
  if (metadataReadiness().state === 'disabled') {
    return user.isSuperuser !== false;
  }

  const memberships = await store.memberships.listByUser(user._id);
  if (memberships.length === 0) {
    return Boolean(user.isSuperuser);
  }

  if (memberships.some(m => m.roleIds.includes('superuser'))) {
    return true;
  }

  const teams = await Promise.all(
    memberships.map(m => store.teams.getById(m.teamId)),
  );
  for (const team of teams) {
    if (!team || team.deletingAt) continue;
    if (team.isAdminTeam || team.roleIds.includes('superuser')) {
      return true;
    }
  }

  return Boolean(user.isSuperuser);
}

/**
 * Resolves effective privileges for a human user `userId` in `teamId`.
 * Returns `null` if the user does not exist, is disabled, or has no access to `teamId`.
 */
export async function resolveUserPrivilegesInTeam(
  userId: string,
  teamId: string,
  store: MetadataStore = getMetadataStore(),
): Promise<EffectivePrivileges | null> {
  const cached = await getCachedPrivilege(store, userId, teamId);
  if (cached.hit) {
    return cached.value;
  }

  const [user, team] = await Promise.all([
    store.users.getById(userId),
    store.teams.getById(teamId),
  ]);
  if (!user || user.isDisabled || user.isVirtual) {
    setCachedPrivilege(store, userId, teamId, null, cached.token);
    return null;
  }
  if (!team || team.deletingAt) {
    setCachedPrivilege(store, userId, teamId, null, cached.token);
    return null;
  }

  const allMemberships = await store.memberships.listByUser(user._id);
  const memberTeamDocs = await Promise.all(
    allMemberships.map(m => store.teams.getById(m.teamId)),
  );
  const activeTeams = memberTeamDocs.filter((t): t is NonNullable<typeof t> =>
    Boolean(t && !t.deletingAt),
  );

  const superuser =
    config.IS_LOCAL_APP_MODE ||
    Boolean(user.isSuperuser) ||
    allMemberships.some(m => m.roleIds.includes('superuser')) ||
    activeTeams.some(t => t.isAdminTeam || t.roleIds.includes('superuser'));

  const membership = allMemberships.find(m => m.teamId === teamId) ?? null;

  if (!superuser && !membership) {
    setCachedPrivilege(store, userId, teamId, null, cached.token);
    return null;
  }

  const [teamResolved, membershipResolved] = await Promise.all([
    store.roles.resolveMany(team.roleIds),
    membership
      ? store.roles.resolveMany(membership.roleIds)
      : { roles: [] as RoleDefinition[], missingIds: [] as string[] },
  ]);
  const teamRoles = teamResolved.roles;
  const membershipRoles = membershipResolved.roles;
  // Team ids only: names are mutable, so `{{user.teams}}` must never carry them.
  const memberTeamTokens = [
    ...new Set([...activeTeams.map(t => t._id), teamId]),
  ].filter(Boolean);

  const principal: PrincipalContext = {
    userId: user._id,
    email: user.email,
    name: user.name ?? '',
    isSuperuser: superuser,
    activeTeamId: teamId,
    memberTeamIds: memberTeamTokens,
    attributes: user.attributes,
  };

  const resolved = resolveEffectivePrivileges({
    principal,
    teamRoles,
    membershipRoles,
  });
  setCachedPrivilege(store, userId, teamId, resolved, cached.token);
  return resolved;
}

/**
 * Resolves effective privileges for an organization API key (`user.isVirtual === true`),
 * intersecting the key's assigned roles with its creator's current privileges in `teamId`.
 */
export async function resolveOrgKeyPrivileges(
  orgKeyUser: IUser,
  teamId: string,
  store: MetadataStore = getMetadataStore(),
): Promise<EffectivePrivileges> {
  const cached = await getCachedPrivilege(store, orgKeyUser._id, teamId);
  if (cached.hit && cached.value) {
    return cached.value;
  }

  const assignedIds =
    orgKeyUser.roleIds && orgKeyUser.roleIds.length > 0
      ? orgKeyUser.roleIds
      : ['admin'];
  const { roles: orgKeyRoles } = await store.roles.resolveMany(assignedIds);

  let creatorEffective: EffectivePrivileges | undefined;
  if (orgKeyUser.createdBy) {
    const creator = await store.users.getById(orgKeyUser.createdBy);
    if (creator) {
      creatorEffective =
        (await resolveUserPrivilegesInTeam(creator._id, teamId, store)) ??
        EMPTY_EFFECTIVE_PRIVILEGES;
    }
  }

  const teamTokens = [teamId].filter(Boolean);

  const principal: PrincipalContext = {
    userId: orgKeyUser._id,
    email: orgKeyUser.email,
    name: orgKeyUser.name ?? '',
    isSuperuser: false,
    activeTeamId: teamId,
    memberTeamIds: [...new Set(teamTokens)],
    attributes: orgKeyUser.attributes,
  };

  const resolved = resolveEffectivePrivileges({
    principal,
    teamRoles: [],
    membershipRoles: [],
    orgKeyRoleCap: orgKeyRoles,
    creatorEffective,
  });
  setCachedPrivilege(store, orgKeyUser._id, teamId, resolved, cached.token);
  return resolved;
}

/**
 * Resolves effective privileges for any stored principal (human user or org API key)
 * in `teamId`, returning `null` if the principal no longer exists, is disabled,
 * is an expired/cross-team org API key, or lost team access.
 */
export async function resolvePrincipalPrivilegesInTeam(
  principalId: string,
  teamId: string,
  store: MetadataStore = getMetadataStore(),
): Promise<EffectivePrivileges | null> {
  const user = await store.users.getById(principalId);
  if (!user || user.isDisabled) return null;
  if (user.isVirtual) {
    if (user.team !== teamId) return null;
    if (user.expiresAt && user.expiresAt.getTime() <= Date.now()) return null;
    return resolveOrgKeyPrivileges(user, teamId, store);
  }
  return resolveUserPrivilegesInTeam(user._id, teamId, store);
}

/**
 * Computes and memoizes `EffectivePrivileges` for an Express request.
 */
export async function resolveRequestEffectivePrivileges(
  req: Request,
): Promise<EffectivePrivileges | null> {
  if (req.effectivePrivileges) {
    return req.effectivePrivileges;
  }

  if (config.IS_LOCAL_APP_MODE || req.user?._id === '_local_user_') {
    req.effectivePrivileges = SUPERUSER_EFFECTIVE_PRIVILEGES;
    return req.effectivePrivileges;
  }

  const user = req.user;
  if (!user) return null;
  if (user.isDisabled) return null;

  if (metadataReadiness().state === 'disabled') {
    if (Array.isArray(user.roleIds) && user.roleIds.length > 0) {
      const roles = resolveOfflineRoles(user.roleIds);
      req.effectivePrivileges = unionRoleDefinitions(roles);
      return req.effectivePrivileges;
    }
    if (user.isSuperuser === false) {
      req.effectivePrivileges = unionRoleDefinitions([BUILT_IN_ROLES.admin]);
      return req.effectivePrivileges;
    }
    req.effectivePrivileges = SUPERUSER_EFFECTIVE_PRIVILEGES;
    return req.effectivePrivileges;
  }

  const store = getMetadataStore();
  const activeTeamId = user.team;
  if (!activeTeamId) return null;

  if (user.isVirtual) {
    const eff = await resolveOrgKeyPrivileges(user, activeTeamId, store);
    req.effectivePrivileges = eff;
    return eff;
  }

  const eff = await resolveUserPrivilegesInTeam(user._id, activeTeamId, store);
  if (eff) {
    req.effectivePrivileges = eff;
  }
  return eff;
}
