import { isRecord } from '@/couchbase/cluster';

import { DataApiError } from './errors';
import { type DslParamBag, resolveDslFieldExpr } from './queryDslHelpers';
import { compileLuceneQueryString } from './queryDslLucene';

export function assertDslObject(
  val: unknown,
  context: string,
): Record<string, unknown> {
  if (!isRecord(val)) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: `[${context}] query malformed, must be a JSON object`,
    });
  }
  return val;
}

export function singleFieldEntry(
  body: unknown,
  clauseName: string,
): [string, unknown] {
  const obj = assertDslObject(body, clauseName);
  const entries = Object.entries(obj).filter(
    ([k]) => k !== 'boost' && k !== '_name',
  );
  if (entries.length !== 1) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: `[${clauseName}] query requires a single field, found [${entries.map(([k]) => k).join(', ')}]`,
    });
  }
  return entries[0]!;
}

export function extractStringTermSpec(
  spec: unknown,
  clause: string,
  field: string,
  altKey?: string,
): { value: string; caseInsensitive: boolean } {
  if (typeof spec === 'string') return { value: spec, caseInsensitive: false };
  const s = assertDslObject(spec, clause);
  const rawVal =
    s.value ??
    (altKey && Object.hasOwn(s, altKey) ? Reflect.get(s, altKey) : undefined);
  if (typeof rawVal !== 'string') {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: `[${clause}] query for [${field}] requires a string [value]`,
    });
  }
  return { value: rawVal, caseInsensitive: Boolean(s.case_insensitive) };
}

export function likeFieldOrArray(
  expr: string,
  paramRef: string,
  ci: boolean,
): string {
  const lhs = ci ? `LOWER(TOSTRING(${expr}))` : `TOSTRING(${expr})`;
  const el = ci ? 'LOWER(TOSTRING(__el))' : 'TOSTRING(__el)';
  return `(${lhs} LIKE ${paramRef} ESCAPE "\\\\" OR (ISARRAY(${expr}) AND ANY __el IN ${expr} SATISFIES ${el} LIKE ${paramRef} ESCAPE "\\\\" END))`;
}

export function compileRangeClause(
  body: unknown,
  alias: string,
  bag: DslParamBag,
  onField?: (field: string) => void,
): string {
  const [field, spec] = singleFieldEntry(body, 'range');
  onField?.(field);
  const expr = resolveDslFieldExpr(field, alias);
  const r = assertDslObject(spec, `range.${field}`);
  const allowed = new Set(['gt', 'gte', 'lt', 'lte', 'boost', 'format']);
  for (const k of Object.keys(r)) {
    if (!allowed.has(k)) {
      throw new DataApiError({
        status: 400,
        type: 'parsing_exception',
        reason: `[range] unsupported parameter [${k}]`,
      });
    }
  }
  if (
    (r.gt !== undefined && r.gte !== undefined) ||
    (r.lt !== undefined && r.lte !== undefined)
  ) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: '[range] conflicting bounds specified',
    });
  }
  const parts: string[] = [];
  for (const [key, sqlOp] of [
    ['gt', '>'],
    ['gte', '>='],
    ['lt', '<'],
    ['lte', '<='],
  ] as const) {
    const bound = Object.hasOwn(r, key) ? Reflect.get(r, key) : undefined;
    if (bound !== undefined && bound !== null) {
      if (typeof bound !== 'number' && typeof bound !== 'string') {
        throw new DataApiError({
          status: 400,
          type: 'parsing_exception',
          reason: `[range] [${key}] bound must be a string or number`,
        });
      }
      parts.push(`${expr} ${sqlOp} ${bag.add(bound)}`);
    }
  }
  if (parts.length === 0) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: `[range] query for [${field}] requires at least one bound`,
    });
  }
  return parts.length === 1 ? parts[0]! : `(${parts.join(' AND ')})`;
}

export function compileQueryStringClause(
  body: unknown,
  alias: string,
  bag: DslParamBag,
  onField?: (field: string) => void,
): string {
  const b = assertDslObject(body, 'query_string');
  if (typeof b.query !== 'string') {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: '[query_string] requires a string [query]',
    });
  }
  const defaultOp = String(b.default_operator ?? 'OR').toUpperCase();
  if (defaultOp !== 'AND' && defaultOp !== 'OR') {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: `[query_string] invalid default_operator [${String(b.default_operator)}]`,
    });
  }
  const defaultField =
    typeof b.default_field === 'string' ? b.default_field : undefined;
  const fields = Array.isArray(b.fields) ? b.fields.map(String) : undefined;
  if (defaultField && defaultField !== '*') onField?.(defaultField);
  fields?.forEach(f => {
    if (f !== '*') onField?.(f);
  });
  return compileLuceneQueryString({
    query: b.query,
    defaultField,
    fields,
    defaultOperator: defaultOp,
    alias,
    bag,
  });
}
