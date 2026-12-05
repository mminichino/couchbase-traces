import { type Id, isValidId } from '@/metadata/ids';
import { reassignAlertsInTx } from '@/metadata/repos/alertTx';
import { iso } from '@/metadata/schemas/common';
import {
  MembershipDocSchema,
  membershipKey,
} from '@/metadata/schemas/membership';
import { type UserDoc, UserDocSchema } from '@/metadata/schemas/user';
import type { MetaTransactions } from '@/metadata/types';

export type RemoveMemberTxOutcome =
  | 'not_found'
  | 'last_member'
  | { kind: 'removed_membership'; user: UserDoc }
  | { kind: 'deleted_user'; user: UserDoc };

/**
 * Removes a human user's membership in `teamId`, reassigning alerts they
 * created in `teamId` to `heir`. If `teamId` was their sole membership across
 * all teams, removes the user document too (preserving single-team cleanup so
 * the email/accessKey claims can be released). Rewrites `teams/<teamId>` so
 * concurrent removals conflict on the last-member check.
 */
export async function removeMemberInTx(
  tx: MetaTransactions,
  o: { teamId: Id; userId: Id; heir: Id; now: Date },
): Promise<RemoveMemberTxOutcome> {
  const { teamId, userId, heir, now } = o;
  if (!isValidId(teamId) || !isValidId(userId)) return 'not_found';
  const mKey = membershipKey(teamId, userId);

  return tx.run(async t => {
    const rawUser = await t.get<unknown>('users', userId);
    const doc = rawUser == null ? null : UserDocSchema.parse(rawUser);
    if (!doc || doc.isVirtual) return 'not_found' as const;

    const rawMembership = await t.get<unknown>('memberships', mKey);
    const hasLegacyTeamMatch =
      doc.team === teamId || doc.defaultTeam === teamId;
    if (rawMembership == null && !hasLegacyTeamMatch) {
      return 'not_found' as const;
    }

    const team = await t.get<unknown>('teams', teamId);
    if (team != null) await t.replace('teams', teamId, team);

    const teamMemberships = await t.find<unknown>('memberships', {
      where: { teamId },
      limit: 2,
    });
    if (rawMembership != null) {
      if (teamMemberships.length <= 1) return 'last_member' as const;
      await t.remove('memberships', mKey);
    } else {
      const legacyPeople = await t.find<unknown>('users', {
        where: { team: teamId, isVirtual: false },
        limit: 2,
      });
      if (legacyPeople.length <= 1) return 'last_member' as const;
    }

    await reassignAlertsInTx(t, teamId, userId, heir, now);

    const remainingRows = (
      await t.find<unknown>('memberships', {
        where: { userId },
      })
    ).filter(r => r.key !== mKey);

    if (remainingRows.length === 0) {
      await t.remove('users', userId);
      return { kind: 'deleted_user' as const, user: doc };
    }

    const nextTeamId = MembershipDocSchema.parse(remainingRows[0].value).teamId;
    if (doc.defaultTeam === teamId || doc.team === teamId) {
      const updated: UserDoc = {
        ...doc,
        team: nextTeamId,
        defaultTeam: nextTeamId,
        updatedAt: iso(now),
      };
      await t.replace('users', userId, updated);
      return { kind: 'removed_membership' as const, user: updated };
    }

    return { kind: 'removed_membership' as const, user: doc };
  });
}
