import { isRecord } from '@/couchbase/cluster';

import { DataApiError } from './errors';
import type { DslParamBag } from './queryDslHelpers';

const SUPPORTED_BOOL_KEYS = new Set([
  'must',
  'filter',
  'should',
  'must_not',
  'minimum_should_match',
  'boost',
  '_name',
]);

export function toClauseArray(val: unknown, name: string): unknown[] {
  if (val === undefined) return [];
  if (Array.isArray(val)) return val;
  if (val !== null && typeof val === 'object') return [val];
  throw new DataApiError({
    status: 400,
    type: 'parsing_exception',
    reason: `[bool] [${name}] must be a query object or array of query objects`,
  });
}

export function compileBoolClause(
  body: unknown,
  alias: string,
  bag: DslParamBag,
  compileSub: (
    raw: unknown,
    alias: string,
    bag: DslParamBag,
    onField?: (field: string) => void,
  ) => string,
  onField?: (field: string) => void,
): string {
  if (!isRecord(body)) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: '[bool] query malformed, must be a JSON object',
    });
  }
  const b = body;
  for (const k of Object.keys(b)) {
    if (!SUPPORTED_BOOL_KEYS.has(k)) {
      throw new DataApiError({
        status: 400,
        type: 'parsing_exception',
        reason: `[bool] unknown field [${k}]`,
      });
    }
  }
  const must = toClauseArray(b.must, 'must').map(c =>
    compileSub(c, alias, bag, onField),
  );
  const filter = toClauseArray(b.filter, 'filter').map(c =>
    compileSub(c, alias, bag, onField),
  );
  const mustNot = toClauseArray(b.must_not, 'must_not').map(
    c => `NOT IFMISSINGORNULL((${compileSub(c, alias, bag, onField)}), FALSE)`,
  );
  const should = toClauseArray(b.should, 'should').map(c =>
    compileSub(c, alias, bag, onField),
  );

  const conjunctive = [...must, ...filter, ...mustNot];
  if (should.length > 0) {
    const minShould = resolveMinimumShouldMatch(
      b.minimum_should_match,
      should.length,
      conjunctive.length > 0,
    );
    if (minShould > should.length) return 'FALSE';
    if (minShould === 1) {
      conjunctive.push(
        should.length === 1 ? should[0]! : `(${should.join(' OR ')})`,
      );
    } else if (minShould > 1) {
      const terms = should.map(
        s => `CASE WHEN IFMISSINGORNULL((${s}), FALSE) THEN 1 ELSE 0 END`,
      );
      conjunctive.push(`((${terms.join(' + ')}) >= ${minShould})`);
    }
  }

  if (conjunctive.length === 0) return 'TRUE';
  return conjunctive.length === 1
    ? conjunctive[0]!
    : `(${conjunctive.join(' AND ')})`;
}

export function resolveMinimumShouldMatch(
  raw: unknown,
  shouldCount: number,
  hasOtherClauses: boolean,
): number {
  if (raw === undefined || raw === null) {
    return hasOtherClauses ? 0 : 1;
  }
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    return raw < 0 ? Math.max(0, shouldCount + raw) : raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n < 0 ? Math.max(0, shouldCount + n) : n;
    }
    const pct = /^(\d+)%$/.exec(trimmed);
    if (pct) {
      return Math.floor((shouldCount * Number(pct[1])) / 100);
    }
  }
  throw new DataApiError({
    status: 400,
    type: 'parsing_exception',
    reason: `Invalid minimum_should_match specification [${String(raw)}]`,
  });
}
