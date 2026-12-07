import { findAllPaged } from '@/metadata/migrations/paging';
import { iso } from '@/metadata/schemas/common';
import {
  type MembershipDoc,
  membershipKey,
} from '@/metadata/schemas/membership';
import { type TeamDoc, TeamDocSchema } from '@/metadata/schemas/team';
import { type UserDoc, UserDocSchema } from '@/metadata/schemas/user';
import type { MetadataStore } from '@/metadata/types';
import { claimUnique, releaseUnique, resolveUnique } from '@/metadata/unique';

const LEGACY_DEFAULT_TEAM_NAME = /^.+'s Team$/i;

/**
 * Schema v1 -> v2 migration (Phase A1: multi-team workspaces).
 *
 * Completely idempotent so partial runs or repeated invocations converge to
 * the exact same state:
 * 1. Elevates the legacy singleton team (or oldest existing team if none has
 *    `isAdminTeam: true`) to `isAdminTeam: true` with `roleIds: ['superuser']`,
 *    renaming `<email>'s Team` -> `Admin` (preserving custom team names) and
 *    claiming `admin_team_singleton` + `team_name`.
 * 2. Drops the legacy `team_singleton` unique-key lock.
 * 3. Creates a `memberships/<teamId>::<userId>` document for every non-virtual
 *    user with a `team`, sets `defaultTeam`, and marks members of the Admin
 *    team `isSuperuser: true`.
 */
export async function migrateV1ToV2MultiTeam(
  store: MetadataStore,
  now: () => Date = () => new Date(),
): Promise<{
  adminTeamId: string | null;
  membershipsEnsured: number;
  usersUpdated: number;
}> {
  const { kv, find } = store;
  const at = iso(now());

  // Key order is creation order, and paging keeps every read under the
  // 1,000-row find cap.
  const teamRows = await findAllPaged<unknown>(find, 'teams', {
    present: ['createdAt'],
  });
  const parsedTeams: { id: string; doc: TeamDoc }[] = [];
  for (const row of teamRows) {
    const parsed = TeamDocSchema.safeParse(row.value);
    if (parsed.success && !parsed.data.deletingAt) {
      parsedTeams.push({ id: row.key, doc: parsed.data });
    }
  }

  // Locate target Admin team: existing isAdminTeam, else legacy singleton owner, else oldest team.
  const singletonOwner = await resolveUnique(kv, 'team_singleton', []);
  let adminEntry =
    parsedTeams.find(t => t.doc.isAdminTeam) ??
    (singletonOwner
      ? parsedTeams.find(t => t.id === singletonOwner)
      : undefined) ??
    parsedTeams[0];

  if (adminEntry) {
    const shouldRenameToAdmin = LEGACY_DEFAULT_TEAM_NAME.test(
      adminEntry.doc.name.trim(),
    );
    const nextName = shouldRenameToAdmin ? 'Admin' : adminEntry.doc.name.trim();
    const nextRoles = adminEntry.doc.roleIds.includes('superuser')
      ? adminEntry.doc.roleIds
      : [...adminEntry.doc.roleIds, 'superuser'];

    if (
      !adminEntry.doc.isAdminTeam ||
      nextName !== adminEntry.doc.name ||
      nextRoles.length !== adminEntry.doc.roleIds.length
    ) {
      const updated: TeamDoc = {
        ...adminEntry.doc,
        name: nextName,
        isAdminTeam: true,
        roleIds: nextRoles,
        updatedAt: at,
      };
      await kv.upsert('teams', adminEntry.id, updated);
      adminEntry = { id: adminEntry.id, doc: updated };
    }

    await claimUnique(kv, 'admin_team_singleton', [], adminEntry.id, {
      now,
      ownerExists: async owner => (await kv.get('teams', owner)) != null,
    });
  }

  // Ensure every active team holds its `team_name` claim.
  for (const t of parsedTeams) {
    const currentName =
      adminEntry && t.id === adminEntry.id ? adminEntry.doc.name : t.doc.name;
    await claimUnique(
      kv,
      'team_name',
      [currentName.trim().toLowerCase()],
      t.id,
      {
        now,
        ownerExists: async owner => (await kv.get('teams', owner)) != null,
      },
    ).catch(() => {
      // Tolerate duplicate legacy names on custom setups without aborting upgrade.
    });
  }

  // Drop legacy `team_singleton` claim if present.
  if (singletonOwner) {
    await releaseUnique(kv, 'team_singleton', [], singletonOwner);
  }

  // Migrate human users -> memberships + defaultTeam + isSuperuser on Admin members.
  const userRows = await findAllPaged<unknown>(find, 'users', {
    present: ['team'],
    notTrue: ['isVirtual'],
  });

  let membershipsEnsured = 0;
  let usersUpdated = 0;

  for (const row of userRows) {
    const parsed = UserDocSchema.safeParse(row.value);
    if (!parsed.success || parsed.data.isVirtual) continue;
    const u = parsed.data;
    const targetTeam = u.defaultTeam ?? u.team;
    if (targetTeam) {
      const mKey = membershipKey(targetTeam, row.key);
      const existingM = await kv.get<MembershipDoc>('memberships', mKey);
      if (!existingM) {
        const mDoc: MembershipDoc = {
          teamId: targetTeam,
          userId: row.key,
          roleIds: [],
          origin: 'local',
          createdAt: u.createdAt,
        };
        await kv.upsert('memberships', mKey, mDoc);
        membershipsEnsured++;
      }
    }

    const shouldBeSuperuser =
      u.isSuperuser || Boolean(adminEntry && targetTeam === adminEntry.id);
    if (u.defaultTeam !== targetTeam || u.isSuperuser !== shouldBeSuperuser) {
      const nextUser: UserDoc = {
        ...u,
        defaultTeam: targetTeam,
        isSuperuser: shouldBeSuperuser,
        updatedAt: at,
      };
      await kv.upsert('users', row.key, nextUser);
      usersUpdated++;
    }
  }

  return {
    adminTeamId: adminEntry?.id ?? null,
    membershipsEnsured,
    usersUpdated,
  };
}
