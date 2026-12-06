import { z } from 'zod';

import { type Id, isValidId } from '@/metadata/ids';
import { IsoDate, toDate } from '@/metadata/schemas/common';

export const MembershipDocSchema = z.object({
  teamId: z.string(),
  userId: z.string(),
  roleIds: z.array(z.string()).default([]),
  origin: z.string().default('local'),
  createdAt: IsoDate,
});

export type MembershipDoc = z.infer<typeof MembershipDocSchema>;

export type IMembership = {
  _id: string;
  teamId: Id;
  userId: Id;
  roleIds: string[];
  origin: string;
  createdAt: Date;
};

export function membershipKey(teamId: string, userId: string): string {
  if (!isValidId(teamId) || !isValidId(userId)) {
    throw new Error(`Invalid membership key parts: ${teamId}::${userId}`);
  }
  return `${teamId}::${userId}`;
}

export function toMembership(key: string, doc: MembershipDoc): IMembership {
  return {
    _id: key,
    teamId: doc.teamId,
    userId: doc.userId,
    roleIds: doc.roleIds,
    origin: doc.origin ?? 'local',
    createdAt: toDate(doc.createdAt),
  };
}
