import {
  buildFeaturesMap,
  BUILT_IN_ROLES,
  createFeaturesMap,
} from './builtInRoles';
import {
  DATA_PRIVILEGES,
  type DataPrivilege,
  type EffectivePrivileges,
  FEATURE_KEYS,
  type FeatureKey,
  type FeatureLevel,
  type FeaturesMap,
  type FieldGrant,
  type PrincipalContext,
  type RoleDefinition,
  type RowFilterSpec,
  type SourceGrant,
  SUB_FEATURE_KEYS,
  type SubFeatureKey,
  type SubFeatures,
} from './privileges';

const LEVEL_RANK: Readonly<Record<FeatureLevel, number>> = {
  none: 0,
  read: 1,
  all: 2,
};

function levelRank(level: FeatureLevel): number {
  switch (level) {
    case 'all':
      return LEVEL_RANK.all;
    case 'read':
      return LEVEL_RANK.read;
    case 'none':
      return LEVEL_RANK.none;
  }
}

export function maxFeatureLevel(
  a: FeatureLevel,
  b: FeatureLevel,
): FeatureLevel {
  return levelRank(a) >= levelRank(b) ? a : b;
}

export function minFeatureLevel(
  a: FeatureLevel,
  b: FeatureLevel,
): FeatureLevel {
  return levelRank(a) <= levelRank(b) ? a : b;
}

export function getFeatureLevel(
  features: FeaturesMap,
  key: FeatureKey,
): FeatureLevel {
  // Explicit switch avoids dynamic property indexing lint warnings while
  // keeping exhaustive compile-time safety across all FeatureKey values.
  switch (key) {
    case 'search':
      return features.search;
    case 'charts':
      return features.charts;
    case 'dashboards':
      return features.dashboards;
    case 'traces':
      return features.traces;
    case 'sessions':
      return features.sessions;
    case 'presetViews':
      return features.presetViews;
    case 'alerts':
      return features.alerts;
    case 'webhooks':
      return features.webhooks;
    case 'sources':
      return features.sources;
    case 'apiKeys':
      return features.apiKeys;
    case 'ai':
      return features.ai;
    case 'mcp':
      return features.mcp;
    case 'clusterMonitor':
      return features.clusterMonitor;
    case 'iac':
      return features.iac;
    case 'fileUpload':
      return features.fileUpload;
    case 'rawQuery':
      return features.rawQuery;
  }
}

export function getSubFeatureValue(
  subFeatures: SubFeatures,
  key: SubFeatureKey,
): boolean {
  switch (key) {
    case 'searchExportData':
      return subFeatures.searchExportData;
    case 'dashboardsExportData':
      return subFeatures.dashboardsExportData;
    case 'dashboardsExportPdf':
      return subFeatures.dashboardsExportPdf;
  }
}

export const EMPTY_EFFECTIVE_PRIVILEGES: EffectivePrivileges = {
  superuser: false,
  roleIds: [],
  features: buildFeaturesMap('none'),
  subFeatures: {
    searchExportData: false,
    dashboardsExportData: false,
    dashboardsExportPdf: false,
  },
  teamAdmin: {
    manageTeam: false,
    manageSecurity: false,
  },
  sourceGrants: [],
  systemKeyspaces: false,
};

export const SUPERUSER_EFFECTIVE_PRIVILEGES: EffectivePrivileges = {
  superuser: true,
  roleIds: ['superuser'],
  features: BUILT_IN_ROLES.superuser.features,
  subFeatures: { ...BUILT_IN_ROLES.superuser.subFeatures },
  teamAdmin: { ...BUILT_IN_ROLES.superuser.teamAdmin },
  sourceGrants: BUILT_IN_ROLES.superuser.sourceGrants.map(g => ({
    ...g,
    sourcePatterns: [...g.sourcePatterns],
    privileges: [...g.privileges],
  })),
  systemKeyspaces: true,
};

