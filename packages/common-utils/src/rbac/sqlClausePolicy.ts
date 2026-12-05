import { CouchbaseQueryError } from '@/couchbase/errors';
import {
  containsCurlCall,
  containsSqlSubqueryOrKeyspaceKeyword,
} from '@/couchbase/explainKeyspaces';
import { type Token, tokenizeSqlpp } from '@/couchbase/fieldRefs';
import { rewriteMapSubscripts } from '@/couchbase/mapAccess';
import { SQLPP_RESERVED_WORDS } from '@/couchbase/reservedWords';

import { type FieldPolicy, isFieldQueryAllowed } from './fieldPolicy';

/**
 * Functions capable of serializing or introspecting an entire row/object
 * without naming individual field paths (preventing FLS bypass via e.g.
 * `ENCODE_JSON(d) LIKE '%secret%'` or `OBJECT_VALUES(LogAttributes)`).
 */
const WHOLE_OBJECT_FUNCTIONS = new Set([
  'ENCODE_JSON',
  'BASE64',
  'BASE64_ENCODE',
  'OBJECT_NAMES',
  'OBJECT_VALUES',
  'OBJECT_PAIRS',
  'OBJECT_INNER_NAMES',
  'OBJECT_INNER_VALUES',
  'OBJECT_INNER_PAIRS',
  'OBJECT_LENGTH',
  'OBJECT_UNWRAP',
  'OBJECT_ADD',
  'OBJECT_PUT',
  'OBJECT_REMOVE',
  'OBJECT_RENAME',
  'OBJECT_REPLACE',
  'OBJECT_CONCAT',
  'PAIRS',
]);

/** Non-reserved SQL++ clause/literal words that are not field names when unquoted. */
const EXTRA_SQLPP_WORDS = new Set([
  'ASC',
  'DESC',
  'NULLS',
  'FIRST',
  'LAST',
  'MISSING',
  'NULL',
  'TRUE',
  'FALSE',
  'VALUED',
  'NOT',
  'AND',
  'OR',
  'IS',
  'IN',
  'LIKE',
  'ILIKE',
  'BETWEEN',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'DISTINCT',
  'AS',
  'ANY',
  'SOME',
  'EVERY',
  'SATISFIES',
  'WITHIN',
  'FOR',
  'ARRAY',
  'OBJECT',
  'OVER',
  'PARTITION',
  'BY',
  'ORDER',
  'ROWS',
  'RANGE',
  'GROUPS',
  'UNBOUNDED',
  'PRECEDING',
  'FOLLOWING',
  'CURRENT',
  'ROW',
  'FILTER',
  'WHERE',
]);

function isIdent(
  t: Token | undefined,
): t is { kind: 'ident'; text: string; quoted: boolean } {
  return t?.kind === 'ident';
}

function isUnquotedWord(t: Token | undefined, upperWord?: string): boolean {
  if (!t || t.kind !== 'ident' || t.quoted) return false;
  if (upperWord === undefined) return true;
  return t.text.toUpperCase() === upperWord;
}

function isSqlKeyword(t: Token | undefined): boolean {
  if (!t || t.kind !== 'ident' || t.quoted) return false;
  const upper = t.text.toUpperCase();
  return SQLPP_RESERVED_WORDS.has(upper) || EXTRA_SQLPP_WORDS.has(upper);
}

function isPunct(t: Token | undefined, text: string): boolean {
  return t?.kind === 'punct' && t.text === text;
}

function collectLoopBoundVars(tokens: readonly Token[]): Set<string> {
  const bound = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens.at(i);
    if (!t || t.kind !== 'ident' || t.quoted) continue;
    const upper = t.text.toUpperCase();
    if (
      upper === 'FOR' ||
      upper === 'ANY' ||
      upper === 'EVERY' ||
      upper === 'SOME'
    ) {
      const v1 = tokens.at(i + 1);
      if (isIdent(v1)) {
        bound.add(v1.text);
        if (isPunct(tokens.at(i + 2), ':') && isIdent(tokens.at(i + 3))) {
          bound.add(tokens.at(i + 3)!.text);
        }
      }
    }
  }
  return bound;
}

export interface SqlClauseValidationOptions {
  rowAlias?: string;
  mapColumns?: ReadonlySet<string>;
  allowedAliases?: ReadonlySet<string>;
}

/**
 * Extracts all dotted column/attribute paths referenced in a SQL++ expression
 * and verifies each one against `policy`. Throws `CouchbaseQueryError('PERMISSION_DENIED')`
 * on any disallowed field, whole-object introspection function, bare row alias,
 * subquery keyword, or malformed token stream (fail-closed).
 */
