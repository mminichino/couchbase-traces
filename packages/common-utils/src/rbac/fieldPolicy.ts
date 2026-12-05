import { fieldReferences } from '@/couchbase/fieldRefs';
import { ROW_ID_ALIAS } from '@/couchbase/render/rowId';
import { quoteIdent, type SqlPP, sqlpp } from '@/couchbase/sqlpp';

import { matchLinearWildcard } from './evaluate';
import type { FieldGrant } from './privileges';

export const ALWAYS_ALLOWED_INTERNAL_FIELDS: readonly string[] = [
  ROW_ID_ALIAS,
  '__hdx_id',
];

export const DEFAULT_STRUCTURAL_FIELDS: readonly string[] = [
  'Timestamp',
  'TimestampTime',
  'ObservedTimestamp',
  'StartTimeUnix',
  'TimeUnix',
  'TraceId',
  'SpanId',
  'ParentSpanId',
];

export interface StructuralSourceConfig {
  timestampValueExpression?: string | null;
  displayedTimestampValueExpression?: string | null;
  traceIdExpression?: string | null;
  spanIdExpression?: string | null;
  parentSpanIdExpression?: string | null;
}

export interface FieldPolicy {
  readonly unrestricted: boolean;
  readonly grants: readonly FieldGrant[];
  readonly alwaysAllowed: ReadonlySet<string>;
}

export const UNRESTRICTED_FIELD_POLICY: FieldPolicy = {
  unrestricted: true,
  grants: [],
  alwaysAllowed: new Set(ALWAYS_ALLOWED_INTERNAL_FIELDS),
};

export function extractStructuralSourceFields(
  source?: StructuralSourceConfig | null,
): string[] {
  const out = new Set<string>(DEFAULT_STRUCTURAL_FIELDS);
  if (!source) return [...out];
  const exprs = [
    source.timestampValueExpression,
    source.displayedTimestampValueExpression,
    source.traceIdExpression,
    source.spanIdExpression,
    source.parentSpanIdExpression,
  ];
  for (const expr of exprs) {
    if (!expr?.trim()) continue;
    for (const part of expr.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const refs = fieldReferences(trimmed, {
        statement: false,
        rowAlias: 'd',
      });
      if (refs) {
        for (const ref of refs.roots) {
          out.add(ref);
        }
      } else if (/^[A-Za-z_][\w]*$/.test(trimmed)) {
        out.add(trimmed);
      }
    }
  }
  return [...out];
}

export function compileFieldPolicy(
  grants: readonly FieldGrant[],
  unrestricted: boolean,
  structuralFields: readonly string[] = DEFAULT_STRUCTURAL_FIELDS,
): FieldPolicy {
  const alwaysAllowed = new Set<string>([
    ...ALWAYS_ALLOWED_INTERNAL_FIELDS,
    ...structuralFields,
  ]);
  if (unrestricted) {
    return { unrestricted: true, grants: [], alwaysAllowed };
  }
  return {
    unrestricted: false,
    grants: grants.map(g => ({
      allow: [...g.allow],
      ...(g.except && g.except.length > 0 ? { except: [...g.except] } : {}),
    })),
    alwaysAllowed,
  };
}

/**
 * Case-sensitive linear O(N*M) wildcard matcher supporting `*` (0+ chars).
 * Never compiles untrusted user patterns into `RegExp`.
 */
export function matchFieldWildcard(pattern: string, target: string): boolean {
  return matchLinearWildcard(pattern, target);
}

function normalizeFieldPath(fieldPath: string): string {
  const trimmed = fieldPath.trim();
  return trimmed.startsWith('d.') ? trimmed.slice(2) : trimmed;
}

export function doesPatternMatchField(
  pattern: string,
  fieldPath: string,
): boolean {
  const pat = pattern.trim();
  if (!pat) return false;
  if (matchFieldWildcard(pat, fieldPath)) return true;
  if (!pat.includes('*') && fieldPath.startsWith(`${pat}.`)) return true;
  return false;
}