export function unionRoleDefinitions(
  roles: readonly RoleDefinition[],
): EffectivePrivileges {
  if (roles.length === 0) {
    return {
      ...EMPTY_EFFECTIVE_PRIVILEGES,
      features: { ...EMPTY_EFFECTIVE_PRIVILEGES.features },
      subFeatures: { ...EMPTY_EFFECTIVE_PRIVILEGES.subFeatures },
      teamAdmin: { ...EMPTY_EFFECTIVE_PRIVILEGES.teamAdmin },
      sourceGrants: [],
    };
  }

  const roleIds = [...new Set(roles.map(r => r.id))];
  const isSuper = roles.some(r => r.superuser || r.id === 'superuser');
  if (isSuper) {
    return {
      ...SUPERUSER_EFFECTIVE_PRIVILEGES,
      roleIds: roleIds.includes('superuser')
        ? roleIds
        : ['superuser', ...roleIds],
    };
  }

  const features = createFeaturesMap(key => {
    let best: FeatureLevel = 'none';
    for (const r of roles) {
      best = maxFeatureLevel(best, getFeatureLevel(r.features, key));
    }
    return best;
  });

  const subFeatures: SubFeatures = {
    searchExportData: roles.some(r => r.subFeatures.searchExportData),
    dashboardsExportData: roles.some(r => r.subFeatures.dashboardsExportData),
    dashboardsExportPdf: roles.some(r => r.subFeatures.dashboardsExportPdf),
  };

  const teamAdmin = {
    manageTeam: roles.some(r => r.teamAdmin.manageTeam),
    manageSecurity: roles.some(r => r.teamAdmin.manageSecurity),
  };

  const sourceGrants: SourceGrant[] = roles.flatMap(r => r.sourceGrants);
  const systemKeyspaces = roles.some(r => r.systemKeyspaces);

  return {
    superuser: false,
    roleIds,
    features,
    subFeatures,
    teamAdmin,
    sourceGrants,
    systemKeyspaces,
  };
}

/**
 * Safe linear O(N*M) wildcard matcher supporting `*` (any 0+ characters).
 * Never compiles untrusted patterns into `RegExp`.
 */
export function matchLinearWildcard(
  pattern: string,
  target: string,
  opts?: { caseInsensitive?: boolean },
): boolean {
  const rawPat = pattern.trim();
  const rawStr = target.trim();
  const pat = opts?.caseInsensitive ? rawPat.toLowerCase() : rawPat;
  const str = opts?.caseInsensitive ? rawStr.toLowerCase() : rawStr;
  if (!pat) return false;
  if (pat === '*') return true;

  let pIdx = 0;
  let sIdx = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (sIdx < str.length) {
    if (pIdx < pat.length && pat.charCodeAt(pIdx) === str.charCodeAt(sIdx)) {
      pIdx++;
      sIdx++;
    } else if (pIdx < pat.length && pat.charAt(pIdx) === '*') {
      starIdx = pIdx;
      matchIdx = sIdx;
      pIdx++;
    } else if (starIdx !== -1) {
      pIdx = starIdx + 1;
      matchIdx++;
      sIdx = matchIdx;
    } else {
      return false;
    }
  }

  while (pIdx < pat.length && pat.charAt(pIdx) === '*') {
    pIdx++;
  }

  return pIdx === pat.length;
}

export function matchSourcePattern(pattern: string, target: string): boolean {
  return matchLinearWildcard(pattern, target, { caseInsensitive: true });
}

export function slugifySourceName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function expandDataPrivileges(
  privs: readonly DataPrivilege[],
): Set<DataPrivilege> {
  const out = new Set<DataPrivilege>(privs);
  // `write` includes `createDoc` per privilege specification (§3.3).
  if (out.has('write')) {
    out.add('createDoc');
  }
  return out;
}

export interface ResolvedSourceAccess {
  matched: boolean;
  privileges: Set<DataPrivilege>;
  /** True when at least one matching grant has no rowFilter (full row access). */
  unrestrictedRows: boolean;
  rowFilters: RowFilterSpec[];
  /** True when at least one matching grant has no fieldGrant (full field access). */
  unrestrictedFields: boolean;
  fieldGrants: FieldGrant[];
}

