import { isRecord } from '@/couchbase/cluster';
import { quoteIdent } from '@/couchbase/sqlpp';

import { DataApiError } from './errors';
import { createDslParamBag, type DslParamBag } from './queryDslHelpers';
import type {
  CompiledScriptAst,
  ScriptCondExpr,
  ScriptStatement,
  ScriptValueExpr,
} from './scriptCompiler';

export type ScriptEvalResult = {
  op: 'index' | 'noop' | 'delete';
  doc: Record<string, unknown>;
};

export function evaluateScriptOnDoc(
  ast: CompiledScriptAst,
  sourceDoc: Record<string, unknown>,
  params: Record<string, unknown> = {},
): ScriptEvalResult {
  const doc = structuredClone(sourceDoc);
  let op: 'index' | 'noop' | 'delete' = 'index';

  const execList = (stmts: ScriptStatement[]) => {
    for (const stmt of stmts) {
      if (op === 'noop' || op === 'delete') break;
      switch (stmt.kind) {
        case 'op':
          op = stmt.op;
          break;
        case 'assign':
          setDeep(doc, stmt.path, evalValue(stmt.value, doc, params));
          break;
        case 'remove':
          removeDeep(doc, stmt.path);
          break;
        case 'if':
          if (evalCond(stmt.cond, doc, params)) {
            execList(stmt.thenBranch);
          } else if (stmt.elseBranch) {
            execList(stmt.elseBranch);
          }
          break;
      }
    }
  };

  execList(ast.statements);
  return { op, doc };
}

function getDeep(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj;
  for (const seg of path) {
    if (!isRecord(cur) || !Object.hasOwn(cur, seg)) {
      return undefined;
    }
    cur = Reflect.get(cur, seg);
  }
  return cur;
}

function setDeep(
  obj: Record<string, unknown>,
  path: string[],
  value: unknown,
): void {
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const seg = path.at(i) ?? '';
    const next = Object.hasOwn(cur, seg) ? Reflect.get(cur, seg) : undefined;
    if (!isRecord(next)) {
      const fresh: Record<string, unknown> = {};
      Reflect.set(cur, seg, fresh);
      cur = fresh;
    } else {
      cur = next;
    }
  }
  Reflect.set(cur, path.at(-1) ?? '', value);
}

function removeDeep(obj: Record<string, unknown>, path: string[]): void {
  let cur: unknown = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const seg = path.at(i) ?? '';
    if (!isRecord(cur) || !Object.hasOwn(cur, seg)) return;
    cur = Reflect.get(cur, seg);
  }
  if (isRecord(cur)) {
    Reflect.deleteProperty(cur, path.at(-1) ?? '');
  }
}

function evalValue(
  expr: ScriptValueExpr,
  doc: Record<string, unknown>,
  params: Record<string, unknown>,
): unknown {
  switch (expr.kind) {
    case 'literal':
      return structuredClone(expr.value);
    case 'param': {
      const v = getDeep(params, expr.path);
      return v === undefined ? null : structuredClone(v);
    }
    case 'field': {
      const v = getDeep(doc, expr.path);
      return v === undefined ? null : v;
    }
    case 'binary': {
      const l = evalValue(expr.left, doc, params);
      const r = evalValue(expr.right, doc, params);
      if (expr.op === '+' && (typeof l === 'string' || typeof r === 'string')) {
        return `${l ?? ''}${r ?? ''}`;
      }
      if (typeof l !== 'number' || typeof r !== 'number') {
        throw new DataApiError({
          status: 400,
          type: 'illegal_argument_exception',
          reason: `Script arithmetic operator [${expr.op}] requires numeric operands`,
        });
      }
      if (expr.op === '+') return l + r;
      if (expr.op === '-') return l - r;
      if (expr.op === '*') return l * r;
      if (r === 0) {
        throw new DataApiError({
          status: 400,
          type: 'illegal_argument_exception',
          reason: 'Division by zero in script execution',
        });
      }
      return l / r;
    }
  }
}