function canPatternMatchSubKey(pattern: string, mapColumn: string): boolean {
  const pat = pattern.trim();
  if (pat === '*' || pat === mapColumn || pat === `${mapColumn}.*`) return true;
  if (pat.startsWith(`${mapColumn}.`)) return true;
  if (pat.includes('*')) {
    const firstLiteral = pat.split('*')[0] ?? '';
    return (
      firstLiteral.length === 0 ||
      `${mapColumn}.`.startsWith(firstLiteral) ||
      firstLiteral.startsWith(`${mapColumn}.`)
    );
  }
  return false;
}

function isFullMapPattern(pattern: string, mapColumn: string): boolean {
  const pat = pattern.trim();
  return pat === '*' || pat === mapColumn || pat === `${mapColumn}.*`;
}

export function getMapAccessMode(
  policy: FieldPolicy,
  mapColumn: string,
): 'full' | 'partial' | 'none' {
  if (policy.unrestricted) return 'full';
  const col = normalizeFieldPath(mapColumn);
  let hasPartial = false;

  for (const grant of policy.grants) {
    const exceptList = grant.except ?? [];
    if (exceptList.some(p => isFullMapPattern(p, col))) {
      continue;
    }
    const fullAllow = grant.allow.some(p => isFullMapPattern(p, col));
    const someAllow =
      fullAllow || grant.allow.some(p => canPatternMatchSubKey(p, col));
    if (!someAllow) continue;

    const hasSubExcept = exceptList.some(p => canPatternMatchSubKey(p, col));
    if (fullAllow && !hasSubExcept) {
      return 'full';
    }
    hasPartial = true;
  }

  for (const reqField of policy.alwaysAllowed) {
    if (reqField.startsWith(`${col}.`)) {
      hasPartial = true;
    }
  }
  return hasPartial ? 'partial' : 'none';
}

export function grantAllowsLeafField(
  grant: FieldGrant,
  fieldPath: string,
): boolean {
  const allowed = grant.allow.some(p => doesPatternMatchField(p, fieldPath));
  if (!allowed) return false;
  const denied = (grant.except ?? []).some(p =>
    doesPatternMatchField(p, fieldPath),
  );
  return !denied;
}

/**
 * Checks whether a query clause (`SELECT expr`, `WHERE`, `GROUP BY`, `ORDER BY`,
 * `HAVING`) may directly reference `fieldPath`.
 *
 * A bare top-level map column with `'partial'` access (e.g. `LogAttributes` when
 * `LogAttributes.secret` is excluded) returns `false` for direct expression access
 * so callers cannot read unprojected keys via `WHERE`/`GROUP BY`, while `SELECT *`
 * rewrites partial maps via `renderMapComprehensionSql`.
 */
export function isFieldQueryAllowed(
  policy: FieldPolicy,
  fieldPath: string,
  mapColumns?: ReadonlySet<string>,
): boolean {
  if (policy.unrestricted) return true;
  const norm = normalizeFieldPath(fieldPath);
  if (!norm) return false;
  if (policy.alwaysAllowed.has(norm)) return true;

  if (!norm.includes('.')) {
    const isKnownMap = mapColumns?.has(norm) ?? false;
    const hasDottedSubRule = policy.grants.some(
      g =>
        g.allow.some(p => p.trim().startsWith(`${norm}.`)) ||
        (g.except ?? []).some(p => p.trim().startsWith(`${norm}.`)),
    );
    if (isKnownMap || hasDottedSubRule) {
      return getMapAccessMode(policy, norm) === 'full';
    }
  }

  return policy.grants.some(g => grantAllowsLeafField(g, norm));
}

