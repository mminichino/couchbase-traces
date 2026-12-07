import { findAllPaged, pageCollection } from '@/metadata/migrations/paging';
import { iso } from '@/metadata/schemas/common';
import { RoleDocSchema } from '@/metadata/schemas/role';
import { TeamDocSchema } from '@/metadata/schemas/team';
import type { MetadataStore } from '@/metadata/types';

export const ROW_FILTER_REWRITTEN = 'rbac.role.row_filter.team_ids_rewritten';
export const ROW_FILTER_NEEDS_REVIEW = 'rbac.role.row_filter.needs_review';

const QUOTED_LITERAL = /'([^']*)'|"([^"]*)"/g;
const USER_TEAMS_PLACEHOLDER = /\{\{\s*user\.teams\s*\}\}/;

export type TeamNameIndex = {
  /** Names that belong to exactly one active team, case-sensitive. */
  unique: Map<string, string>;
  /** Names shared by several active teams; these cannot be rewritten safely. */
  ambiguous: Set<string>;
};

export function buildTeamNameIndex(
  teams: readonly { id: string; name: string }[],
): TeamNameIndex {
  const seen = new Map<string, string[]>();
  for (const t of teams) {
    seen.set(t.name, [...(seen.get(t.name) ?? []), t.id]);
  }
  const unique = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const [name, ids] of seen) {
    if (ids.length === 1) unique.set(name, ids[0]);
    else ambiguous.add(name);
  }
  return { unique, ambiguous };
}

export type FilterRewrite = {
  expression: string;
  rewritten: { name: string; id: string }[];
  ambiguousNames: string[];
  usesUserTeams: boolean;
};

/**
 * A comparison whose left side names a team field (`team`, `teamName`,
 * `ResourceAttributes.\`team\``), then an operator, then a literal or a list.
 * Only these literals are team names; `ServiceName = 'Ops'` must stay as is.
 */
const TEAM_COMPARISON =
  /([\w.`$]*team[\w.`$]*\s*(?:==?|!=|<>|:|\bNOT\s+IN\b|\bIN\b|\bLIKE\b)\s*)(\[[^\]]*\]|\([^)]*\)|'[^']*'|"[^"]*")/gi;

/**
 * Swaps quoted literals that are exactly a team's name for its immutable id,
 * but only where they are compared with a team-named field. `{{user.teams}}`
 * is left alone, but reported: it used to expand to names as well as ids, so a
 * filter comparing it with name-tagged data now needs a human to confirm which
 * field holds ids.
 */
export function rewriteTeamNames(
  expression: string,
  index: TeamNameIndex,
): FilterRewrite {
  const rewritten: FilterRewrite['rewritten'] = [];
  const ambiguousNames = new Set<string>();
  const swapLiterals = (rhs: string) =>
    rhs.replace(QUOTED_LITERAL, (whole, single?: string, double?: string) => {
      const value = single ?? double ?? '';
      const quote = single !== undefined ? "'" : '"';
      const id = index.unique.get(value);
      if (id) {
        rewritten.push({ name: value, id });
        return `${quote}${id}${quote}`;
      }
      if (index.ambiguous.has(value)) ambiguousNames.add(value);
      return whole;
    });
  const next = expression.replace(
    TEAM_COMPARISON,
    (_whole, lhs: string, rhs: string) => `${lhs}${swapLiterals(rhs)}`,
  );
  return {
    expression: next,
    rewritten,
    ambiguousNames: [...ambiguousNames],
    usesUserTeams: USER_TEAMS_PLACEHOLDER.test(expression),
  };
}

/**
 * M10: row filters must key on immutable team ids so renaming a team never
 * changes what a filter matches. Rewrites literal team names to ids where the
 * name is unambiguous, and writes an audit entry for every role it rewrote or
 * could not resolve (`{{user.teams}}` filters, duplicate names).
 */
export async function migrateRowFiltersToTeamIds(
  store: MetadataStore,
  now: () => Date = () => new Date(),
): Promise<{ rolesRewritten: number; rolesFlagged: number }> {
  const teamRows = await findAllPaged<unknown>(store.find, 'teams', {
    present: ['createdAt'],
  });
  const teams = teamRows.flatMap(row => {
    const parsed = TeamDocSchema.safeParse(row.value);
    return parsed.success && !parsed.data.deletingAt
      ? [{ id: row.key, name: parsed.data.name }]
      : [];
  });
  const index = buildTeamNameIndex(teams);

  let rolesRewritten = 0;
  let rolesFlagged = 0;
  for await (const page of pageCollection<unknown>(store.find, 'roles', {
    present: ['name'],
  })) {
    for (const row of page) {
      const parsed = RoleDocSchema.safeParse(row.value);
      if (!parsed.success) continue;
      const doc = parsed.data;
      const rewrites: FilterRewrite['rewritten'] = [];
      const flagged = new Set<string>();
      let changed = false;
      const sourceGrants = doc.sourceGrants.map(grant => {
        if (!grant.rowFilter) return grant;
        const r = rewriteTeamNames(grant.rowFilter.expression, index);
        rewrites.push(...r.rewritten);
        if (r.usesUserTeams) flagged.add('uses {{user.teams}}');
        for (const n of r.ambiguousNames) {
          flagged.add(`team name "${n}" is shared by several teams`);
        }
        if (r.expression === grant.rowFilter.expression) return grant;
        changed = true;
        return {
          ...grant,
          rowFilter: { ...grant.rowFilter, expression: r.expression },
        };
      });
      if (changed) {
        await store.kv.upsert('roles', row.key, {
          ...doc,
          sourceGrants,
          updatedAt: iso(now()),
        });
        rolesRewritten += 1;
        await store.auditLogs.append({
          actorType: 'system',
          action: ROW_FILTER_REWRITTEN,
          outcome: 'allow',
          targetType: 'role',
          targetId: row.key,
          details: { roleName: doc.name, rewrites },
        });
      }
      if (flagged.size > 0) {
        rolesFlagged += 1;
        await store.auditLogs.append({
          actorType: 'system',
          action: ROW_FILTER_NEEDS_REVIEW,
          outcome: 'error',
          targetType: 'role',
          targetId: row.key,
          details: {
            roleName: doc.name,
            reasons: [...flagged],
            guidance:
              'Team placeholders now expand to team IDs only. Confirm the compared field holds team IDs, not team names.',
          },
        });
      }
    }
  }
  return { rolesRewritten, rolesFlagged };
}
