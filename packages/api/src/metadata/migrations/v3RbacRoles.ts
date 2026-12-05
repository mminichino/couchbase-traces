import { iso } from '@/metadata/schemas/common';
import { MembershipDocSchema } from '@/metadata/schemas/membership';
import { type TeamDoc, TeamDocSchema } from '@/metadata/schemas/team';
import { type UserDoc, UserDocSchema } from '@/metadata/schemas/user';
import type { MetadataStore } from '@/metadata/types';

function normalizeLegacyRoleId(roleId: string): string {
  if (roleId === 'owner') return 'admin';
  if (roleId === 'member') return 'editor';
  return roleId;
}

function normalizeRoleIdList(roleIds: readonly string[]): string[] {
  return [...new Set(roleIds.map(normalizeLegacyRoleId))];
}

/**
 * Schema v2 -> v3 migration (Phase A2: RBAC roles & org API key scoping).
 *
 * Idempotently:
 * 1. Normalizes legacy A1 role aliases (`owner` -> `admin`, `member` -> `editor`)
 *    across teams and memberships.
 * 2. Ensures the `Admin` team carries `'superuser'` and backfills `roleIds: ['editor']`
 *    on non-Admin memberships whose `roleIds` and owning team `roleIds` are both empty.
 * 3. Backfills existing virtual organization API keys (`isVirtual === true` and
 *    `createdBy` present) with their creator's roles in the owning team
 *    (falling back to `['admin']`).
 */
export async function migrateV2ToV3RbacRoles(
  store: MetadataStore,
  now: () => Date = () => new Date(),
): Promise<{ orgKeysBackfilled: number; teamsBackfilled: number }> {
  const { kv, find } = store;
  const at = iso(now());

  const teamRows = await find.find<unknown>('teams', {
    present: ['createdAt'],
    orderBy: [{ field: 'createdAt', dir: 'asc' }],
  });

  const teamRoleIdsById = new Map<string, string[]>();
  const isAdminTeamById = new Map<string, boolean>();
  let teamsBackfilled = 0;

  for (const row of teamRows) {
    const parsed = TeamDocSchema.safeParse(row.value);
    if (!parsed.success) continue;
    const doc = parsed.data;
    if (doc.deletingAt) continue;

    isAdminTeamById.set(row.key, doc.isAdminTeam);
    const normalized = normalizeRoleIdList(doc.roleIds);

    if (doc.isAdminTeam) {
      const nextRoles = normalized.includes('superuser')
        ? normalized
        : ['superuser', ...normalized];
      if (
        nextRoles.length !== doc.roleIds.length ||
        nextRoles.some((r, idx) => r !== doc.roleIds.at(idx))
      ) {
        await kv.upsert('teams', row.key, {
          ...doc,
          roleIds: nextRoles,
          updatedAt: at,
        });
        teamsBackfilled++;
      }
      teamRoleIdsById.set(row.key, nextRoles);
      continue;
    }

    if (
      normalized.length !== doc.roleIds.length ||
      normalized.some((r, idx) => r !== doc.roleIds.at(idx))
    ) {
      const updatedTeam: TeamDoc = {
        ...doc,
        roleIds: normalized,
        updatedAt: at,
      };
      await kv.upsert('teams', row.key, updatedTeam);
      teamsBackfilled++;
    }
    teamRoleIdsById.set(row.key, normalized);
  }

  // Normalize memberships and backfill `editor` on non-Admin memberships when
  // neither the team nor the membership specifies any role yet (A2 Work Item 2).
  const allMemberRows = await find.find<unknown>('memberships', {
    present: ['teamId'],
  });
  for (const mRow of allMemberRows) {
    const mp = MembershipDocSchema.safeParse(mRow.value);
    if (!mp.success) continue;
    const mDoc = mp.data;
    let nextRoleIds = normalizeRoleIdList(mDoc.roleIds);
    const teamRoles = teamRoleIdsById.get(mDoc.teamId) ?? [];
    const isAdmin = isAdminTeamById.get(mDoc.teamId) ?? false;

    if (!isAdmin && nextRoleIds.length === 0 && teamRoles.length === 0) {
      nextRoleIds = ['editor'];
    }

    if (
      nextRoleIds.length !== mDoc.roleIds.length ||
      nextRoleIds.some((r, idx) => r !== mDoc.roleIds.at(idx))
    ) {
      await kv.upsert('memberships', mRow.key, {
        ...mDoc,
        roleIds: nextRoleIds,
      });
    }
  }

  const rows = await find.find<unknown>('users', {
    where: { isVirtual: true },
    present: ['team', 'createdBy'],
    orderBy: [{ field: 'createdAt', dir: 'asc' }],
  });

  let orgKeysBackfilled = 0;
  for (const row of rows) {
    const parsed = UserDocSchema.safeParse(row.value);
    if (!parsed.success) continue;
    const doc = parsed.data;
    if (!doc.isVirtual || !doc.createdBy || doc.revokedAt != null) continue;
    if (doc.roleIds.length === 0) {
      const creatorUser = await store.users.getById(doc.createdBy);
      const membership = await store.memberships.get(doc.team, doc.createdBy);
      const teamRoles = teamRoleIdsById.get(doc.team) ?? [];
      const derivedRoles = [
        ...new Set([
          ...(creatorUser?.isSuperuser ? ['superuser'] : []),
          ...teamRoles,
          ...(membership?.roleIds ?? []),
        ]),
      ];
      const updated: UserDoc = {
        ...doc,
        roleIds: derivedRoles.length > 0 ? derivedRoles : ['admin'],
        updatedAt: at,
      };
      await kv.upsert('users', row.key, updated);
      orgKeysBackfilled++;
    }
  }

  return { orgKeysBackfilled, teamsBackfilled };
}