function escapeSqlLikePattern(wildcardPat: string): string {
  let out = '';
  for (const ch of wildcardPat) {
    if (ch === '*') out += '%';
    else if (ch === '\\' || ch === '%' || ch === '_') out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

function renderKeyPatternCondition(
  pattern: string,
  mapColumn: string,
): SqlPP | 'ALL' | null {
  const pat = pattern.trim();
  if (isFullMapPattern(pat, mapColumn)) return 'ALL';
  if (pat.startsWith(`${mapColumn}.`)) {
    const sub = pat.slice(mapColumn.length + 1);
    if (!sub) return 'ALL';
    if (!sub.includes('*')) {
      return sqlpp`p.\`name\` = ${{ Param: sub }}`;
    }
    if (sub.endsWith('*') && !sub.slice(0, -1).includes('*')) {
      const prefix = sub.slice(0, -1);
      if (!prefix) return 'ALL';
      return sqlpp`SUBSTR(p.\`name\`, 0, ${{ Param: prefix.length }}) = ${{ Param: prefix }}`;
    }
    return sqlpp`p.\`name\` LIKE ${{ Param: escapeSqlLikePattern(sub) }} ESCAPE "\\\\"`;
  }
  if (pat.includes('*') && canPatternMatchSubKey(pat, mapColumn)) {
    const fullPrefix = `${mapColumn}.`;
    return sqlpp`(${{ Param: fullPrefix }} || p.\`name\`) LIKE ${{ Param: escapeSqlLikePattern(pat) }} ESCAPE "\\\\"`;
  }
  return null;
}

function joinConditions(parts: readonly SqlPP[], op: ' OR ' | ' AND '): SqlPP {
  let acc = parts[0]!;
  for (const part of parts.slice(1)) {
    acc = op === ' OR ' ? sqlpp`${acc} OR ${part}` : sqlpp`${acc} AND ${part}`;
  }
  return acc;
}

/**
 * Renders a SQL++ `OBJECT ... FOR p IN OBJECT_PAIRS(...) WHEN ... END` expression
 * for a partially-visible map column per Spike S4.
 * Returns `null` if the map column has `'none'` access, or direct column reference if `'full'`.
 */
export function renderMapComprehensionSql(
  policy: FieldPolicy,
  mapColumn: string,
  alias = 'd',
): SqlPP | null {
  const col = normalizeFieldPath(mapColumn);
  const mode = getMapAccessMode(policy, col);
  const colSql = `${quoteIdent(alias)}.${quoteIdent(col)}`;
  if (mode === 'full') return { statement: colSql, parameters: {} };
  if (mode === 'none') return null;

  const grantPreds: SqlPP[] = [];
  for (const grant of policy.grants) {
    const exceptList = grant.except ?? [];
    if (exceptList.some(p => isFullMapPattern(p, col))) continue;

    let allowAll = false;
    const allowParts: SqlPP[] = [];
    for (const a of grant.allow) {
      const compiled = renderKeyPatternCondition(a, col);
      if (compiled === 'ALL') {
        allowAll = true;
        break;
      }
      if (compiled) allowParts.push(compiled);
    }
    if (!allowAll && allowParts.length === 0) continue;

    const denyParts: SqlPP[] = [];
    for (const ex of exceptList) {
      const compiled = renderKeyPatternCondition(ex, col);
      if (compiled && compiled !== 'ALL') denyParts.push(compiled);
    }

    const allowExpr = allowAll
      ? null
      : sqlpp`(${joinConditions(allowParts, ' OR ')})`;
    const denyExpr =
      denyParts.length > 0
        ? sqlpp`NOT (${joinConditions(denyParts, ' OR ')})`
        : null;

    if (allowExpr && denyExpr)
      grantPreds.push(sqlpp`(${allowExpr} AND ${denyExpr})`);
    else if (allowExpr) grantPreds.push(allowExpr);
    else if (denyExpr) grantPreds.push(sqlpp`(${denyExpr})`);
  }

  for (const reqField of policy.alwaysAllowed) {
    if (reqField.startsWith(`${col}.`)) {
      const sub = reqField.slice(col.length + 1);
      if (sub) grantPreds.push(sqlpp`(p.\`name\` = ${{ Param: sub }})`);
    }
  }

  if (grantPreds.length === 0) return null;
  const whenClause = joinConditions(grantPreds, ' OR ');
  return sqlpp`OBJECT p.\`name\`: p.\`val\` FOR p IN OBJECT_PAIRS(IFMISSINGORNULL(${{ Raw: colSql }}, {})) WHEN (${whenClause}) END`;
}

export function filterColumnsByPolicy<T extends { name: string }>(
  columns: readonly T[],
  policy: FieldPolicy,
  mapColumns?: ReadonlySet<string>,
): T[] {
  if (policy.unrestricted) return [...columns];
  return columns.filter(col => {
    if (policy.alwaysAllowed.has(col.name)) return true;
    if (mapColumns?.has(col.name)) {
      return getMapAccessMode(policy, col.name) !== 'none';
    }
    return (
      isFieldQueryAllowed(policy, col.name, mapColumns) ||
      getMapAccessMode(policy, col.name) !== 'none'
    );
  });
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

export function applyFieldPolicyToDocument(
  doc: Readonly<Record<string, unknown>>,
  policy: FieldPolicy,
  knownMapColumns?: ReadonlySet<string>,
): Record<string, unknown> {
  if (policy.unrestricted) return { ...doc };
  const entries: Array<[string, unknown]> = [];
  for (const [key, val] of Object.entries(doc)) {
    if (policy.alwaysAllowed.has(key)) {
      entries.push([key, val]);
      continue;
    }
    if (isPlainObject(val) || knownMapColumns?.has(key)) {
      const mapMode = getMapAccessMode(policy, key);
      if (mapMode === 'full') {
        entries.push([key, val]);
      } else if (mapMode === 'partial' && isPlainObject(val)) {
        const subEntries: Array<[string, unknown]> = [];
        for (const [subKey, subVal] of Object.entries(val)) {
          const subPath = `${key}.${subKey}`;
          if (
            policy.alwaysAllowed.has(subPath) ||
            policy.grants.some(g => grantAllowsLeafField(g, subPath))
          ) {
            subEntries.push([subKey, subVal]);
          }
        }
        entries.push([key, Object.fromEntries(subEntries)]);
      }
      continue;
    }
    if (policy.grants.some(g => grantAllowsLeafField(g, key))) {
      entries.push([key, val]);
    }
  }
  return Object.fromEntries(entries);
}

function intersectFieldPatterns(rawA: string, rawB: string): string | null {
  const a = rawA.trim();
  const b = rawB.trim();
  if (!a || !b) return null;
  if (a === '*') return b;
  if (b === '*') return a;

  const aWild = a.endsWith('*') && !a.slice(0, -1).includes('*');
  const bWild = b.endsWith('*') && !b.slice(0, -1).includes('*');

  if (!a.includes('*') && !b.includes('*')) {
    if (a === b) return a;
    if (b.startsWith(`${a}.`)) return b;
    if (a.startsWith(`${b}.`)) return a;
    return null;
  }
  if (aWild && !b.includes('*')) {
    const aPrefix = a.slice(0, -1);
    if (matchFieldWildcard(a, b)) return b;
    if (aPrefix.startsWith(`${b}.`)) return a;
    return null;
  }
  if (bWild && !a.includes('*')) {
    const bPrefix = b.slice(0, -1);
    if (matchFieldWildcard(b, a)) return a;
    if (bPrefix.startsWith(`${a}.`)) return b;
    return null;
  }
  if (aWild && bWild) {
    const aPrefix = a.slice(0, -1);
    const bPrefix = b.slice(0, -1);
    if (aPrefix.startsWith(bPrefix)) return a;
    if (bPrefix.startsWith(aPrefix)) return b;
  }
  return null;
}

export function intersectFieldPolicies(
  a: FieldPolicy,
  b: FieldPolicy,
): FieldPolicy {
  const alwaysAllowed = new Set<string>([
    ...a.alwaysAllowed,
    ...b.alwaysAllowed,
  ]);
  if (a.unrestricted && b.unrestricted) {
    return { unrestricted: true, grants: [], alwaysAllowed };
  }
  if (a.unrestricted) {
    return { unrestricted: false, grants: [...b.grants], alwaysAllowed };
  }
  if (b.unrestricted) {
    return { unrestricted: false, grants: [...a.grants], alwaysAllowed };
  }

  const grants: FieldGrant[] = [];
  for (const ga of a.grants) {
    for (const gb of b.grants) {
      const allowSet = new Set<string>();
      for (const pa of ga.allow) {
        for (const pb of gb.allow) {
          const hit = intersectFieldPatterns(pa, pb);
          if (hit) allowSet.add(hit);
        }
      }
      if (allowSet.size === 0) continue;
      const except = [...new Set([...(ga.except ?? []), ...(gb.except ?? [])])];
      grants.push({
        allow: [...allowSet],
        ...(except.length > 0 ? { except } : {}),
      });
    }
  }
  return { unrestricted: false, grants, alwaysAllowed };
}