export function resolveSourceAccess(
  eff: EffectivePrivileges,
  source: { id: string; alias?: string | null; name: string },
): ResolvedSourceAccess {
  if (eff.superuser) {
    return {
      matched: true,
      privileges: new Set(DATA_PRIVILEGES),
      unrestrictedRows: true,
      rowFilters: [],
      unrestrictedFields: true,
      fieldGrants: [],
    };
  }

  const candidates = [
    source.id,
    source.alias ?? '',
    source.name,
    slugifySourceName(source.name),
  ].filter(Boolean);

  const privileges = new Set<DataPrivilege>();
  let matched = false;
  let unrestrictedRows = false;
  let unrestrictedFields = false;
  const rowFilters: RowFilterSpec[] = [];
  const fieldGrants: FieldGrant[] = [];

  for (const grant of eff.sourceGrants) {
    const grantMatches = grant.sourcePatterns.some(pat =>
      candidates.some(target => matchSourcePattern(pat, target)),
    );
    if (!grantMatches) continue;

    matched = true;
    for (const p of expandDataPrivileges(grant.privileges)) {
      privileges.add(p);
    }

    if (grant.rowFilter) {
      rowFilters.push(grant.rowFilter);
    } else {
      unrestrictedRows = true;
    }

    if (grant.fieldGrant) {
      fieldGrants.push(grant.fieldGrant);
    } else {
      unrestrictedFields = true;
    }
  }

  const isRestricted = !unrestrictedRows || !unrestrictedFields;
  if (isRestricted) {
    // Per Phase A4 specification, a user restricted on a source can only hold
    // `read` and `createDoc` privileges on it (never `write`, `delete`, or `manage`).
    privileges.delete('write');
    privileges.delete('delete');
    privileges.delete('manage');
  }

  return {
    matched,
    privileges,
    unrestrictedRows,
    rowFilters: unrestrictedRows ? [] : rowFilters,
    unrestrictedFields,
    fieldGrants: unrestrictedFields ? [] : fieldGrants,
  };
}

export function dataPrivilegesFor(
  eff: EffectivePrivileges,
  sourceOrAlias: string | { id: string; alias?: string | null; name: string },
): DataPrivilege[] {
  const target =
    typeof sourceOrAlias === 'string'
      ? {
          id: sourceOrAlias,
          alias: sourceOrAlias,
          name: sourceOrAlias,
        }
      : sourceOrAlias;
  return [...resolveSourceAccess(eff, target).privileges];
}

export function hasDataPrivilege(
  eff: EffectivePrivileges,
  sourceOrAlias: string | { id: string; alias?: string | null; name: string },
  required: DataPrivilege,
): boolean {
  const target =
    typeof sourceOrAlias === 'string'
      ? {
          id: sourceOrAlias,
          alias: sourceOrAlias,
          name: sourceOrAlias,
        }
      : sourceOrAlias;
  return resolveSourceAccess(eff, target).privileges.has(required);
}

