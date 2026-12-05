import { isRecord } from '@/couchbase/cluster';
import { quoteIdent, type SqlPP } from '@/couchbase/sqlpp';

import { DataApiError } from './errors';
import { compileBoolClause } from './queryDslBool';
import {
  createDslParamBag,
  type DslParamBag,
  escapeSqlLikeLiteral,
  resolveDslFieldExpr,
  wildcardToLikePattern,
} from './queryDslHelpers';
import {
  assertDslObject,
  compileQueryStringClause,
  compileRangeClause,
  extractStringTermSpec,
  likeFieldOrArray,
  singleFieldEntry,
} from './queryDslRangeAndQs';

export type CompileQueryDslOptions = {
  alias?: string;
  paramPrefix?: string;
  onFieldReferenced?: (field: string) => void;
};

const SUPPORTED_CLAUSES = new Set([
  'match_all',
  'match_none',
  'match',
  'match_phrase',
  'term',
  'terms',
  'range',
  'exists',
  'prefix',
  'wildcard',
  'ids',
  'query_string',
  'bool',
]);

export function compileQueryDsl(
  query: unknown,
  options: CompileQueryDslOptions = {},
): SqlPP {
  const alias = options.alias ?? 'd';
  const bag = createDslParamBag(options.paramPrefix ?? 'q');
  if (query === undefined || query === null) {
    return { statement: 'TRUE', parameters: {} };
  }
  const statement = compileClause(query, alias, bag, options.onFieldReferenced);
  return { statement, parameters: bag.params };
}