function evalCond(
  cond: ScriptCondExpr,
  doc: Record<string, unknown>,
  params: Record<string, unknown>,
): boolean {
  switch (cond.kind) {
    case 'not':
      return !evalCond(cond.expr, doc, params);
    case 'logical':
      return cond.op === '&&'
        ? evalCond(cond.left, doc, params) && evalCond(cond.right, doc, params)
        : evalCond(cond.left, doc, params) || evalCond(cond.right, doc, params);
    case 'truthy':
      return Boolean(evalValue(cond.expr, doc, params));
    case 'compare': {
      const l = evalValue(cond.left, doc, params);
      const r = evalValue(cond.right, doc, params);
      if (cond.op === '==') return l === r;
      if (cond.op === '!=') return l !== r;
      if (
        (typeof l === 'number' && typeof r === 'number') ||
        (typeof l === 'string' && typeof r === 'string')
      ) {
        if (cond.op === '<') return l < r;
        if (cond.op === '<=') return l <= r;
        if (cond.op === '>') return l > r;
        return l >= r;
      }
      return false;
    }
  }
}

export type SqlCompiledScript =
  | {
      canCompileToSql: true;
      setClause: string;
      unsetClause: string;
      parameters: Record<string, unknown>;
    }
  | {
      canCompileToSql: false;
    };

/**
 * Compiles top-level unconditional `SET` / `UNSET` script statements into a
 * parameterized SQL++ mutation clause when safe (`!ast.usesCtxOp` and no nested
 * conditional removals). Complex conditional scripts or `ctx.op` scripts fall
 * back to per-document CAS evaluation so exact semantics are always preserved.
 */
export function tryCompileScriptToSql(
  ast: CompiledScriptAst,
  params: Record<string, unknown> = {},
  alias = 'd',
  paramPrefix = 'sp',
): SqlCompiledScript {
  if (ast.usesCtxOp) {
    return { canCompileToSql: false };
  }
  const bag = createDslParamBag(paramPrefix);
  const docAlias = quoteIdent(alias);
  const setEntries = new Map<string, string>();
  const unsetEntries = new Set<string>();

  for (const stmt of ast.statements) {
    if (stmt.kind === 'assign') {
      // Nested object creation when intermediate object might be missing is safer
      // in per-doc evaluation if path depth > 1; compile single-segment paths
      // directly to SQL++ SET!
      if (stmt.path.length !== 1) {
        return { canCompileToSql: false };
      }
      const target = `${docAlias}.${quoteIdent(stmt.path[0]!)}`;
      if (setEntries.has(target) || unsetEntries.has(target)) {
        return { canCompileToSql: false };
      }
      const sqlVal = compileValueToSql(stmt.value, params, docAlias, bag);
      if (!sqlVal) return { canCompileToSql: false };
      setEntries.set(target, `${target} = ${sqlVal}`);
    } else if (stmt.kind === 'remove') {
      const target = `${docAlias}.${stmt.path.map(quoteIdent).join('.')}`;
      if (setEntries.has(target)) {
        return { canCompileToSql: false };
      }
      unsetEntries.add(target);
    } else {
      return { canCompileToSql: false };
    }
  }

  return {
    canCompileToSql: true,
    setClause: Array.from(setEntries.values()).join(', '),
    unsetClause: Array.from(unsetEntries.values()).join(', '),
    parameters: bag.params,
  };
}

function compileValueToSql(
  expr: ScriptValueExpr,
  params: Record<string, unknown>,
  docAlias: string,
  bag: DslParamBag,
): string | null {
  switch (expr.kind) {
    case 'literal':
      return bag.add(expr.value);
    case 'param': {
      const val = getDeep(params, expr.path);
      return bag.add(val === undefined ? null : val);
    }
    case 'field':
      return `${docAlias}.${expr.path.map(quoteIdent).join('.')}`;
    case 'binary': {
      if (expr.op === '+') {
        // `+` in Painless can concatenate strings whereas SQL++ `+` returns NULL
        // on strings (`||` concatenates); only compile `-`, `*`, `/` or numeric literals.
        const l = compileValueToSql(expr.left, params, docAlias, bag);
        const r = compileValueToSql(expr.right, params, docAlias, bag);
        if (!l || !r) return null;
        if (
          (expr.left.kind === 'literal' &&
            typeof expr.left.value === 'number') ||
          (expr.right.kind === 'literal' &&
            typeof expr.right.value === 'number')
        ) {
          return `(${l} + ${r})`;
        }
        return null;
      }
      const l = compileValueToSql(expr.left, params, docAlias, bag);
      const r = compileValueToSql(expr.right, params, docAlias, bag);
      if (!l || !r) return null;
      return `(${l} ${expr.op} ${r})`;
    }
  }
}
