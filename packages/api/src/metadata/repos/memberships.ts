import { DuplicateKeyError } from '@/metadata/errors';
import { type Id, isValidId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso } from '@/metadata/schemas/common';
import {
  type IMembership,
  type MembershipDoc,
  MembershipDocSchema,
  membershipKey,
  toMembership,
} from '@/metadata/schemas/membership';

export class MembershipRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  async get(teamId: Id, userId: Id): Promise<IMembership | null> {
    if (!isValidId(teamId) || !isValidId(userId)) return null;
    const key = membershipKey(teamId, userId);
    const doc = await getDoc(this.kv, MembershipDocSchema, 'memberships', key);
    return doc ? toMembership(key, doc) : null;
  }

  async isMember(teamId: Id, userId: Id): Promise<boolean> {
    return (await this.get(teamId, userId)) != null;
  }

  /** Idempotent: inserting an existing (teamId, userId) returns the stored membership. */
  async add(input: {
    teamId: Id;
    userId: Id;
    roleIds?: string[];
    origin?: string;
  }): Promise<IMembership> {
    const key = membershipKey(input.teamId, input.userId);
    const existing = await this.get(input.teamId, input.userId);
    if (existing) {
      if (input.roleIds && input.roleIds.length > 0) {
        const merged = [...new Set([...existing.roleIds, ...input.roleIds])];
        if (merged.length !== existing.roleIds.length) {
          return (await this.setRoles(input.teamId, input.userId, merged))!;
        }
      }
      return existing;
    }
    const doc: MembershipDoc = {
      teamId: input.teamId,
      userId: input.userId,
      roleIds: input.roleIds ?? [],
      origin: input.origin ?? 'local',
      createdAt: iso(this.now()),
    };
    try {
      await this.kv.insert('memberships', key, doc);
      return toMembership(key, doc);
    } catch (err) {
      if (err instanceof DuplicateKeyError) {
        const raced = await this.get(input.teamId, input.userId);
        if (raced) return raced;
      }
      throw err;
    }
  }

  async setRoles(
    teamId: Id,
    userId: Id,
    roleIds: string[],
  ): Promise<IMembership | null> {
    if (!isValidId(teamId) || !isValidId(userId)) return null;
    const key = membershipKey(teamId, userId);
    const res = await mutateDoc(
      this.kv,
      MembershipDocSchema,
      'memberships',
      key,
      cur => ({
        ...cur,
        roleIds: [...new Set(roleIds)],
      }),
    );
    return res ? toMembership(key, res.after) : null;
  }

  async remove(teamId: Id, userId: Id): Promise<boolean> {
    if (!isValidId(teamId) || !isValidId(userId)) return false;
    return this.kv.remove('memberships', membershipKey(teamId, userId));
  }

  async listByUser(userId: Id): Promise<IMembership[]> {
    if (!isValidId(userId)) return [];
    const rows = await this.deps.find.find<unknown>('memberships', {
      where: { userId },
      orderBy: [{ field: 'teamId', dir: 'asc' }],
    });
    return parseRows(MembershipDocSchema, 'memberships', rows, toMembership);
  }

  async listByTeam(teamId: Id): Promise<IMembership[]> {
    if (!isValidId(teamId)) return [];
    const rows = await this.deps.find.find<unknown>('memberships', {
      where: { teamId },
      orderBy: [{ field: 'userId', dir: 'asc' }],
    });
    return parseRows(MembershipDocSchema, 'memberships', rows, toMembership);
  }

  async countByTeam(teamId: Id): Promise<number> {
    if (!isValidId(teamId)) return 0;
    return this.deps.find.count('memberships', { where: { teamId } });
  }

  async removeAllForTeam(teamId: Id): Promise<number> {
    const items = await this.listByTeam(teamId);
    let removed = 0;
    for (const m of items) {
      if (await this.kv.remove('memberships', m._id)) removed++;
    }
    return removed;
  }

  async removeByOrigin(origin: string): Promise<number> {
    if (!origin) return 0;
    const rows = await this.deps.find.find<unknown>('memberships', {
      where: { origin },
      orderBy: [{ field: 'teamId', dir: 'asc' }],
    });
    let removed = 0;
    for (const r of rows) {
      if (await this.kv.remove('memberships', r.key)) removed++;
    }
    return removed;
  }
}