function compileClause(
  raw: unknown,
  alias: string,
  bag: DslParamBag,
  onField?: (field: string) => void,
): string {
  const obj = assertDslObject(raw, 'query');
  const keys = Object.keys(obj);
  if (keys.length === 0) return 'TRUE';
  if (keys.length !== 1 || !SUPPORTED_CLAUSES.has(keys[0]!)) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason:
        keys.length !== 1
          ? `Query clause must contain one clause type, found [${keys.join(', ')}]`
          : `Unknown or unsupported query clause [${keys[0]}]`,
    });
  }
  const kind = keys[0]!;
  const body = Reflect.get(obj, kind);

  switch (kind) {
    case 'match_all':
      assertDslObject(body, 'match_all');
      return 'TRUE';
    case 'match_none':
      assertDslObject(body, 'match_none');
      return 'FALSE';
    case 'exists': {
      const b = assertDslObject(body, 'exists');
      if (typeof b.field !== 'string' || !b.field.trim()) {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: '[exists] query requires a non-empty string [field]',
        });
      }
      onField?.(b.field);
      return `${resolveDslFieldExpr(b.field, alias)} IS VALUED`;
    }
    case 'ids': {
      const b = assertDslObject(body, 'ids');
      if (!Array.isArray(b.values)) {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: '[ids] query requires an array [values]',
        });
      }
      const ids = b.values.map(v => {
        if (typeof v !== 'string' && typeof v !== 'number') {
          throw new DataApiError({
            status: 400,
            type: 'parsing_exception',
            reason: '[ids] values must be strings or numbers',
          });
        }
        return String(v);
      });
      return ids.length === 0
        ? 'FALSE'
        : `META(${quoteIdent(alias)}).id IN ${bag.add(ids)}`;
    }
    case 'term': {
      const [field, spec] = singleFieldEntry(body, 'term');
      onField?.(field);
      const expr = resolveDslFieldExpr(field, alias);
      let val: unknown = spec;
      let ci = false;
      if (isRecord(spec)) {
        if (!('value' in spec)) {
          throw new DataApiError({
            status: 400,
            type: 'parsing_exception',
            reason: `[term] object for [${field}] requires [value]`,
          });
        }
        val = spec.value;
        ci = Boolean(spec.case_insensitive);
      }
      if (val === null || typeof val === 'object') {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[term] value for [${field}] must be a non-null scalar`,
        });
      }
      if (ci && typeof val === 'string') {
        const p = bag.add(val.toLowerCase());
        return `(LOWER(TOSTRING(${expr})) = ${p} OR (ISARRAY(${expr}) AND ANY __el IN ${expr} SATISFIES LOWER(TOSTRING(__el)) = ${p} END))`;
      }
      const p = bag.add(val);
      return `(${expr} = ${p} OR (ISARRAY(${expr}) AND ANY __el IN ${expr} SATISFIES __el = ${p} END))`;
    }
    case 'terms': {
      const [field, spec] = singleFieldEntry(body, 'terms');
      if (!Array.isArray(spec)) {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[terms] query for [${field}] requires an array of scalar values`,
        });
      }
      onField?.(field);
      if (spec.length === 0) return 'FALSE';
      if (spec.some(item => item === null || typeof item === 'object')) {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[terms] values for [${field}] must be non-null scalars`,
        });
      }
      const expr = resolveDslFieldExpr(field, alias);
      const p = bag.add(spec);
      return `(${expr} IN ${p} OR (ISARRAY(${expr}) AND ANY __el IN ${expr} SATISFIES __el IN ${p} END))`;
    }
    case 'match': {
      const [field, spec] = singleFieldEntry(body, 'match');
      onField?.(field);
      const expr = resolveDslFieldExpr(field, alias);
      const rawQuery = isRecord(spec) ? spec.query : spec;
      const opRaw = isRecord(spec) ? spec.operator : 'OR';
      const op = String(opRaw ?? 'OR').toUpperCase();
      if (op !== 'AND' && op !== 'OR') {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[match] operator must be 'and' or 'or', got [${String(opRaw)}]`,
        });
      }
      if (rawQuery == null || typeof rawQuery === 'object') {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[match] query for [${field}] requires a scalar query value`,
        });
      }
      if (typeof rawQuery === 'number' || typeof rawQuery === 'boolean') {
        const p = bag.add(rawQuery);
        return `(${expr} = ${p} OR (ISARRAY(${expr}) AND ANY __el IN ${expr} SATISFIES __el = ${p} END))`;
      }
      const tokens = String(rawQuery).trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return 'FALSE';
      const preds = tokens.map(tok =>
        likeFieldOrArray(
          expr,
          bag.add(`%${escapeSqlLikeLiteral(tok.toLowerCase())}%`),
          true,
        ),
      );
      return preds.length === 1 ? preds[0]! : `(${preds.join(` ${op} `)})`;
    }
    case 'match_phrase': {
      const [field, spec] = singleFieldEntry(body, 'match_phrase');
      onField?.(field);
      const rawQuery = isRecord(spec) ? spec.query : spec;
      if (typeof rawQuery !== 'string') {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[match_phrase] query for [${field}] requires a string query`,
        });
      }
      return likeFieldOrArray(
        resolveDslFieldExpr(field, alias),
        bag.add(`%${escapeSqlLikeLiteral(rawQuery.toLowerCase())}%`),
        true,
      );
    }
    case 'prefix': {
      const [field, spec] = singleFieldEntry(body, 'prefix');
      onField?.(field);
      const { value, caseInsensitive } = extractStringTermSpec(
        spec,
        'prefix',
        field,
      );
      const v = caseInsensitive ? value.toLowerCase() : value;
      return likeFieldOrArray(
        resolveDslFieldExpr(field, alias),
        bag.add(`${escapeSqlLikeLiteral(v)}%`),
        caseInsensitive,
      );
    }
    case 'wildcard': {
      const [field, spec] = singleFieldEntry(body, 'wildcard');
      onField?.(field);
      const { value, caseInsensitive } = extractStringTermSpec(
        spec,
        'wildcard',
        field,
        'wildcard',
      );
      const v = caseInsensitive ? value.toLowerCase() : value;
      return likeFieldOrArray(
        resolveDslFieldExpr(field, alias),
        bag.add(wildcardToLikePattern(v)),
        caseInsensitive,
      );
    }
    case 'range':
      return compileRangeClause(body, alias, bag, onField);
    case 'query_string':
      return compileQueryStringClause(body, alias, bag, onField);
    case 'bool':
      return compileBoolClause(body, alias, bag, compileClause, onField);
    default:
      throw new DataApiError({
        status: 400,
        type: 'parsing_exception',
        reason: `Unknown query clause [${kind}]`,
      });
  }
}
