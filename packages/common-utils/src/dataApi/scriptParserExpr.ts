import { quoteIdent } from '@/couchbase/sqlpp';

import type { ScriptCondExpr, ScriptValueExpr } from './scriptCompiler';
import { scriptSyntaxError, type ScriptToken } from './scriptTokenizer';

export type ExprParserCursor = {
  peek: (offset?: number) => ScriptToken;
  next: () => ScriptToken;
  expect: (kind: ScriptToken['kind'], val?: string) => ScriptToken;
  tokens: ScriptToken[];
  getPos: () => number;
  recordPath: (segments: string[]) => void;
};

export function validateScriptSegment(seg: string, tok: ScriptToken): void {
  try {
    quoteIdent(seg);
  } catch (err) {
    throw scriptSyntaxError(
      err instanceof Error ? err.message : `Invalid field name [${seg}]`,
      tok.line,
      tok.col,
    );
  }
}

export function parsePropertyChain(c: ExprParserCursor): string[] {
  const segments: string[] = [];
  while (true) {
    if (c.peek().kind === 'punct' && c.peek().value === '.') {
      c.next();
      const id = c.expect('ident');
      validateScriptSegment(id.value, id);
      segments.push(id.value);
    } else if (c.peek().kind === 'punct' && c.peek().value === '[') {
      c.next();
      const key = c.expect('string');
      c.expect('punct', ']');
      for (const seg of key.value.split('.')) {
        validateScriptSegment(seg, key);
        segments.push(seg);
      }
    } else {
      break;
    }
  }
  return segments;
}

export function parseValueExpr(c: ExprParserCursor): ScriptValueExpr {
  let left = parseValueMulDiv(c);
  while (
    c.peek().kind === 'op' &&
    (c.peek().value === '+' || c.peek().value === '-')
  ) {
    const rawOp = c.next().value;
    const op: '+' | '-' = rawOp === '-' ? '-' : '+';
    left = { kind: 'binary', op, left, right: parseValueMulDiv(c) };
  }
  return left;
}

function parseValueMulDiv(c: ExprParserCursor): ScriptValueExpr {
  let left = parseValuePrimary(c);
  while (
    c.peek().kind === 'op' &&
    (c.peek().value === '*' || c.peek().value === '/')
  ) {
    const rawOp = c.next().value;
    const op: '*' | '/' = rawOp === '/' ? '/' : '*';
    left = { kind: 'binary', op, left, right: parseValuePrimary(c) };
  }
  return left;
}

function parseValuePrimary(c: ExprParserCursor): ScriptValueExpr {
  const tok = c.peek();
  if (tok.kind === 'punct' && tok.value === '(') {
    c.next();
    const inner = parseValueExpr(c);
    c.expect('punct', ')');
    return inner;
  }
  if (tok.kind === 'string') {
    c.next();
    return { kind: 'literal', value: tok.value };
  }
  if (tok.kind === 'number') {
    c.next();
    return { kind: 'literal', value: Number(tok.value) };
  }
  if (tok.kind === 'op' && tok.value === '-') {
    c.next();
    const numTok = c.expect('number');
    return { kind: 'literal', value: -Number(numTok.value) };
  }
  if (tok.kind === 'punct' && tok.value === '[') {
    return parseArrayLiteral(c, tok);
  }
  if (tok.kind === 'punct' && tok.value === '{') {
    return parseObjectLiteral(c, tok);
  }
  if (tok.kind === 'ident') {
    if (tok.value === 'true') {
      c.next();
      return { kind: 'literal', value: true };
    }
    if (tok.value === 'false') {
      c.next();
      return { kind: 'literal', value: false };
    }
    if (tok.value === 'null') {
      c.next();
      return { kind: 'literal', value: null };
    }
    if (tok.value === 'params') {
      c.next();
      const chain = parsePropertyChain(c);
      if (chain.length === 0) {
        throw scriptSyntaxError('params must access a key', tok.line, tok.col);
      }
      rejectCallIfPresent(c);
      return { kind: 'param', path: chain };
    }
    if (tok.value === 'ctx') {
      c.next();
      c.expect('punct', '.');
      c.expect('ident', '_source');
      const chain = parsePropertyChain(c);
      if (chain.length === 0) {
        throw scriptSyntaxError(
          'ctx._source must name a field path',
          tok.line,
          tok.col,
        );
      }
      rejectCallIfPresent(c);
      c.recordPath(chain);
      return { kind: 'field', path: chain };
    }
  }
  throw scriptSyntaxError(
    `Unsupported expression [${tok.value || 'EOF'}] in script subset`,
    tok.line,
    tok.col,
  );
}

