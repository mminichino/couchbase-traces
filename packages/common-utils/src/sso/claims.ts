import { compileSafeUserRegex } from '@/fileUpload/logPatterns';

import type { ClaimMapping, GroupMappingRule, GroupMatchType } from './types';

export const SSO_ORIGIN_PREFIX = 'sso:';

export function ssoMembershipOrigin(providerId: string): string {
  return `${SSO_ORIGIN_PREFIX}${providerId}`;
}

export function isLocalMembershipOrigin(origin: string | undefined): boolean {
  return !origin || origin === 'local';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Reads a claim from an arbitrary JSON claims payload.
 * Checks an exact top-level key first (supporting URI-style claim names like
 * `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`), then
 * falls back to dot-separated nested path traversal (e.g. `realm_access.roles`).
 */
export function readClaimPath(
  claims: Record<string, unknown>,
  claimPath: string,
): unknown {
  if (!claimPath) return undefined;
  const topMap = new Map(Object.entries(claims));
  if (topMap.has(claimPath)) {
    return topMap.get(claimPath);
  }
  const segments = claimPath.split('.');
  let current: unknown = claims;
  for (const segment of segments) {
    if (!isPlainRecord(current)) {
      return undefined;
    }
    const entryMap = new Map(Object.entries(current));
    if (!entryMap.has(segment)) {
      return undefined;
    }
    current = entryMap.get(segment);
  }
  return current;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

export function normalizeClaimStringOrArray(
  value: unknown,
): string | string[] | undefined {
  if (Array.isArray(value)) {
    const items = value
      .map(asTrimmedString)
      .filter((v): v is string => v !== undefined);
    return items.length > 0 ? items : undefined;
  }
  const single = asTrimmedString(value);
  if (single !== undefined) return single;
  if (typeof value === 'boolean') return String(value);
  return undefined;
}

export function parseGroupsClaim(
  rawValue: unknown,
  delimiter?: string,
): string[] {
  const normalizeGroupItem = (g: string): string => {
    const trimmed = g.trim();
    // Keycloak group paths often start with a leading `/` (e.g. `/sre-team`);
    // preserve exact value AND strip a single leading slash only if callers match bare names?
    // Better: strip leading `/` ONLY when normalizing? Wait — what if an IdP sends `/org/team`?
    // Let's preserve `trimmed` AND handle optional leading `/` cleanly in `matchesGroupPattern`!
    return trimmed;
  };

  if (Array.isArray(rawValue)) {
    return [
      ...new Set(
        rawValue
          .map(asTrimmedString)
          .filter((v): v is string => v !== undefined)
          .map(normalizeGroupItem)
          .filter(Boolean),
      ),
    ];
  }
  if (typeof rawValue === 'string') {
    const sep = delimiter && delimiter.length > 0 ? delimiter : ',';
    return [
      ...new Set(rawValue.split(sep).map(normalizeGroupItem).filter(Boolean)),
    ];
  }
  return [];
}

export interface ExtractedIdentityClaims {
  subject: string | undefined;
  email: string | undefined;
  emailVerified: boolean;
  name: string | undefined;
  groups: string[];
  extraAttributes: Record<string, string | string[]>;
}

export function extractMappedClaims(
  claims: Record<string, unknown>,
  mapping: ClaimMapping,
): ExtractedIdentityClaims {
  const subject = asTrimmedString(readClaimPath(claims, mapping.subject));
  const rawEmail = asTrimmedString(readClaimPath(claims, mapping.email));
  const email = rawEmail?.toLowerCase();

  const rawVerified = readClaimPath(
    claims,
    mapping.emailVerified || 'email_verified',
  );
  const emailVerified =
    rawVerified === true ||
    (typeof rawVerified === 'string' && rawVerified.toLowerCase() === 'true');

  const name =
    asTrimmedString(readClaimPath(claims, mapping.name)) ??
    asTrimmedString(readClaimPath(claims, 'preferred_username'));

  const groups = parseGroupsClaim(
    readClaimPath(claims, mapping.groups),
    mapping.groupsDelimiter,
  );

  const extraAttrEntries: Array<[string, string | string[]]> = [];
  for (const [attrKey, claimPath] of Object.entries(
    mapping.extraAttributes ?? {},
  )) {
    const val = normalizeClaimStringOrArray(readClaimPath(claims, claimPath));
    if (val !== undefined) {
      extraAttrEntries.push([attrKey, val]);
    }
  }
  const extraAttributes: Record<string, string | string[]> =
    Object.fromEntries(extraAttrEntries);

  return {
    subject,
    email,
    emailVerified,
    name,
    groups,
    extraAttributes,
  };
}

/**
 * Linear-time glob matcher supporting `*` (zero or more chars) and `?` (one char)
 * without dynamic RegExp construction or backtracking risk.
 */
function matchGlob(text: string, pattern: string): boolean {
  let ti = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < text.length) {
    const pChar = pattern.charAt(pi);
    const tChar = text.charAt(ti);
    if (pi < pattern.length && (pChar === '?' || pChar === tChar)) {
      ti += 1;
      pi += 1;
    } else if (pi < pattern.length && pChar === '*') {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < pattern.length && pattern.charAt(pi) === '*') {
    pi += 1;
  }
  return pi === pattern.length;
}

/**
 * Tests whether an IdP group matches a configured group mapping rule.
 * Also handles Keycloak's leading-slash group path convention (`/devs` matches
 * `devs` when the pattern has no leading slash, while `/org/devs` matches
 * `/org/devs` or `/org/*`).
 */
export function matchesGroupPattern(
  idpGroup: string,
  pattern: string,
  matchType: GroupMatchType = 'exact',
): boolean {
  const candidates =
    idpGroup.startsWith('/') && !pattern.startsWith('/')
      ? [idpGroup, idpGroup.slice(1)]
      : [idpGroup];

  if (matchType === 'exact') {
    if (pattern.includes('*') || pattern.includes('?')) {
      return candidates.some(c => matchGlob(c, pattern));
    }
    return candidates.includes(pattern);
  }
  if (matchType === 'glob') {
    return candidates.some(c => matchGlob(c, pattern));
  }
  try {
    const re = compileSafeUserRegex(pattern, 'group pattern');
    return candidates.some(c => re.test(c));
  } catch {
    return false;
  }
}

export interface TargetTeamRoles {
  teamId: string;
  roleIds: string[];
}

export function computeTargetSsoMemberships(
  groups: readonly string[],
  rules: readonly GroupMappingRule[],
  options: {
    validTeamIds: ReadonlySet<string>;
    defaultTeamId?: string | null;
    defaultRoleIds?: readonly string[];
  },
): TargetTeamRoles[] {
  const byTeam = new Map<string, Set<string>>();

  for (const rule of rules) {
    if (!options.validTeamIds.has(rule.teamId)) continue;
    const matched = groups.some(g =>
      matchesGroupPattern(g, rule.groupPattern, rule.matchType),
    );
    if (!matched) continue;
    let roleSet = byTeam.get(rule.teamId);
    if (!roleSet) {
      roleSet = new Set<string>();
      byTeam.set(rule.teamId, roleSet);
    }
    for (const r of rule.roleIds) {
      roleSet.add(r);
    }
  }

  if (
    byTeam.size === 0 &&
    options.defaultTeamId &&
    options.validTeamIds.has(options.defaultTeamId)
  ) {
    byTeam.set(options.defaultTeamId, new Set(options.defaultRoleIds ?? []));
  }

  return [...byTeam.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([teamId, roles]) => ({
      teamId,
      roleIds: [...roles].sort(),
    }));
}

export interface MembershipSnapshot {
  teamId: string;
  roleIds: readonly string[];
  origin?: string;
}

export interface MembershipReconciliationDiff {
  toAdd: Array<{ teamId: string; roleIds: string[]; origin: string }>;
  toUpdate: Array<{
    teamId: string;
    previousRoleIds: string[];
    roleIds: string[];
    origin: string;
  }>;
  toRemove: Array<{ teamId: string; origin: string }>;
  resultingTeamIds: string[];
}

function sameRoleSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = [...new Set(a)].sort();
  const sb = [...new Set(b)].sort();
  if (sa.length !== sb.length) return false;
  return sa.join('\0') === sb.join('\0');
}

/**
 * Pure reconciliation planner for `origin: sso:<providerId>`.
 *
 * Invariants:
 * 1. Memberships whose `origin` is `'local'` (or `'sso:<otherProviderId>'`)
 *    are NEVER added to `toUpdate` or `toRemove`, and `toAdd` never collides
 *    with an existing membership in the same team.
 * 2. Memberships with `origin === 'sso:<providerId>'` are added, updated when
 *    their `roleIds` set changes, or removed when no longer mapped.
 * 3. `resultingTeamIds` lists all active teams the user will belong to after
 *    reconciliation (untouched non-provider memberships + target SSO teams).
 */
export function computeMembershipReconciliationDiff(
  existingMemberships: readonly MembershipSnapshot[],
  targetSsoMemberships: readonly TargetTeamRoles[],
  providerId: string,
  validTeamIds?: ReadonlySet<string>,
): MembershipReconciliationDiff {
  const originTag = ssoMembershipOrigin(providerId);
  const targetByTeam = new Map(
    targetSsoMemberships.map(t => [t.teamId, [...new Set(t.roleIds)].sort()]),
  );
  const existingByTeam = new Map(existingMemberships.map(m => [m.teamId, m]));

  const toAdd: MembershipReconciliationDiff['toAdd'] = [];
  const toUpdate: MembershipReconciliationDiff['toUpdate'] = [];
  const toRemove: MembershipReconciliationDiff['toRemove'] = [];
  const resultingTeams = new Set<string>();

  for (const existing of existingMemberships) {
    const normalizedOrigin = existing.origin || 'local';
    const isActiveTeam = validTeamIds
      ? validTeamIds.has(existing.teamId)
      : true;
    if (normalizedOrigin !== originTag) {
      // Never touch local or other-provider memberships!
      if (isActiveTeam) {
        resultingTeams.add(existing.teamId);
      }
      continue;
    }

    const desiredRoles = targetByTeam.get(existing.teamId);
    if (!desiredRoles || !isActiveTeam) {
      toRemove.push({ teamId: existing.teamId, origin: originTag });
    } else {
      resultingTeams.add(existing.teamId);
      if (!sameRoleSet(existing.roleIds, desiredRoles)) {
        toUpdate.push({
          teamId: existing.teamId,
          previousRoleIds: [...existing.roleIds],
          roleIds: desiredRoles,
          origin: originTag,
        });
      }
    }
  }

  for (const [teamId, desiredRoles] of targetByTeam) {
    if (validTeamIds && !validTeamIds.has(teamId)) continue;
    const existing = existingByTeam.get(teamId);
    if (!existing) {
      toAdd.push({
        teamId,
        roleIds: desiredRoles,
        origin: originTag,
      });
      resultingTeams.add(teamId);
    }
  }

  return {
    toAdd,
    toUpdate,
    toRemove,
    resultingTeamIds: [...resultingTeams].sort(),
  };
}