export function intersectEffectivePrivileges(
  a: EffectivePrivileges,
  b: EffectivePrivileges,
): EffectivePrivileges {
  if (a.superuser && b.superuser) {
    return {
      ...SUPERUSER_EFFECTIVE_PRIVILEGES,
      roleIds: [...new Set([...a.roleIds, ...b.roleIds])],
    };
  }
  if (b.superuser) {
    return a;
  }
  if (a.superuser) {
    return {
      ...b,
      roleIds: [...a.roleIds],
    };
  }

  const features = createFeaturesMap(key =>
    minFeatureLevel(
      getFeatureLevel(a.features, key),
      getFeatureLevel(b.features, key),
    ),
  );

  const subFeatures: SubFeatures = {
    searchExportData:
      a.subFeatures.searchExportData && b.subFeatures.searchExportData,
    dashboardsExportData:
      a.subFeatures.dashboardsExportData && b.subFeatures.dashboardsExportData,
    dashboardsExportPdf:
      a.subFeatures.dashboardsExportPdf && b.subFeatures.dashboardsExportPdf,
  };

  const teamAdmin = {
    manageTeam: a.teamAdmin.manageTeam && b.teamAdmin.manageTeam,
    manageSecurity: a.teamAdmin.manageSecurity && b.teamAdmin.manageSecurity,
  };

  // Intersect source grants conservatively: keep each grant in `a` restricted
  // to privileges also granted by `b` on every pattern in that grant.
  const sourceGrants: SourceGrant[] = [];
  for (const grant of a.sourceGrants) {
    const aExpanded = expandDataPrivileges(grant.privileges);
    const allowedPrivs = DATA_PRIVILEGES.filter(
      priv =>
        aExpanded.has(priv) &&
        grant.sourcePatterns.every(pat => {
          if (pat === '*') {
            return b.sourceGrants.some(
              bg =>
                bg.sourcePatterns.includes('*') &&
                expandDataPrivileges(bg.privileges).has(priv) &&
                (!bg.rowFilter ||
                  (grant.rowFilter != null &&
                    bg.rowFilter.language === grant.rowFilter.language &&
                    bg.rowFilter.expression === grant.rowFilter.expression)) &&
                (!bg.fieldGrant ||
                  (grant.fieldGrant != null &&
                    JSON.stringify(bg.fieldGrant) ===
                      JSON.stringify(grant.fieldGrant))),
            );
          }
          if (!hasDataPrivilege(b, pat, priv)) return false;
          const bAccess = resolveSourceAccess(b, {
            id: pat,
            alias: pat,
            name: pat,
          });
          const rowOk =
            bAccess.unrestrictedRows ||
            (grant.rowFilter != null &&
              bAccess.rowFilters.some(
                brf =>
                  brf.language === grant.rowFilter!.language &&
                  brf.expression === grant.rowFilter!.expression,
              ));
          const fieldOk =
            bAccess.unrestrictedFields ||
            (grant.fieldGrant != null &&
              bAccess.fieldGrants.some(
                bfg => JSON.stringify(bfg) === JSON.stringify(grant.fieldGrant),
              ));
          return rowOk && fieldOk;
        }),
    );
    if (allowedPrivs.length > 0) {
      sourceGrants.push({
        ...grant,
        privileges: allowedPrivs,
      });
    }
  }

  return {
    superuser: false,
    roleIds: [...a.roleIds],
    features,
    subFeatures,
    teamAdmin,
    sourceGrants,
    systemKeyspaces: a.systemKeyspaces && b.systemKeyspaces,
  };
}

export function resolveEffectivePrivileges(params: {
  principal: PrincipalContext;
  teamRoles: readonly RoleDefinition[];
  membershipRoles: readonly RoleDefinition[];
  orgKeyRoleCap?: readonly RoleDefinition[];
  creatorEffective?: EffectivePrivileges;
}): EffectivePrivileges {
  const {
    principal,
    teamRoles,
    membershipRoles,
    orgKeyRoleCap,
    creatorEffective,
  } = params;

  let effective: EffectivePrivileges;

  if (orgKeyRoleCap !== undefined) {
    // Organization API key: base privileges come strictly from the key's roles,
    // then intersected with the creator's current effective privileges.
    effective = unionRoleDefinitions(orgKeyRoleCap);
    if (creatorEffective) {
      effective = intersectEffectivePrivileges(effective, creatorEffective);
    }
    return { ...effective, principal };
  }

  if (principal.isSuperuser) {
    const combinedIds = [
      'superuser',
      ...new Set([...teamRoles, ...membershipRoles].map(r => r.id)),
    ];
    return {
      ...SUPERUSER_EFFECTIVE_PRIVILEGES,
      roleIds: [...new Set(combinedIds)],
      principal,
    };
  }

  effective = unionRoleDefinitions([...teamRoles, ...membershipRoles]);
  if (creatorEffective) {
    effective = intersectEffectivePrivileges(effective, creatorEffective);
  }
  return { ...effective, principal };
}

export function hasFeature(
  eff: EffectivePrivileges | null | undefined,
  feature: FeatureKey,
  minLevel: 'read' | 'all',
): boolean {
  if (!eff) return false;
  if (eff.superuser) return true;
  return (
    levelRank(getFeatureLevel(eff.features, feature)) >= levelRank(minLevel)
  );
}

