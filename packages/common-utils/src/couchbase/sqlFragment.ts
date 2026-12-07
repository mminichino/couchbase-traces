import {
  FragmentSyntaxError,
  type Parser,
  parserFor,
} from './sqlFragmentParser';

export type SqlFragmentKind =
  | 'boolean'
  | 'expression'
  | 'selectList'
  | 'groupByList'
  | 'orderByList'
  // A raw statement chunk (subquery CTE): never structurally valid.
  | 'rawStatement';

export type SqlFragment = {
  /** Config path, e.g. `filters[1].condition` or `with[0].chartConfig.where`. */
  location: string;
  text: string;
  kind: SqlFragmentKind;
};

export type SqlFragmentCheck = { ok: true } | { ok: false; reason: string };

const OK: SqlFragmentCheck = { ok: true };
const SQL_AST_OPERATORS = new Set(['=', '<', '>', '!=', '<=', '>=']);

/** True when `text` has a `--` or block comment outside string literals. */
export function hasSqlComment(text: string): boolean {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quote) {
      if (c === '\\' && quote !== '`') i++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
    } else if (
      (c === '-' && text.charAt(i + 1) === '-') ||
      (c === '/' && text.charAt(i + 1) === '*')
    ) {
      return true;
    }
  }
  return false;
}

function parseList(p: Parser, kind: SqlFragmentKind): void {
  do {
    if (kind === 'selectList' && p.takeStar()) continue;
    p.expression();
    if (kind === 'orderByList') p.optionalSortSuffix();
    else p.optionalAlias();
  } while (p.takeComma());
}

/**
 * Checks that `text` is exactly one SQL++ expression of the given kind:
 * parses with the restricted parser, parentheses balance, no comments,
 * statement keywords, subqueries, set operations, keyspace references or
 * `system:`. An empty fragment is valid (the clause is omitted).
 */
export function checkSqlFragment(
  text: string,
  kind: SqlFragmentKind,
): SqlFragmentCheck {
  if (kind === 'rawStatement') {
    return { ok: false, reason: 'raw SQL++ statements are not validated' };
  }
  if (!text.trim()) return OK;
  try {
    if (hasSqlComment(text)) throw new FragmentSyntaxError('SQL comment');
    const p = parserFor(text);
    if (kind === 'boolean' || kind === 'expression') {
      const exprKind = p.expression();
      if (kind === 'boolean' && exprKind === 'other') {
        throw new FragmentSyntaxError('not a boolean expression');
      }
    } else {
      parseList(p, kind);
    }
    if (!p.done()) throw new FragmentSyntaxError('unexpected trailing tokens');
    return OK;
  } catch (err) {
    if (err instanceof FragmentSyntaxError) {
      return { ok: false, reason: err.message };
    }
    throw err;
  }
}

type Loose = Record<string, unknown>;

const isObj = (v: unknown): v is Loose =>
  v != null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v : undefined;

function derivedColumns(
  list: unknown,
  base: string,
  kind: SqlFragmentKind,
  out: SqlFragment[],
): void {
  if (typeof list === 'string') {
    if (str(list)) out.push({ location: base, text: list, kind });
    return;
  }
  if (!Array.isArray(list)) return;
  list.forEach((item, i) => {
    if (!isObj(item)) return;
    const at = `${base}[${i}]`;
    const value = str(item.valueExpression);
    if (value) {
      out.push({
        location: `${at}.valueExpression`,
        text: value,
        kind: 'expression',
      });
    }
    const cond = str(item.aggCondition);
    if (cond && item.aggConditionLanguage === 'sql') {
      out.push({ location: `${at}.aggCondition`, text: cond, kind: 'boolean' });
    }
  });
}

/** Every user-supplied SQL++ fragment the renderer splices into a statement. */
export function collectSqlFragments(
  config: unknown,
  base = '',
  out: SqlFragment[] = [],
): SqlFragment[] {
  if (!isObj(config)) return out;
  const at = (name: string) => `${base}${name}`;
  const push = (name: string, text: unknown, kind: SqlFragmentKind) => {
    const t = str(text);
    if (t) out.push({ location: at(name), text: t, kind });
  };

  if ((config.whereLanguage ?? 'sql') === 'sql')
    push('where', config.where, 'boolean');
  if ((config.havingLanguage ?? 'sql') === 'sql')
    push('having', config.having, 'boolean');
  push('sampleWeightExpression', config.sampleWeightExpression, 'expression');
  push(
    'implicitColumnExpression',
    config.implicitColumnExpression,
    'expression',
  );
  push('bodyExpression', config.bodyExpression, 'expression');

  if (Array.isArray(config.filters)) {
    config.filters.forEach((f, i) => {
      if (!isObj(f)) return;
      const name = `filters[${i}]`;
      if (f.type === 'sql') push(`${name}.condition`, f.condition, 'boolean');
      else if (f.type === 'sql_ast') {
        push(`${name}.left`, f.left, 'expression');
        push(`${name}.right`, f.right, 'expression');
        if (!SQL_AST_OPERATORS.has(String(f.operator))) {
          out.push({
            location: `${at(name)}.operator`,
            text: String(f.operator),
            kind: 'rawStatement',
          });
        }
      }
    });
  }

  derivedColumns(config.select, at('select'), 'selectList', out);
  derivedColumns(config.groupBy, at('groupBy'), 'groupByList', out);
  if (typeof config.orderBy === 'string') {
    push('orderBy', config.orderBy, 'orderByList');
  } else if (Array.isArray(config.orderBy)) {
    config.orderBy.forEach((s, i) => {
      if (isObj(s))
        push(`orderBy[${i}].valueExpression`, s.valueExpression, 'orderByList');
    });
  }

  if (Array.isArray(config.with)) {
    config.with.forEach((w, i) => {
      if (!isObj(w)) return;
      const name = `with[${i}]`;
      if (isObj(w.sql)) {
        // `isSubquery: false` is an expression alias; otherwise a raw CTE.
        const kind = w.isSubquery === false ? 'expression' : 'rawStatement';
        push(`${name}.sql`, w.sql.sql, kind);
      }
      if (isObj(w.chartConfig))
        collectSqlFragments(w.chartConfig, `${at(name)}.chartConfig.`, out);
    });
  }
  return out;
}

/** The first fragment in `config` that fails the structural check. */
export function findInvalidSqlFragment(
  config: unknown,
): { fragment: SqlFragment; reason: string } | undefined {
  for (const fragment of collectSqlFragments(config)) {
    const res = checkSqlFragment(fragment.text, fragment.kind);
    if (!res.ok) return { fragment, reason: res.reason };
  }
  return undefined;
}

/** True when `config` carries any SQL++ fragment at all. */
export function hasSqlFragments(config: unknown): boolean {
  return collectSqlFragments(config).length > 0;
}
