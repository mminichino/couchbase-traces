import { quoteIdent } from '@/couchbase/sqlpp';

import { DataApiError } from './errors';

export type DslParamBag = {
  params: Record<string, unknown>;
  add(value: unknown): string;
};

export function createDslParamBag(prefix = 'q'): DslParamBag {
  const params: Record<string, unknown> = {};
  let n = 0;
  return {
    params,
    add(value: unknown): string {
      const name = `${prefix}${n++}`;
      Reflect.set(params, name, value);
      return `$${name}`;
    },
  };
}

/**
 * Resolves a Query DSL field path onto document alias `alias` (default `d`),
 * supporting `_id`, top-level fields, `.keyword` fallbacks, flat dotted keys,
 * OTel map attributes with dotted keys, and nested JSON paths via `IFMISSING`.
 */
export function resolveDslFieldExpr(field: string, alias = 'd'): string {
  const trimmed = field.trim();
  if (!trimmed) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason: 'Field name in Query DSL must be a non-empty string',
    });
  }
  const docAlias = quoteIdent(alias);
  if (trimmed === '_id') {
    return `META(${docAlias}).id`;
  }

  let segments: string[];
  try {
    segments = trimmed.split('.');
    for (const seg of segments) {
      quoteIdent(seg);
    }
    quoteIdent(trimmed);
  } catch (err) {
    throw new DataApiError({
      status: 400,
      type: 'parsing_exception',
      reason:
        err instanceof Error
          ? err.message
          : `Invalid field identifier [${trimmed}]`,
    });
  }

  if (segments.length === 1) {
    return `${docAlias}.${quoteIdent(segments[0]!)}`;
  }

  const candidates: string[] = [];
  candidates.push(`${docAlias}.${quoteIdent(trimmed)}`);
  if (segments.length >= 3) {
    const [head, ...rest] = segments;
    candidates.push(
      `${docAlias}.${quoteIdent(head!)}.${quoteIdent(rest.join('.'))}`,
    );
  }
  candidates.push(`${docAlias}.${segments.map(quoteIdent).join('.')}`);

  if (segments[segments.length - 1] === 'keyword' && segments.length >= 2) {
    const baseField = segments.slice(0, -1).join('.');
    candidates.push(resolveDslFieldExpr(baseField, alias));
  }

  const unique = Array.from(new Set(candidates));
  return unique.length === 1 ? unique[0]! : `IFMISSING(${unique.join(', ')})`;
}

export function escapeSqlLikeLiteral(s: string): string {
  return s.replace(/[\\%_]/g, ch => `\\${ch}`);
}

export function wildcardToLikePattern(pattern: string): string {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (ch === '\\' && i + 1 < pattern.length) {
      const next = pattern.charAt(++i);
      if (next === '*' || next === '?') {
        out += next;
      } else if (next === '%' || next === '_' || next === '\\') {
        out += `\\${next}`;
      } else {
        out += next;
      }
    } else if (ch === '*') {
      out += '%';
    } else if (ch === '?') {
      out += '_';
    } else if (ch === '%' || ch === '_' || ch === '\\') {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}
