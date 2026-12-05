import type { TeamQuerySettingsUpdate } from '@couchbase-traces/common-utils/dist/types';
import { v4 as uuidv4 } from 'uuid';

import { AdminTeamProtectedError } from '@/metadata/errors';
import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso, toDate } from '@/metadata/schemas/common';
import { MembershipDocSchema } from '@/metadata/schemas/membership';
import {
  type ITeam,
  type TeamDoc,
  TeamDocSchema,
  type TeamInput,
} from '@/metadata/schemas/team';
import { claimUnique, releaseUnique, resolveUnique } from '@/metadata/unique';

const ADMIN_SINGLETON = 'admin_team_singleton';
const API_KEY = 'team_api_key';
const TEAM_NAME = 'team_name';

/**
 * Upper bound a concurrent caller waits for a newly claimed team document to
 * appear in KV before treating the claim as an abandoned crash remnant (D13).
 */
export const TEAM_CLAIM_WAIT_MS = 2000;

const normalizeName = (name: string) => name.trim().toLowerCase();

export function toTeam(id: Id, d: TeamDoc): ITeam {
  const { deletingAt, ...rest } = d;
  return {
    ...rest,
    _id: id,
    id,
    ...(deletingAt ? { deletingAt: toDate(deletingAt) } : {}),
    createdAt: toDate(d.createdAt),
    updatedAt: toDate(d.updatedAt),
  };
}