export function assertSqlExpressionFieldsAllowed(
  rawExpr: string,
  policy: FieldPolicy,
  opts: SqlClauseValidationOptions = {},
): void {
  const trimmed = rawExpr.trim();
  if (!trimmed) return;

  if (
    containsCurlCall(trimmed) ||
    containsSqlSubqueryOrKeyspaceKeyword(trimmed)
  ) {
    throw new CouchbaseQueryError(
      'PERMISSION_DENIED',
      'Subqueries and raw SQL keyspace expressions are not allowed on restricted sources',
      rawExpr,
    );
  }

  if (policy.unrestricted) return;

  const rewritten = rewriteMapSubscripts(trimmed);
  const tokens = tokenizeSqlpp(rewritten);
  if (tokens === null) {
    throw new CouchbaseQueryError(
      'PERMISSION_DENIED',
      'Malformed SQL expression rejected by field security policy',
      rawExpr,
    );
  }

  const rowAlias = opts.rowAlias ?? 'd';
  const boundVars = collectLoopBoundVars(tokens);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens.at(i);
    if (!tok) break;

    // Wildcard `*` (`*` at start/after comma, or `FN(*)` for `FN != COUNT`) is
    // rejected; arithmetic multiplication (`Duration * 1000`, `COUNT(*) * 2`)
    // has an operand before `*` and is safe. `d.*` is caught below.
    if (isPunct(tok, '*')) {
      const prev1 = i >= 1 ? tokens.at(i - 1) : undefined;
      const prev2 = i >= 2 ? tokens.at(i - 2) : undefined;
      const next1 = tokens.at(i + 1);
      const isUnaryOrArgWildcard =
        prev1 === undefined ||
        isPunct(prev1, ',') ||
        isPunct(prev1, '(') ||
        isUnquotedWord(prev1, 'DISTINCT');
      if (isUnaryOrArgWildcard) {
        const isCountStar =
          isPunct(prev1, '(') &&
          isPunct(next1, ')') &&
          isUnquotedWord(prev2, 'COUNT');
        const isCountDistinctStar =
          isUnquotedWord(prev1, 'DISTINCT') &&
          isPunct(i >= 2 ? tokens.at(i - 2) : undefined, '(') &&
          isPunct(next1, ')') &&
          isUnquotedWord(i >= 3 ? tokens.at(i - 3) : undefined, 'COUNT');
        if (!isCountStar && !isCountDistinctStar) {
          throw new CouchbaseQueryError(
            'PERMISSION_DENIED',
            'Wildcard field expressions are not allowed on field-restricted sources',
            rawExpr,
          );
        }
      }
      continue;
    }

    if (!isIdent(tok)) continue;

    // Skip `AS <alias>` target names.
    if (i >= 1 && isUnquotedWord(tokens.at(i - 1), 'AS')) {
      continue;
    }

    // Function call `FN(...)`
    if (!tok.quoted && isPunct(tokens.at(i + 1), '(')) {
      const fnUpper = tok.text.toUpperCase();
      if (WHOLE_OBJECT_FUNCTIONS.has(fnUpper)) {
        throw new CouchbaseQueryError(
          'PERMISSION_DENIED',
          `Function ${fnUpper}() is not allowed on field-restricted sources`,
          rawExpr,
        );
      }
      // Special-case `META(d).id`: allowed as structural document key; any
      // other `META(...)` property (e.g. xattrs) is denied.
      if (fnUpper === 'META') {
        const arg = tokens.at(i + 2);
        const close = tokens.at(i + 3);
        const dot = tokens.at(i + 4);
        const prop = tokens.at(i + 5);
        if (
          isIdent(arg) &&
          arg.text === rowAlias &&
          isPunct(close, ')') &&
          isPunct(dot, '.') &&
          isIdent(prop) &&
          prop.text === 'id'
        ) {
          i += 5;
          continue;
        }
        throw new CouchbaseQueryError(
          'PERMISSION_DENIED',
          'Only META(d).id is permitted on field-restricted sources',
          rawExpr,
        );
      }
      continue;
    }

    if (!tok.quoted) {
      const upper = tok.text.toUpperCase();
      if (upper === 'SELF') {
        throw new CouchbaseQueryError(
          'PERMISSION_DENIED',
          'Whole-document reference SELF is not allowed on field-restricted sources',
          rawExpr,
        );
      }
      if (isSqlKeyword(tok) && !isPunct(tokens.at(i + 1), '.')) {
        continue;
      }
    }

    // Collect full dotted chain: `tok(.seg1)(.seg2)...`
    const chain: string[] = [tok.text];
    while (isPunct(tokens.at(i + 1), '.') && isIdent(tokens.at(i + 2))) {
      chain.push(tokens.at(i + 2)!.text);
      i += 2;
    }
    if (isPunct(tokens.at(i + 1), '.') && isPunct(tokens.at(i + 2), '*')) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        'Wildcard object expansion is not allowed on field-restricted sources',
        rawExpr,
      );
    }

    const root = chain[0]!;
    if (boundVars.has(root)) continue;
    if (chain.length === 1 && opts.allowedAliases?.has(root)) continue;

    if (root === rowAlias) {
      if (chain.length === 1) {
        throw new CouchbaseQueryError(
          'PERMISSION_DENIED',
          'Whole-document reference is not allowed on field-restricted sources',
          rawExpr,
        );
      }
      chain.shift();
    }

    const fieldPath = chain.join('.');
    if (!isFieldQueryAllowed(policy, fieldPath, opts.mapColumns)) {
      throw new CouchbaseQueryError(
        'PERMISSION_DENIED',
        `Access denied to field "${fieldPath}"`,
        rawExpr,
      );
    }
  }
}