function rejectCallIfPresent(c: ExprParserCursor): void {
  if (c.peek().kind === 'punct' && c.peek().value === '(') {
    throw scriptSyntaxError(
      'Method calls are not supported in the script subset',
      c.peek().line,
      c.peek().col,
    );
  }
}

function parseArrayLiteral(
  c: ExprParserCursor,
  startTok: ScriptToken,
): ScriptValueExpr {
  c.next();
  const items: unknown[] = [];
  if (!(c.peek().kind === 'punct' && c.peek().value === ']')) {
    while (true) {
      const expr = parseValueExpr(c);
      if (expr.kind !== 'literal') {
        throw scriptSyntaxError(
          'Array literals may only contain literal values',
          startTok.line,
          startTok.col,
        );
      }
      items.push(expr.value);
      if (c.peek().kind === 'punct' && c.peek().value === ',') c.next();
      else break;
    }
  }
  c.expect('punct', ']');
  return { kind: 'literal', value: items };
}

function parseObjectLiteral(
  c: ExprParserCursor,
  startTok: ScriptToken,
): ScriptValueExpr {
  c.next();
  const obj: Record<string, unknown> = {};
  if (!(c.peek().kind === 'punct' && c.peek().value === '}')) {
    while (true) {
      const k = c.peek();
      if (k.kind !== 'string' && k.kind !== 'ident') {
        throw scriptSyntaxError('Expected object key', k.line, k.col);
      }
      c.next();
      c.expect('punct', ':');
      const v = parseValueExpr(c);
      if (v.kind !== 'literal') {
        throw scriptSyntaxError(
          'Object literals may only contain literal values',
          startTok.line,
          startTok.col,
        );
      }
      obj[k.value] = v.value;
      if (c.peek().kind === 'punct' && c.peek().value === ',') c.next();
      else break;
    }
  }
  c.expect('punct', '}');
  return { kind: 'literal', value: obj };
}

export function parseConditionExpr(c: ExprParserCursor): ScriptCondExpr {
  return parseCondOr(c);
}

function parseCondOr(c: ExprParserCursor): ScriptCondExpr {
  let left = parseCondAnd(c);
  while (c.peek().kind === 'op' && c.peek().value === '||') {
    c.next();
    left = { kind: 'logical', op: '||', left, right: parseCondAnd(c) };
  }
  return left;
}

function parseCondAnd(c: ExprParserCursor): ScriptCondExpr {
  let left = parseCondUnary(c);
  while (c.peek().kind === 'op' && c.peek().value === '&&') {
    c.next();
    left = { kind: 'logical', op: '&&', left, right: parseCondUnary(c) };
  }
  return left;
}

function parseCondUnary(c: ExprParserCursor): ScriptCondExpr {
  if (c.peek().kind === 'op' && c.peek().value === '!') {
    c.next();
    return { kind: 'not', expr: parseCondUnary(c) };
  }
  if (
    c.peek().kind === 'punct' &&
    c.peek().value === '(' &&
    isParenCondition(c.tokens, c.getPos())
  ) {
    c.next();
    const inner = parseConditionExpr(c);
    c.expect('punct', ')');
    return inner;
  }
  const left = parseValueExpr(c);
  const opTok = c.peek();
  if (opTok.kind === 'op') {
    const cmpOp = normalizeCompareOp(opTok.value);
    if (cmpOp !== null) {
      c.next();
      return { kind: 'compare', op: cmpOp, left, right: parseValueExpr(c) };
    }
  }
  return { kind: 'truthy', expr: left };
}

const COND_OPS = new Set([
  '==',
  '===',
  '!=',
  '!==',
  '<',
  '<=',
  '>',
  '>=',
  '&&',
  '||',
  '!',
]);

function normalizeCompareOp(
  raw: string,
): '==' | '!=' | '<' | '<=' | '>' | '>=' | null {
  if (raw === '==' || raw === '===') return '==';
  if (raw === '!=' || raw === '!==') return '!=';
  if (raw === '<' || raw === '<=' || raw === '>' || raw === '>=') return raw;
  return null;
}

function isParenCondition(tokens: ScriptToken[], startPos: number): boolean {
  let depth = 0;
  for (let i = startPos; i < tokens.length; i++) {
    const t = tokens.at(i)!;
    if (t.kind === 'punct' && t.value === '(') depth += 1;
    else if (t.kind === 'punct' && t.value === ')') {
      depth -= 1;
      if (depth === 0) return false;
    } else if (depth === 1 && t.kind === 'op' && COND_OPS.has(t.value)) {
      return true;
    }
  }
  return false;
}
