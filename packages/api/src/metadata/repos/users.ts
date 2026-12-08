import { createHash } from 'node:crypto';

import type { OnboardingTaskId } from '@couchbase-traces/common-utils/dist/types';
import { v4 as uuidv4 } from 'uuid';

import {
  AUTH_ERRORS,
  hashPassword,
  UserExistsError,
} from '@/metadata/auth/password';
import { DuplicateKeyError } from '@/metadata/errors';
import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { removeMemberInTx } from '@/metadata/repos/memberTx';
import { iso, toDate } from '@/metadata/schemas/common';
import {
  type MembershipDoc,
  MembershipDocSchema,
  membershipKey,
} from '@/metadata/schemas/membership';
import {
  type IUser,
  type UserDisplay,
  type UserDoc,
  UserDocSchema,
  type UserWithSecret,
  type VirtualUserInput,
} from '@/metadata/schemas/user';
import { claimUnique, releaseUnique, resolveUnique } from '@/metadata/unique';
import { invalidatePrivilegeCache } from '@/rbac/privilegeCache';

export const ORG_API_KEY_PREFIX = 'cbt_org_';

export function hashOrgApiKey(key: string) {
  return createHash('sha256').update(key).digest('hex');
}

const EMAIL = 'user_email';
const ACCESS_KEY = 'user_access_key';

function toUser(id: Id, d: UserDoc): UserWithSecret {
  const defaultTeam = d.isVirtual ? d.team : (d.defaultTeam ?? d.team);
  return {
    ...d,
    _id: id,
    team: defaultTeam,
    defaultTeam,
    isSuperuser: d.isSuperuser ?? false,
    isDisabled: d.isDisabled ?? false,
    roleIds: d.roleIds ?? [],
    createdAt: toDate(d.createdAt),
    updatedAt: toDate(d.updatedAt),
    expiresAt: toDate(d.expiresAt),
    lastUsedAt: toDate(d.lastUsedAt),
    revokedAt: toDate(d.revokedAt),
    hasPasswordAuth: d.hash ? true : !d.ssoProvisioned,
  };
}

function withoutSecret(u: UserWithSecret): IUser {
  const { hash: _hash, ...rest } = u;
  return rest;
}

const isOrgKey = (d: UserDoc) =>
  d.isVirtual && d.createdBy != null && d.revokedAt == null;

