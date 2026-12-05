import { iso } from '@/metadata/schemas/common';
import { MembershipDocSchema } from '@/metadata/schemas/membership';
import { type TeamDoc, TeamDocSchema } from '@/metadata/schemas/team';
import { type UserDoc, UserDocSchema } from '@/metadata/schemas/user';
import type { MetadataStore } from '@/metadata/types';

/**
 * Schema v2 -> v3 migration (Phase A2: RBAC roles & org API key scoping).
 *
 * Idempotently:
 * 1. Ensures the `Admin` team carries `'superuser'` and backfills `roleIds: ['admin']`
 *    on existing v2 non-Admin teams whose `roleIds` is empty when none of the
 *    team's memberships yet assign explicit roles.
 * 2. Backfills existing virtual organization API keys (`isVirtual === true` and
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
  let teamsBackfilled = 0;

  for (const row of teamRows) {
    const parsed = TeamDocSchema.safeParse(row.value);
    if (!parsed.success) continue;
    const doc = parsed.data;
    if (doc.deletingAt) continue;

    if (doc.isAdminTeam) {
      if (!doc.roleIds.includes('superuser')) {
        const nextRoles = ['superuser', ...doc.roleIds];
        await kv.upsert('teams', row.key, {
          ...doc,
          roleIds: nextRoles,
          updatedAt: at,
        });
        teamRoleIdsById.set(row.key, nextRoles);
        teamsBackfilled++;
      } else {
        teamRoleIdsById.set(row.key, doc.roleIds);
      }
      continue;
    }

    if (doc.roleIds.length > 0) {
      teamRoleIdsById.set(row.key, doc.roleIds);
      continue;
    }

    const mRows = await find.find<unknown>('memberships', {
      where: { teamId: row.key },
    });
    const anyMemberHasRole = mRows.some(mr => {
      const mp = MembershipDocSchema.safeParse(mr.value);
      return mp.success && mp.data.roleIds.length > 0;
    });

    if (!anyMemberHasRole) {
      const updatedTeam: TeamDoc = {
        ...doc,
        roleIds: ['admin'],
        updatedAt: at,
      };
      await kv.upsert('teams', row.key, updatedTeam);
      teamRoleIdsById.set(row.key, ['admin']);
      teamsBackfilled++;
    } else {
      teamRoleIdsById.set(row.key, []);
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
