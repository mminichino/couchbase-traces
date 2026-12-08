import {
  BUILT_IN_ROLE_LIST,
  type CreateRoleBody,
  getBuiltInRole,
  isBuiltInRoleId,
  type RoleDefinition,
  type UpdateRoleBody,
} from '@couchbase-traces/common-utils/dist/rbac';

import { BuiltInRoleImmutableError, ValidationError } from '@/metadata/errors';
import { type Id, isValidId, newId } from '@/metadata/ids';
import { pageCollection } from '@/metadata/migrations/paging';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso } from '@/metadata/schemas/common';
import { MembershipDocSchema } from '@/metadata/schemas/membership';
import {
  type IRole,
  type RoleDoc,
  RoleDocSchema,
  toRole,
} from '@/metadata/schemas/role';
import { TeamDocSchema } from '@/metadata/schemas/team';
import { UserDocSchema } from '@/metadata/schemas/user';
import { claimUnique, releaseUnique } from '@/metadata/unique';

const ROLE_NAME = 'role_name';
const normalizeName = (name: string) => name.trim().toLowerCase();

function builtInAsIRole(def: RoleDefinition): IRole {
  return {
    ...def,
    _id: def.id,
    createdBy: null,
    updatedBy: null,
  };
}

export class RoleRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  private readonly roleExists = async (id: string) =>
    (await this.kv.get('roles', id)) != null;

  async listCustom(): Promise<IRole[]> {
    const rows = await this.deps.find.find<unknown>('roles', {
      present: ['name'],
      orderBy: [{ field: 'name', dir: 'asc' }],
    });
    return parseRows(RoleDocSchema, 'roles', rows, toRole);
  }

  async listAll(): Promise<IRole[]> {
    const custom = await this.listCustom();
    return [...BUILT_IN_ROLE_LIST.map(builtInAsIRole), ...custom];
  }

  async getById(id: string): Promise<IRole | null> {
    if (isBuiltInRoleId(id)) {
      const builtIn = getBuiltInRole(id);
      return builtIn ? builtInAsIRole(builtIn) : null;
    }
    if (!isValidId(id)) return null;
    const doc = await getDoc(this.kv, RoleDocSchema, 'roles', id);
    return doc ? toRole(id, doc) : null;
  }

  async resolveMany(ids: readonly string[]): Promise<{
    roles: RoleDefinition[];
    missingIds: string[];
  }> {
    const uniqueIds = [...new Set(ids)];
    const roles: RoleDefinition[] = [];
    const missingIds: string[] = [];
    const customIds: string[] = [];

    for (const id of uniqueIds) {
      const builtIn = getBuiltInRole(id);
      if (builtIn) {
        roles.push(builtIn);
      } else if (isValidId(id)) {
        customIds.push(id);
      } else {
        missingIds.push(id);
      }
    }

    if (customIds.length > 0) {
      const docs = await this.kv.getMany<unknown>('roles', customIds);
      for (const cid of customIds) {
        const raw = docs.get(cid);
        const parsed = raw === undefined ? null : RoleDocSchema.safeParse(raw);
        if (parsed?.success) {
          roles.push(toRole(cid, parsed.data));
        } else {
          missingIds.push(cid);
        }
      }
    }

    return { roles, missingIds };
  }

  async create(
    input: CreateRoleBody,
    actorId: Id | null = null,
  ): Promise<IRole> {
    const trimmedName = input.name.trim();
    const norm = normalizeName(trimmedName);
    if (isBuiltInRoleId(norm)) {
      throw new ValidationError(
        `Role name "${trimmedName}" is reserved for a built-in role`,
      );
    }

    const id = newId(this.now());
    const at = iso(this.now());
    const doc: RoleDoc = {
      name: trimmedName,
      description: input.description ?? '',
      features: input.features,
      subFeatures: input.subFeatures,
      teamAdmin: input.teamAdmin,
      sourceGrants: input.sourceGrants,
      systemKeyspaces: input.systemKeyspaces ?? false,
      createdBy: actorId,
      updatedBy: actorId,
      createdAt: at,
      updatedAt: at,
    };

    await claimUnique(this.kv, ROLE_NAME, [norm], id, {
      ownerExists: this.roleExists,
      now: this.now,
    });
    try {
      await this.kv.insert('roles', id, doc);
    } catch (err) {
      await releaseUnique(this.kv, ROLE_NAME, [norm], id);
      throw err;
    }

    return toRole(id, doc);
  }

  async update(
    id: string,
    patch: UpdateRoleBody,
    actorId: Id | null = null,
  ): Promise<IRole | null> {
    if (isBuiltInRoleId(id)) {
      throw new BuiltInRoleImmutableError(id);
    }
    if (!isValidId(id)) return null;

    const current = await getDoc(this.kv, RoleDocSchema, 'roles', id);
    if (!current) return null;

    const nextName = patch.name ? patch.name.trim() : current.name;
    const oldNorm = normalizeName(current.name);
    const newNorm = normalizeName(nextName);

    if (isBuiltInRoleId(newNorm)) {
      throw new ValidationError(
        `Role name "${nextName}" is reserved for a built-in role`,
      );
    }

    if (oldNorm !== newNorm) {
      await claimUnique(this.kv, ROLE_NAME, [newNorm], id, {
        ownerExists: this.roleExists,
        now: this.now,
      });
    }

    try {
      const res = await mutateDoc(this.kv, RoleDocSchema, 'roles', id, cur => ({
        ...cur,
        ...(patch.name !== undefined ? { name: nextName } : {}),
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.features !== undefined ? { features: patch.features } : {}),
        ...(patch.subFeatures !== undefined
          ? { subFeatures: patch.subFeatures }
          : {}),
        ...(patch.teamAdmin !== undefined
          ? { teamAdmin: patch.teamAdmin }
          : {}),
        ...(patch.sourceGrants !== undefined
          ? { sourceGrants: patch.sourceGrants }
          : {}),
        ...(patch.systemKeyspaces !== undefined
          ? { systemKeyspaces: patch.systemKeyspaces }
          : {}),
        updatedBy: actorId,
        updatedAt: iso(this.now()),
      }));
      if (!res) {
        if (oldNorm !== newNorm) {
          await releaseUnique(this.kv, ROLE_NAME, [newNorm], id);
        }
        return null;
      }
      if (oldNorm !== newNorm) {
        await releaseUnique(this.kv, ROLE_NAME, [oldNorm], id);
      }
      return toRole(id, res.after);
    } catch (err) {
      if (oldNorm !== newNorm) {
        await releaseUnique(this.kv, ROLE_NAME, [newNorm], id);
      }
      throw err;
    }
  }

  async remove(id: string): Promise<boolean> {
    if (isBuiltInRoleId(id)) {
      throw new BuiltInRoleImmutableError(id);
    }
    if (!isValidId(id)) return false;

    const doc = await getDoc(this.kv, RoleDocSchema, 'roles', id);
    if (!doc) return false;

    await this.kv.remove('roles', id);
    await releaseUnique(this.kv, ROLE_NAME, [normalizeName(doc.name)], id);

    // Clean up any references to this deleted role on teams, memberships, and
    // virtual keys. Each collection is paged: a bare find stops at 1,000 rows
    // and would leave the role on every row after that.
    const teamRows = pageCollection<unknown>(this.deps.find, 'teams', {
      present: ['createdAt'],
    });
    const memberRows = pageCollection<unknown>(this.deps.find, 'memberships', {
      present: ['userId'],
    });
    const virtualRows = pageCollection<unknown>(this.deps.find, 'users', {
      where: { isVirtual: true },
      present: ['team'],
    });

    for await (const page of teamRows) {
      for (const row of page) {
        const parsed = TeamDocSchema.safeParse(row.value);
        if (parsed.success && parsed.data.roleIds.includes(id)) {
          await mutateDoc(this.kv, TeamDocSchema, 'teams', row.key, cur => ({
            ...cur,
            roleIds: cur.roleIds.filter(r => r !== id),
            updatedAt: iso(this.now()),
          }));
        }
      }
    }

    for await (const page of memberRows) {
      for (const row of page) {
        const parsed = MembershipDocSchema.safeParse(row.value);
        if (parsed.success && parsed.data.roleIds.includes(id)) {
          await mutateDoc(
            this.kv,
            MembershipDocSchema,
            'memberships',
            row.key,
            cur => ({
              ...cur,
              roleIds: cur.roleIds.filter(r => r !== id),
            }),
          );
        }
      }
    }

    for await (const page of virtualRows) {
      for (const row of page) {
        const parsed = UserDocSchema.safeParse(row.value);
        if (parsed.success && parsed.data.roleIds.includes(id)) {
          await mutateDoc(this.kv, UserDocSchema, 'users', row.key, cur => ({
            ...cur,
            roleIds: cur.roleIds.filter(r => r !== id),
            updatedAt: iso(this.now()),
          }));
        }
      }
    }

    return true;
  }
}