export const can = hasFeature;

export function hasSubFeature(
  eff: EffectivePrivileges | null | undefined,
  subFeature: SubFeatureKey,
): boolean {
  if (!eff) return false;
  if (eff.superuser) return true;
  return getSubFeatureValue(eff.subFeatures, subFeature);
}

export function canManageTeam(
  eff: EffectivePrivileges | null | undefined,
): boolean {
  if (!eff) return false;
  return eff.superuser || eff.teamAdmin.manageTeam;
}

export function canManageSecurity(
  eff: EffectivePrivileges | null | undefined,
): boolean {
  if (!eff) return false;
  return eff.superuser || eff.teamAdmin.manageSecurity;
}

/**
 * Checks that `candidate` does not grant any capability absent from `holder`
 * (used to block privilege escalation when creating org API keys or assigning roles).
 */
export function isPrivilegeSubset(
  candidate: EffectivePrivileges,
  holder: EffectivePrivileges,
): { allowed: boolean; violations: string[] } {
  if (holder.superuser) {
    return { allowed: true, violations: [] };
  }

  const violations: string[] = [];

  if (candidate.superuser) {
    violations.push('superuser');
  }
  if (candidate.teamAdmin.manageSecurity && !holder.teamAdmin.manageSecurity) {
    violations.push('teamAdmin.manageSecurity');
  }
  if (candidate.teamAdmin.manageTeam && !holder.teamAdmin.manageTeam) {
    violations.push('teamAdmin.manageTeam');
  }
  if (candidate.systemKeyspaces && !holder.systemKeyspaces) {
    violations.push('systemKeyspaces');
  }

  for (const key of FEATURE_KEYS) {
    const cLevel = getFeatureLevel(candidate.features, key);
    const hLevel = getFeatureLevel(holder.features, key);
    if (levelRank(cLevel) > levelRank(hLevel)) {
      violations.push(`feature:${key}:${cLevel}`);
    }
  }

  for (const sf of SUB_FEATURE_KEYS) {
    if (
      getSubFeatureValue(candidate.subFeatures, sf) &&
      !getSubFeatureValue(holder.subFeatures, sf)
    ) {
      violations.push(`subFeature:${sf}`);
    }
  }

  const holderHasWildcardFor = (grant: SourceGrant, priv: DataPrivilege) =>
    holder.sourceGrants.some(
      hg =>
        hg.sourcePatterns.includes('*') &&
        expandDataPrivileges(hg.privileges).has(priv) &&
        (!hg.rowFilter ||
          (grant.rowFilter != null &&
            hg.rowFilter.language === grant.rowFilter.language &&
            hg.rowFilter.expression === grant.rowFilter.expression)) &&
        (!hg.fieldGrant ||
          (grant.fieldGrant != null &&
            JSON.stringify(hg.fieldGrant) ===
              JSON.stringify(grant.fieldGrant))),
    );

  for (const grant of candidate.sourceGrants) {
    for (const priv of expandDataPrivileges(grant.privileges)) {
      for (const pat of grant.sourcePatterns) {
        if (pat.includes('*')) {
          if (!holderHasWildcardFor(grant, priv)) {
            violations.push(`data:${priv}:${pat}`);
          }
        } else {
          const access = resolveSourceAccess(holder, {
            id: pat,
            alias: pat,
            name: pat,
          });
          const rowOk =
            access.unrestrictedRows ||
            (grant.rowFilter != null &&
              access.rowFilters.some(
                hrf =>
                  hrf.language === grant.rowFilter!.language &&
                  hrf.expression === grant.rowFilter!.expression,
              ));
          const fieldOk =
            access.unrestrictedFields ||
            (grant.fieldGrant != null &&
              access.fieldGrants.some(
                hfg => JSON.stringify(hfg) === JSON.stringify(grant.fieldGrant),
              ));
          if (!access.privileges.has(priv) || !rowOk || !fieldOk) {
            violations.push(`data:${priv}:${pat}`);
          }
        }
      }
    }
  }

  return { allowed: violations.length === 0, violations };
}