export class TeamRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  private readonly activeTeamExists = async (id: string) => {
    const raw = await getDoc(this.kv, TeamDocSchema, 'teams', id);
    return raw != null && !raw.deletingAt;
  };

  private readonly activeTeamAppears = async (id: string) => {
    const deadline = Date.now() + TEAM_CLAIM_WAIT_MS;
    for (let delay = 10; ; delay = Math.min(delay * 2, 200)) {
      if (await this.activeTeamExists(id)) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await new Promise(r => setTimeout(r, Math.min(delay, left)));
    }
  };

  /** True when at least one non-deleting team exists in the installation. */
  async exists(): Promise<boolean> {
    const teams = await this.listAll();
    return teams.length > 0;
  }

  /**
   * Creates the installation's initial Admin team on first-time setup.
   * Claims `admin_team_singleton` so concurrent `/register/password` requests
   * race safely and exactly one succeeds.
   */
  async createInitialAdmin(
    input: Omit<TeamInput, 'name'> & { name?: string } = {},
  ): Promise<ITeam> {
    const name = (input.name ?? 'Admin').trim() || 'Admin';
    const id = newId(this.now());
    await claimUnique(this.kv, ADMIN_SINGLETON, [], id, {
      ownerExists: this.activeTeamAppears,
      now: this.now,
    });
    try {
      return await this.insertTeam(id, {
        ...input,
        name,
        isAdminTeam: true,
        roleIds: input.roleIds ?? ['superuser'],
      });
    } catch (err) {
      await releaseUnique(this.kv, ADMIN_SINGLETON, [], id);
      throw err;
    }
  }

  /** Creates an additional workspace team (or non-singleton team in tests). */
  async create(input: TeamInput): Promise<ITeam> {
    const id = newId(this.now());
    return this.insertTeam(id, {
      ...input,
      name: input.name.trim(),
    });
  }

  private async insertTeam(id: Id, input: TeamInput): Promise<ITeam> {
    const at = iso(this.now());
    const doc: TeamDoc = {
      name: input.name,
      allowedAuthMethods: [],
      hookId: uuidv4(),
      apiKey: uuidv4(),
      collectorAuthenticationEnforced:
        input.collectorAuthenticationEnforced ?? false,
      isMetricsSeriesTableEnabled: false,
      isAdminTeam: input.isAdminTeam ?? false,
      roleIds: input.roleIds ?? (input.isAdminTeam ? ['superuser'] : ['admin']),
      createdAt: at,
      updatedAt: at,
    };
    await claimUnique(this.kv, TEAM_NAME, [normalizeName(doc.name)], id, {
      ownerExists: this.activeTeamAppears,
      now: this.now,
    });
    try {
      await claimUnique(this.kv, API_KEY, [doc.apiKey], id);
      await this.kv.insert('teams', id, doc);
    } catch (err) {
      await releaseUnique(this.kv, API_KEY, [doc.apiKey], id);
      await releaseUnique(this.kv, TEAM_NAME, [normalizeName(doc.name)], id);
      throw err;
    }
    return toTeam(id, doc);
  }

  /** Soft-marks a team as deleting and frees its name and API key claims. */
  async markDeleting(id: Id): Promise<ITeam | null> {
    if (!isValidId(id)) return null;
    const existing = await getDoc(this.kv, TeamDocSchema, 'teams', id);
    if (!existing || existing.deletingAt) return null;
    if (existing.isAdminTeam) throw new AdminTeamProtectedError();

    const deletingAt = iso(this.now());
    const res = await mutateDoc(this.kv, TeamDocSchema, 'teams', id, cur => {
      if (cur.isAdminTeam) throw new AdminTeamProtectedError();
      return { ...cur, deletingAt, updatedAt: deletingAt };
    });
    if (!res) return null;
    await releaseUnique(this.kv, API_KEY, [res.before.apiKey], id);
    await releaseUnique(
      this.kv,
      TEAM_NAME,
      [normalizeName(res.before.name)],
      id,
    );
    return toTeam(id, res.after);
  }

  /**
   * Removes the team document and its claims. Refuses to delete `isAdminTeam`
   * unless `allowAdminRollback` is explicitly passed (failed setup rollback).
   */
  async remove(
    id: Id,
    opts: { allowAdminRollback?: boolean } = {},
  ): Promise<boolean> {
    const doc = await getDoc(this.kv, TeamDocSchema, 'teams', id);
    if (!doc) return false;
    if (doc.isAdminTeam && !opts.allowAdminRollback) {
      throw new AdminTeamProtectedError();
    }
    await this.kv.remove('teams', id);
    await releaseUnique(this.kv, API_KEY, [doc.apiKey], id);
    await releaseUnique(this.kv, TEAM_NAME, [normalizeName(doc.name)], id);
    if (doc.isAdminTeam) {
      await releaseUnique(this.kv, ADMIN_SINGLETON, [], id);
    }
    return true;
  }

  async getAdminTeam(): Promise<ITeam | null> {
    const id = await resolveUnique(this.kv, ADMIN_SINGLETON, []);
    if (id != null) {
      const team = await this.getById(id);
      if (team?.isAdminTeam) return team;
    }
    const all = await this.listAll();
    return all.find(t => t.isAdminTeam) ?? null;
  }

  async getById(
    id: Id,
    opts: { includeDeleting?: boolean } = {},
  ): Promise<ITeam | null> {
    if (!isValidId(id)) return null;
    const doc = await getDoc(this.kv, TeamDocSchema, 'teams', id);
    if (!doc) return null;
    if (doc.deletingAt && !opts.includeDeleting) return null;
    return toTeam(id, doc);
  }

  async getByApiKey(apiKey: string): Promise<ITeam | null> {
    const id = await resolveUnique(this.kv, API_KEY, [apiKey]);
    const team = id == null ? null : await this.getById(id);
    return team?.apiKey === apiKey ? team : null;
  }

  async listAll(opts: { includeDeleting?: boolean } = {}): Promise<ITeam[]> {
    const rows = await this.deps.find.find<unknown>('teams', {
      present: ['createdAt'],
      orderBy: [{ field: 'createdAt', dir: 'asc' }],
    });
    const teams = parseRows(TeamDocSchema, 'teams', rows, toTeam);
    return opts.includeDeleting ? teams : teams.filter(t => !t.deletingAt);
  }

  async listForUser(userId: Id): Promise<ITeam[]> {
    if (!isValidId(userId)) return [];
    const mRows = await this.deps.find.find<unknown>('memberships', {
      where: { userId },
      orderBy: [{ field: 'teamId', dir: 'asc' }],
    });
    const teamIds = [
      ...new Set(
        mRows.flatMap(r => {
          const parsed = MembershipDocSchema.safeParse(r.value);
          return parsed.success && isValidId(parsed.data.teamId)
            ? [parsed.data.teamId]
            : [];
        }),
      ),
    ];
    if (teamIds.length === 0) return [];
    const docs = await this.kv.getMany<unknown>('teams', teamIds);
    const out: ITeam[] = [];
    for (const [id, raw] of docs) {
      const parsed = TeamDocSchema.safeParse(raw);
      if (!parsed.success || parsed.data.deletingAt) continue;
      out.push(toTeam(id, parsed.data));
    }
    return out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  private async update(
    id: Id,
    fn: (cur: TeamDoc) => TeamDoc,
  ): Promise<ITeam | null> {
    if (!isValidId(id)) return null;
    const res = await mutateDoc(this.kv, TeamDocSchema, 'teams', id, cur => {
      if (cur.deletingAt) return null;
      return { ...fn(cur), updatedAt: iso(this.now()) };
    });
    return res ? toTeam(id, res.after) : null;
  }

  async rotateApiKey(id: Id): Promise<ITeam | null> {
    const apiKey = uuidv4();
    await claimUnique(this.kv, API_KEY, [apiKey], id);
    let previous: string | undefined;
    const team = await this.update(id, cur => {
      previous = cur.apiKey;
      return { ...cur, apiKey };
    });
    if (team == null) {
      await releaseUnique(this.kv, API_KEY, [apiKey], id);
      return null;
    }
    if (previous) await releaseUnique(this.kv, API_KEY, [previous], id);
    return team;
  }

  async rename(id: Id, nextName: string): Promise<ITeam | null> {
    if (!isValidId(id)) return null;
    const trimmed = nextName.trim();
    const current = await getDoc(this.kv, TeamDocSchema, 'teams', id);
    if (!current || current.deletingAt) return null;
    const oldNorm = normalizeName(current.name);
    const newNorm = normalizeName(trimmed);
    if (oldNorm !== newNorm) {
      await claimUnique(this.kv, TEAM_NAME, [newNorm], id, {
        ownerExists: this.activeTeamExists,
        now: this.now,
      });
    }
    try {
      const updated = await this.update(id, cur => ({ ...cur, name: trimmed }));
      if (!updated) {
        if (oldNorm !== newNorm) {
          await releaseUnique(this.kv, TEAM_NAME, [newNorm], id);
        }
        return null;
      }
      if (oldNorm !== newNorm) {
        await releaseUnique(this.kv, TEAM_NAME, [oldNorm], id);
      }
      return updated;
    } catch (err) {
      if (oldNorm !== newNorm) {
        await releaseUnique(this.kv, TEAM_NAME, [newNorm], id);
      }
      throw err;
    }
  }

  setName(id: Id, name: string): Promise<ITeam | null> {
    return this.rename(id, name);
  }

  setRoles(id: Id, roleIds: string[]): Promise<ITeam | null> {
    return this.update(id, cur => {
      const deduped = [...new Set(roleIds)];
      if (cur.isAdminTeam && !deduped.includes('superuser')) {
        throw new AdminTeamProtectedError(
          'The Admin team must retain the superuser role',
        );
      }
      return { ...cur, roleIds: deduped };
    });
  }

  /** null removes a setting (Mongo `$unset`), undefined leaves it alone. */
  updateQuerySettings(
    id: Id,
    settings: TeamQuerySettingsUpdate,
  ): Promise<ITeam | null> {
    return this.update(id, cur => {
      const entries = Object.entries(settings);
      const unset = new Set(
        entries.filter(([, v]) => v === null).map(e => e[0]),
      );
      const merged = {
        ...cur,
        ...Object.fromEntries(entries.filter(([, v]) => v != null)),
      };
      return TeamDocSchema.parse(
        Object.fromEntries(
          Object.entries(merged).filter(([k]) => !unset.has(k)),
        ),
      );
    });
  }
}