export class UserRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  private readonly userExists = async (id: string) =>
    (await this.kv.get('users', id)) != null;

  private async insert(id: Id, doc: UserDoc): Promise<void> {
    try {
      await claimUnique(this.kv, EMAIL, [doc.email], id, {
        ownerExists: this.userExists,
      });
    } catch (err) {
      if (err instanceof DuplicateKeyError) throw new UserExistsError();
      throw err;
    }
    try {
      await claimUnique(this.kv, ACCESS_KEY, [doc.accessKey], id);
      await this.kv.insert('users', id, doc);
      await invalidatePrivilegeCache(this.kv);
    } catch (err) {
      await releaseUnique(this.kv, ACCESS_KEY, [doc.accessKey], id);
      await releaseUnique(this.kv, EMAIL, [doc.email], id);
      throw err;
    }
  }

  private newDoc(
    fields: Pick<UserDoc, 'email' | 'team'> & Partial<UserDoc>,
  ): UserDoc {
    const at = iso(this.now());
    const isVirtual = fields.isVirtual ?? false;
    return {
      accessKey: uuidv4(),
      isVirtual,
      isSuperuser: fields.isSuperuser ?? false,
      isDisabled: fields.isDisabled ?? false,
      roleIds: fields.roleIds ?? [],
      defaultTeam: isVirtual ? undefined : (fields.defaultTeam ?? fields.team),
      onboardingData: { completedTasks: [], isDismissed: false },
      createdAt: at,
      updatedAt: at,
      ...fields,
      email: fields.email.toLowerCase(),
    };
  }

  /** Registers a human user and creates their membership in `input.team`. */
  async register(
    input: {
      email: string;
      name?: string;
      team: Id;
      isSuperuser?: boolean;
      roleIds?: string[];
    },
    password: string,
  ): Promise<IUser> {
    if (!password) throw new Error(AUTH_ERRORS.missingPassword);
    if (!input.email) throw new Error(AUTH_ERRORS.missingUsername);
    const hash = await hashPassword(password);
    const id = newId(this.now());
    const doc = this.newDoc({
      email: input.email,
      ...(input.name ? { name: input.name } : {}),
      team: input.team,
      defaultTeam: input.team,
      isSuperuser: input.isSuperuser ?? false,
      hash,
    });
    await this.insert(id, doc);
    if (isValidId(input.team)) {
      const mDoc: MembershipDoc = {
        teamId: input.team,
        userId: id,
        roleIds: input.roleIds ?? [],
        origin: 'local',
        createdAt: doc.createdAt,
      };
      try {
        await this.kv.upsert(
          'memberships',
          membershipKey(input.team, id),
          mDoc,
        );
      } catch (err) {
        await this.remove(id);
        throw err;
      }
    }
    return withoutSecret(toUser(id, doc));
  }

  /**
   * JIT-provisions an SSO human user without a local password (`hash` omitted,
   * `ssoProvisioned: true` -> `hasPasswordAuth: false`). Memberships are
   * reconciled separately with `origin: sso:<providerId>`.
   */
  async createSsoUser(input: {
    email: string;
    name?: string;
    team: Id;
    attributes?: Record<string, string | string[]>;
  }): Promise<IUser> {
    if (!input.email) throw new Error(AUTH_ERRORS.missingUsername);
    const id = newId(this.now());
    const doc = this.newDoc({
      email: input.email,
      ...(input.name ? { name: input.name.trim() } : {}),
      team: input.team,
      defaultTeam: input.team,
      isSuperuser: false,
      ssoProvisioned: true,
      ...(input.attributes ? { attributes: input.attributes } : {}),
    });
    await this.insert(id, doc);
    return withoutSecret(toUser(id, doc));
  }

  async createVirtual(input: VirtualUserInput): Promise<IUser> {
    const id = newId(this.now());
    const doc = this.newDoc({
      email: input.email,
      name: input.name,
      team: input.teamId,
      isVirtual: true,
      roleIds: input.roleIds ?? [],
      ...(input.accessKey ? { accessKey: input.accessKey } : {}),
      ...(input.expiresAt !== undefined
        ? { expiresAt: input.expiresAt && iso(input.expiresAt) }
        : {}),
      ...(input.createdBy ? { createdBy: input.createdBy } : {}),
    });
    await this.insert(id, doc);
    return withoutSecret(toUser(id, doc));
  }

  async getByIdWithSecret(id: Id): Promise<UserWithSecret | null> {
    if (!isValidId(id)) return null;
    const doc = await getDoc(this.kv, UserDocSchema, 'users', id);
    return doc ? toUser(id, doc) : null;
  }

  async getById(id: Id): Promise<IUser | null> {
    const u = await this.getByIdWithSecret(id);
    return u ? withoutSecret(u) : null;
  }

  async getByEmailWithSecret(email: string): Promise<UserWithSecret | null> {
    const lower = email.toLowerCase();
    const id = await resolveUnique(this.kv, EMAIL, [lower]);
    const user = id == null ? null : await this.getByIdWithSecret(id);
    return user?.email === lower ? user : null;
  }

  async getByEmail(email: string): Promise<IUser | null> {
    const u = await this.getByEmailWithSecret(email);
    return u ? withoutSecret(u) : null;
  }

  async getByAccessKey(key: string, now = this.now()): Promise<IUser | null> {
    const orgKey = key.startsWith(ORG_API_KEY_PREFIX);
    const stored = orgKey ? hashOrgApiKey(key) : key;
    const id = await resolveUnique(this.kv, ACCESS_KEY, [stored]);
    if (id == null || !isValidId(id)) return null;
    const doc = await getDoc(this.kv, UserDocSchema, 'users', id);
    if (doc?.accessKey !== stored) return null;
    if (doc.isDisabled) return null;
    if (orgKey) {
      if (!isOrgKey(doc)) return null;
      if (doc.expiresAt != null && new Date(doc.expiresAt) <= now) return null;
    } else if (doc.isVirtual) {
      return null;
    }
    return withoutSecret(toUser(id, doc));
  }

  async listByTeam(teamId: Id): Promise<IUser[]> {
    if (!isValidId(teamId)) return [];
    const mRows = await this.deps.find.find<unknown>('memberships', {
      where: { teamId },
      orderBy: [{ field: 'userId', dir: 'asc' }],
    });
    const userIds = [
      ...new Set(
        mRows.flatMap(r => {
          const parsed = MembershipDocSchema.safeParse(r.value);
          return parsed.success && isValidId(parsed.data.userId)
            ? [parsed.data.userId]
            : [];
        }),
      ),
    ];
    if (userIds.length === 0) return [];
    const docs = await this.kv.getMany<unknown>('users', userIds);
    const out: IUser[] = [];
    for (const [id, raw] of docs) {
      const parsed = UserDocSchema.safeParse(raw);
      if (!parsed.success || parsed.data.isVirtual) continue;
      out.push(withoutSecret(toUser(id, parsed.data)));
    }
    return out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async countPeople(teamId: Id): Promise<number> {
    return (await this.listByTeam(teamId)).length;
  }

  /** Lists all non-virtual human users across the installation (Admin use). */
  async listAllPeople(): Promise<IUser[]> {
    const rows = await this.deps.find.find<unknown>('users', {
      present: ['team'],
      notTrue: ['isVirtual'],
      orderBy: [{ field: 'createdAt', dir: 'asc' }],
    });
    return parseRows(UserDocSchema, 'users', rows, (k, d) =>
      withoutSecret(toUser(k, d)),
    );
  }

  async listOrgKeys(teamId: Id): Promise<IUser[]> {
    const rows = await this.deps.find.find<unknown>('users', {
      where: { team: teamId, isVirtual: true },
      present: ['createdBy'],
      orderBy: [{ field: 'createdAt', dir: 'desc' }],
    });
    return parseRows(UserDocSchema, 'users', rows, (k, d) =>
      isOrgKey(d) ? [withoutSecret(toUser(k, d))] : [],
    ).flat();
  }

  async getDisplay(
    ids: (Id | null | undefined)[],
  ): Promise<Map<Id, UserDisplay>> {
    const valid = [...new Set(ids.filter((i): i is Id => isValidId(i)))];
    const docs = await this.kv.getMany<unknown>('users', valid);
    const out = new Map<Id, UserDisplay>();
    for (const [id, raw] of docs) {
      const parsed = UserDocSchema.safeParse(raw);
      if (!parsed.success) continue;
      out.set(id, {
        _id: id,
        email: parsed.data.email,
        ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
      });
    }
    return out;
  }

  /**
   * `privilege: false` marks writes that cannot change anyone's privileges
   * (last-used stamps, onboarding, credentials), so they do not bump the
   * cluster-wide epoch.
   */
  private async update(
    id: Id,
    fn: (cur: UserDoc) => UserDoc | null,
    o: { privilege?: boolean } = {},
  ): Promise<IUser | null> {
    if (!isValidId(id)) return null;
    let skipped = false;
    const res = await mutateDoc(this.kv, UserDocSchema, 'users', id, cur => {
      const next = fn(cur);
      skipped = next === null;
      return next && { ...next, updatedAt: iso(this.now()) };
    });
    if (res && !skipped) {
      if (o.privilege !== false) await invalidatePrivilegeCache(this.kv);
      return withoutSecret(toUser(id, res.after));
    }
    return null;
  }

  setDefaultTeam(id: Id, teamId: Id): Promise<IUser | null> {
    return this.update(id, cur =>
      cur.isVirtual ? null : { ...cur, team: teamId, defaultTeam: teamId },
    );
  }

  setSuperuser(id: Id, isSuperuser: boolean): Promise<IUser | null> {
    return this.update(id, cur =>
      cur.isVirtual ? null : { ...cur, isSuperuser },
    );
  }

  setDisabled(id: Id, isDisabled: boolean): Promise<IUser | null> {
    return this.update(id, cur =>
      cur.isVirtual ? null : { ...cur, isDisabled },
    );
  }

  setName(id: Id, name: string): Promise<IUser | null> {
    return this.update(id, cur =>
      cur.isVirtual ? null : { ...cur, name: name.trim() },
    );
  }

  setAttributes(
    id: Id,
    attributes: Record<string, string | string[]>,
  ): Promise<IUser | null> {
    return this.update(id, cur =>
      cur.isVirtual ? null : { ...cur, attributes },
    );
  }

  async rotateAccessKey(id: Id): Promise<IUser | null> {
    const accessKey = uuidv4();
    await claimUnique(this.kv, ACCESS_KEY, [accessKey], id);
    let previous: string | undefined;
    const user = await this.update(id, cur => {
      previous = cur.accessKey;
      return { ...cur, accessKey };
    });
    if (user == null) {
      await releaseUnique(this.kv, ACCESS_KEY, [accessKey], id);
      return null;
    }
    if (previous) await releaseUnique(this.kv, ACCESS_KEY, [previous], id);
    return user;
  }

  async setPassword(id: Id, password: string): Promise<IUser | null> {
    if (!password) throw new Error(AUTH_ERRORS.missingPassword);
    const hash = await hashPassword(password);
    return this.update(id, cur => ({ ...cur, hash }), { privilege: false });
  }

  async replacePasswordHash(id: Id, from: string, to: string): Promise<void> {
    await this.update(
      id,
      cur => (cur.hash === from ? { ...cur, hash: to } : null),
      { privilege: false },
    );
  }

  addOnboardingTask(id: Id, task: OnboardingTaskId): Promise<IUser | null> {
    return this.update(
      id,
      cur => ({
        ...cur,
        onboardingData: {
          ...cur.onboardingData,
          completedTasks: cur.onboardingData.completedTasks.includes(task)
            ? cur.onboardingData.completedTasks
            : [...cur.onboardingData.completedTasks, task],
        },
      }),
      { privilege: false },
    );
  }

  setOnboardingDismissed(id: Id, isDismissed: boolean): Promise<IUser | null> {
    return this.update(
      id,
      cur => ({
        ...cur,
        onboardingData: { ...cur.onboardingData, isDismissed },
      }),
      { privilege: false },
    );
  }

  async recordOnboardingTask(id: Id, task: OnboardingTaskId): Promise<void> {
    await this.update(
      id,
      cur =>
        cur.isVirtual || cur.onboardingData.completedTasks.includes(task)
          ? null
          : {
              ...cur,
              onboardingData: {
                ...cur.onboardingData,
                completedTasks: [...cur.onboardingData.completedTasks, task],
              },
            },
      { privilege: false },
    );
  }

  async touchLastUsed(id: Id, at: Date, staleBefore: Date): Promise<void> {
    await this.update(
      id,
      cur =>
        cur.lastUsedAt != null && new Date(cur.lastUsedAt) >= staleBefore
          ? null
          : { ...cur, lastUsedAt: iso(at) },
      { privilege: false },
    );
  }

  private updateOrgKey(teamId: Id, id: Id, fn: (cur: UserDoc) => UserDoc) {
    return this.update(id, cur =>
      cur.team === teamId && isOrgKey(cur) ? fn(cur) : null,
    );
  }

  setOrgKeyName(teamId: Id, id: Id, name: string): Promise<IUser | null> {
    return this.updateOrgKey(teamId, id, cur => ({ ...cur, name }));
  }

  setOrgKeyMeta(
    teamId: Id,
    id: Id,
    patch: { name?: string; roleIds?: string[] },
  ): Promise<IUser | null> {
    return this.updateOrgKey(teamId, id, cur => ({
      ...cur,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.roleIds !== undefined
        ? { roleIds: [...new Set(patch.roleIds)] }
        : {}),
    }));
  }

  revokeOrgKey(teamId: Id, id: Id, at: Date): Promise<IUser | null> {
    return this.updateOrgKey(teamId, id, cur => ({
      ...cur,
      revokedAt: iso(at),
    }));
  }

  async removeMember(
    teamId: Id,
    id: Id,
    heir: Id,
  ): Promise<'deleted' | 'not_found' | 'last_member'> {
    const outcome = await removeMemberInTx(this.deps.tx, {
      teamId,
      userId: id,
      heir,
      now: this.now(),
    });
    if (outcome === 'not_found' || outcome === 'last_member') return outcome;
    if (outcome.kind === 'deleted_user') {
      const iRows = await this.deps.find.find<unknown>('identities', {
        where: { userId: id },
      });
      for (const r of iRows) {
        await this.kv.remove('identities', r.key);
      }
      await releaseUnique(this.kv, ACCESS_KEY, [outcome.user.accessKey], id);
      await releaseUnique(this.kv, EMAIL, [outcome.user.email], id);
    }
    await invalidatePrivilegeCache(this.kv);
    return 'deleted';
  }

  async remove(id: Id): Promise<boolean> {
    const doc = await getDoc(this.kv, UserDocSchema, 'users', id);
    if (!doc) return false;
    const mRows = await this.deps.find.find<unknown>('memberships', {
      where: { userId: id },
    });
    for (const r of mRows) {
      await this.kv.remove('memberships', r.key);
    }
    const iRows = await this.deps.find.find<unknown>('identities', {
      where: { userId: id },
    });
    for (const r of iRows) {
      await this.kv.remove('identities', r.key);
    }
    await this.kv.remove('users', id);
    await releaseUnique(this.kv, ACCESS_KEY, [doc.accessKey], id);
    await releaseUnique(this.kv, EMAIL, [doc.email], id);
    await invalidatePrivilegeCache(this.kv);
    return true;
  }
}
