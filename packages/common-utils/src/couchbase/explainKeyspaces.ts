import { CouchbaseQueryError } from './errors';
import {
  assertAllowedStatement,
  leadingKeyword,
  skipComment,
} from './statement';
import type { Keyspace } from './types';

export interface ExtractedPlanKeyspaces {
  userKeyspaces: Keyspace[];
  systemKeyspaces: string[];
  operators: string[];
  mutatingOperators: string[];
}

const MUTATING_OPERATORS: ReadonlySet<string> = new Set([
  'Insert',
  'Upsert',
  'Update',
  'Delete',
  'Merge',
  'CreateIndex',
  'DropIndex',
  'AlterIndex',
  'BuildIndexes',
  'CreatePrimaryIndex',
  'GrantRole',
  'RevokeRole',
  'ExecuteFunction',
]);

const SUBQUERY_OR_KEYSPACE_KEYWORDS: ReadonlySet<string> = new Set([
  'SELECT',
  'FROM',
  'JOIN',
  'NEST',
  'WITH',
  'INFER',
  'EXPLAIN',
  'ADVISE',
  'UNION',
  'INTERSECT',
  'EXCEPT',
]);

function skipQuoteAt(s: string, i: number): number {
  const quote = s.charAt(i);
  if (quote !== "'" && quote !== '"' && quote !== '`') return i;
  let j = i + 1;
  while (j < s.length) {
    if (s.charAt(j) === '\\') {
      j += 2;
      continue;
    }
    if (s.charAt(j) === quote) {
      if (s.charAt(j + 1) === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j++;
  }
  return s.length;
}

function skipTrivia(s: string, start: number): number {
  let i = start;
  while (i < s.length) {
    if (/\s/.test(s.charAt(i))) {
      i++;
      continue;
    }
    const afterComment = skipComment(s, i);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    break;
  }
  return i;
}

/**
 * Returns true if `statement` invokes SQL++ `CURL(...)` outside string/backtick
 * literals and comments (SSRF guard).
 */
export function containsCurlCall(statement: string): boolean {
  const s = statement ?? '';
  let i = 0;
  while (i < s.length) {
    const afterComment = skipComment(s, i);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    const afterQuote = skipQuoteAt(s, i);
    if (afterQuote !== i) {
      i = afterQuote;
      continue;
    }
    if (/[A-Za-z_$]/.test(s.charAt(i))) {
      const m = /^[A-Za-z0-9_$]+/.exec(s.slice(i))!;
      const word = m[0];
      const prev = i > 0 ? s.charAt(i - 1) : '';
      i += word.length;
      // Ignore field paths like `doc.curl` while catching `CURL(...)`.
      if (prev !== '.' && word.toUpperCase() === 'CURL') {
        const nextIdx = skipTrivia(s, i);
        if (s.charAt(nextIdx) === '(') {
          return true;
        }
      }
      continue;
    }
    i++;
  }
  return false;
}

/**
 * Returns true when a SQL expression fragment (inside `ChartConfig` `where`,
 * `filters`, `select`, `groupBy`, `having`, or `orderBy`) contains keywords
 * capable of opening a subquery or referencing another keyspace (`SELECT`,
 * `FROM`, `JOIN`, `NEST`, `WITH`, `INFER`, `system:...`, `CURL(...)`).
 */
export function containsSqlSubqueryOrKeyspaceKeyword(
  fragment: string,
): boolean {
  if (!fragment) return false;
  if (containsCurlCall(fragment)) return true;

  let i = 0;
  while (i < fragment.length) {
    const afterComment = skipComment(fragment, i);
    if (afterComment !== i) {
      i = afterComment;
      continue;
    }
    const afterQuote = skipQuoteAt(fragment, i);
    if (afterQuote !== i) {
      i = afterQuote;
      continue;
    }
    if (/[A-Za-z_]/.test(fragment.charAt(i))) {
      const m = /^[A-Za-z0-9_]+/.exec(fragment.slice(i))!;
      const upper = m[0].toUpperCase();
      const prev = i > 0 ? fragment.charAt(i - 1) : '';
      i += m[0].length;
      if (prev !== '.' && prev !== '$') {
        if (SUBQUERY_OR_KEYSPACE_KEYWORDS.has(upper)) {
          return true;
        }
        if (upper === 'SYSTEM') {
          const nextIdx = skipTrivia(fragment, i);
          if (fragment.charAt(nextIdx) === ':') {
            return true;
          }
        }
      }
      continue;
    }
    i++;
  }
  return false;
}

function isRecord(val: object): val is Record<string, unknown> {
  return !Array.isArray(val);
}

function stripLeadingExplainOrAdvise(statement: string): {
  inner: string;
  wrapper: 'EXPLAIN' | 'ADVISE' | null;
} {
  let i = skipTrivia(statement, 0);
  while (statement.charAt(i) === '(') {
    i = skipTrivia(statement, i + 1);
  }
  const m = /^(EXPLAIN|ADVISE)\b/i.exec(statement.slice(i));
  if (!m) {
    return { inner: statement, wrapper: null };
  }
  const wrapper: 'EXPLAIN' | 'ADVISE' =
    m[1]!.toUpperCase() === 'ADVISE' ? 'ADVISE' : 'EXPLAIN';
  let restIdx = skipTrivia(statement, i + m[0].length);
  if (wrapper === 'ADVISE') {
    const indexKw = /^INDEX\b/i.exec(statement.slice(restIdx));
    if (indexKw) {
      restIdx = skipTrivia(statement, restIdx + indexKw[0].length);
    }
  }
  return { inner: statement.slice(restIdx), wrapper };
}

/**
 * Validates that `statement` is a single read-only SQL++ statement (`SELECT`,
 * `WITH`, `INFER`, `EXPLAIN`, `ADVISE`), contains no `CURL()` call, and does
 * not wrap a mutating statement inside `EXPLAIN` or `ADVISE`.
 *
 * Returns `explainTarget` (the inner `SELECT` / `WITH` / `INFER` statement to
 * pass to `EXPLAIN <explainTarget>`).
 */
export function assertSafeRawStatement(statement: string): {
  explainTarget: string;
  leading: string;
} {
  assertAllowedStatement(statement);
  if (containsCurlCall(statement)) {
    throw new CouchbaseQueryError(
      'STATEMENT_NOT_ALLOWED',
      'CURL() is not permitted in queries',
      statement,
    );
  }

  const leading = leadingKeyword(statement)!;
  const { inner, wrapper } = stripLeadingExplainOrAdvise(statement);
  if (wrapper != null) {
    const innerKw = leadingKeyword(inner);
    if (innerKw !== 'SELECT' && innerKw !== 'WITH' && innerKw !== 'INFER') {
      throw new CouchbaseQueryError(
        'STATEMENT_NOT_ALLOWED',
        `${wrapper} is only allowed on read-only queries (SELECT, WITH, INFER); got ${innerKw ?? 'no keyword'}`,
        statement,
      );
    }
    return { explainTarget: inner, leading: innerKw };
  }

  return { explainTarget: statement, leading };
}

/**
 * Recursively walks a Couchbase Server 8.x `EXPLAIN` result (either a single
 * plan node or the array of rows returned by `EXPLAIN <stmt>`) and extracts
 * every referenced user keyspace (`bucket.scope.collection`), `#system`
 * keyspace (`system:*`), and operator name.
 */
export function extractPlanKeyspaces(
  planNode: unknown,
): ExtractedPlanKeyspaces {
  const userMap = new Map<string, Keyspace>();
  const systemSet = new Set<string>();
  const operators: string[] = [];
  const mutatingSet = new Set<string>();

  function walk(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node)) return;

    const rec = node;
    const op = typeof rec['#operator'] === 'string' ? rec['#operator'] : null;
    if (op) {
      operators.push(op);
      if (MUTATING_OPERATORS.has(op)) {
        mutatingSet.add(op);
      }
    }

    const rawKeyspace =
      typeof rec.keyspace === 'string' && rec.keyspace.length > 0
        ? rec.keyspace
        : null;
    const namespace = typeof rec.namespace === 'string' ? rec.namespace : null;

    if (rawKeyspace) {
      if (
        namespace === '#system' ||
        rawKeyspace.startsWith('system:') ||
        rawKeyspace.startsWith('#system:')
      ) {
        const cleanSys = rawKeyspace.replace(/^#?system:/i, '');
        systemSet.add(`system:${cleanSys}`);
      } else if (op !== 'Alias' && op !== 'ExpressionScan') {
        const bucketVal =
          typeof rec.bucket === 'string' && rec.bucket.length > 0
            ? rec.bucket
            : null;
        const scopeVal =
          typeof rec.scope === 'string' && rec.scope.length > 0
            ? rec.scope
            : '_default';
        const ks: Keyspace = bucketVal
          ? { bucket: bucketVal, scope: scopeVal, collection: rawKeyspace }
          : { bucket: rawKeyspace, scope: scopeVal, collection: '_default' };
        userMap.set(`${ks.bucket}\0${ks.scope}\0${ks.collection}`, ks);
      }
    }

    for (const [k, v] of Object.entries(rec)) {
      if (k === '#operator' || k === '#stats') continue;
      if (v && typeof v === 'object') {
        walk(v);
      }
    }
  }

  walk(planNode);
  return {
    userKeyspaces: [...userMap.values()],
    systemKeyspaces: [...systemSet].sort(),
    operators,
    mutatingOperators: [...mutatingSet],
  };
}
