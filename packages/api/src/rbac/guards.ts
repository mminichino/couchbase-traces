import {
  type EffectivePrivileges,
  isPrivilegeSubset,
  type RoleDefinition,
  unionRoleDefinitions,
} from '@couchbase-traces/common-utils/dist/rbac';

import { getMetadataStore, LastSuperuserProtectedError } from '@/metadata';
import type { MetadataStore } from '@/metadata/types';
import { Api403Error } from '@/utils/errors';

import { isGlobalSuperuser } from './resolve';

/**
 * Counts all active (non-virtual, non-disabled) users who currently hold
 * global `superuser` privileges, optionally simulating an upcoming mutation
 * via `excludeUserId` or `simulatedTeamRemoval`.
 */
export async function countActiveSuperusers(
  opts: {
    excludeUserId?: string;
    simulatedMembershipChange?: {
      teamId: string;
      userId: string;
      nextRoleIds: string[] | null; // null = membership removed
    };
  } = {},
  store: MetadataStore = getMetadataStore(),
): Promise<number> {
  const allUsers = await store.users.listAllPeople();
  const allTeams = await store.teams.listAll();
  const activeTeamsById = new Map(allTeams.map(t => [t._id, t]));

  let count = 0;
  for (const user of allUsers) {
    if (user.isVirtual || user.isDisabled) continue;
    if (opts.excludeUserId && user._id === opts.excludeUserId) continue;

    const memberships = await store.memberships.listByUser(user._id);
    let holdsSuperuserViaMembership = false;
    let remainingMemberships = 0;

    for (const m of memberships) {
      const team = activeTeamsById.get(m.teamId);
      if (!team || team.deletingAt) continue;

      let effectiveMemberRoleIds = m.roleIds;
      if (
        opts.simulatedMembershipChange &&
        opts.simulatedMembershipChange.teamId === m.teamId &&
        opts.simulatedMembershipChange.userId === user._id
      ) {
        if (opts.simulatedMembershipChange.nextRoleIds === null) {
          continue; // membership removed
        }
        effectiveMemberRoleIds = opts.simulatedMembershipChange.nextRoleIds;
      }

      remainingMemberships++;
      if (
        effectiveMemberRoleIds.includes('superuser') ||
        team.isAdminTeam ||
        team.roleIds.includes('superuser')
      ) {
        holdsSuperuserViaMembership = true;
      }
    }

    if (
      holdsSuperuserViaMembership ||
      (remainingMemberships > 0 && user.isSuperuser)
    ) {
      count++;
    }
  }

  return count;
}

/**
 * Throws `LastSuperuserProtectedError` if removing or disabling `userId`
 * would leave zero active superusers in the deployment.
 */
export async function assertCanDisableOrDeleteUser(
  userId: string,
  store: MetadataStore = getMetadataStore(),
): Promise<void> {
  const target = await store.users.getById(userId);
  if (!target || target.isVirtual || target.isDisabled) return;

  const isSuper = await isGlobalSuperuser(target, store);
  if (!isSuper) return;

  const remaining = await countActiveSuperusers(
    { excludeUserId: userId },
    store,
  );
  if (remaining < 1) {
    throw new LastSuperuserProtectedError();
  }
}

/**
 * Throws `LastSuperuserProtectedError` if changing or removing `(teamId, userId)`
 * membership (and optionally clearing `user.isSuperuser`) would leave zero active superusers.
 */
export async function assertCanModifyMembership(
  params: {
    teamId: string;
    userId: string;
    nextRoleIds: string[] | null;
  },
  store: MetadataStore = getMetadataStore(),
): Promise<void> {
  const target = await store.users.getById(params.userId);
  if (!target || target.isVirtual || target.isDisabled) return;

  const isSuper = await isGlobalSuperuser(target, store);
  if (!isSuper) return;

  const remaining = await countActiveSuperusers(
    { simulatedMembershipChange: params },
    store,
  );
  if (remaining < 1) {
    throw new LastSuperuserProtectedError();
  }
}

/**
 * Throws `Api403Error` if `granterEffective` does not hold every privilege
 * contained in `targetRoles` (privilege escalation guard).
 */
export function assertCanGrantRoles(
  granterEffective: EffectivePrivileges,
  targetRoles: readonly RoleDefinition[],
): void {
  if (granterEffective.superuser) return;
  const candidate = unionRoleDefinitions(targetRoles);
  if (!isPrivilegeSubset(candidate, granterEffective)) {
    throw new Api403Error(
      'Cannot grant roles with privileges exceeding your own effective privileges',
    );
  }
}
