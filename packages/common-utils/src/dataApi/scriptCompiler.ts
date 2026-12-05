import { DataApiError } from './errors';
import {
  type ExprParserCursor,
  parseConditionExpr,
  parsePropertyChain,
  parseValueExpr,
  validateScriptSegment,
} from './scriptParserExpr';
import {
  scriptSyntaxError,
  type ScriptToken,
  tokenizeScript,
} from './scriptTokenizer';

export type ScriptSpec = {
  source: string;
  lang?: string;
  params?: Record<string, unknown>;
};

export type ScriptValueExpr =
  | { kind: 'literal'; value: unknown }
  | { kind: 'param'; path: string[] }
  | { kind: 'field'; path: string[] }
  | {
      kind: 'binary';
      op: '+' | '-' | '*' | '/';
      left: ScriptValueExpr;
      right: ScriptValueExpr;
    };

export type ScriptCondExpr =
  | {
      kind: 'compare';
      op: '==' | '!=' | '<' | '<=' | '>' | '>=';
      left: ScriptValueExpr;
      right: ScriptValueExpr;
    }
  | {
      kind: 'logical';
      op: '&&' | '||';
      left: ScriptCondExpr;
      right: ScriptCondExpr;
    }
  | { kind: 'not'; expr: ScriptCondExpr }
  | { kind: 'truthy'; expr: ScriptValueExpr };

export type ScriptStatement =
  | { kind: 'assign'; path: string[]; value: ScriptValueExpr }
  | { kind: 'remove'; path: string[] }
  | { kind: 'op'; op: 'noop' | 'delete' }
  | {
      kind: 'if';
      cond: ScriptCondExpr;
      thenBranch: ScriptStatement[];
      elseBranch?: ScriptStatement[];
    };

export type CompiledScriptAst = {
  statements: ScriptStatement[];
  usesCtxOp: boolean;
  referencedFields: Set<string>;
};

const FORBIDDEN_KEYWORDS = new Set(
  'for while do switch try catch finally throw new return class def int String Map List Debug'.split(
    ' ',
  ),
);

export function parseScript(spec: ScriptSpec): CompiledScriptAst {
  if (spec.lang !== undefined && spec.lang !== 'painless') {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: `Unsupported script language [${spec.lang}]; only [painless] subset is supported`,
    });
  }
  if (typeof spec.source !== 'string' || spec.source.trim() === '') {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: 'Script [source] must be a non-empty string',
    });
  }

  const tokens = tokenizeScript(spec.source);
  let pos = 0;
  let usesCtxOp = false;
  const referencedFields = new Set<string>();

  const peek = (offset = 0): ScriptToken =>
    tokens[Math.min(pos + offset, tokens.length - 1)]!;
  const next = (): ScriptToken => tokens[pos++]!;
  const expect = (kind: ScriptToken['kind'], val?: string): ScriptToken => {
    const tok = peek();
    if (tok.kind !== kind || (val !== undefined && tok.value !== val)) {
      throw scriptSyntaxError(
        `Expected ${val ? `[${val}]` : kind}, found [${tok.value || 'EOF'}]`,
        tok.line,
        tok.col,
      );
    }
    return next();
  };

  const recordPath = (segments: string[]) => {
    if (segments.length > 0) referencedFields.add(segments.join('.'));
  };

  const cursor: ExprParserCursor = {
    peek,
    next,
    expect,
    tokens,
    getPos: () => pos,
    recordPath,
  };

  const consumeSemicolons = () => {
    while (peek().kind === 'punct' && peek().value === ';') next();
  };

  const parseBlockOrSingle = (): ScriptStatement[] => {
    if (peek().kind === 'punct' && peek().value === '{') {
      next();
      const list: ScriptStatement[] = [];
      while (!(peek().kind === 'punct' && peek().value === '}')) {
        if (peek().kind === 'eof') {
          throw scriptSyntaxError(
            'Unterminated block',
            peek().line,
            peek().col,
          );
        }
        consumeSemicolons();
        if (peek().kind === 'punct' && peek().value === '}') break;
        list.push(parseStatement());
      }
      expect('punct', '}');
      return list;
    }
    return [parseStatement()];
  };

  const parseStatement = (): ScriptStatement => {
    consumeSemicolons();
    const tok = peek();
    if (tok.kind === 'ident' && FORBIDDEN_KEYWORDS.has(tok.value)) {
      throw scriptSyntaxError(
        `Construct [${tok.value}] is not supported in the script subset`,
        tok.line,
        tok.col,
      );
    }
    if (tok.kind === 'ident' && tok.value === 'if') {
      next();
      expect('punct', '(');
      const cond = parseConditionExpr(cursor);
      expect('punct', ')');
      const thenBranch = parseBlockOrSingle();
      let elseBranch: ScriptStatement[] | undefined;
      if (peek().kind === 'ident' && peek().value === 'else') {
        next();
        elseBranch = parseBlockOrSingle();
      }
      return { kind: 'if', cond, thenBranch, elseBranch };
    }

    if (tok.kind === 'ident' && tok.value === 'ctx') {
      next();
      expect('punct', '.');
      const member = expect('ident');
      if (member.value === 'op') {
        expect('op', '=');
        const valTok = expect('string');
        if (valTok.value !== 'noop' && valTok.value !== 'delete') {
          throw scriptSyntaxError(
            `ctx.op may only be assigned 'noop' or 'delete', got [${valTok.value}]`,
            valTok.line,
            valTok.col,
          );
        }
        consumeSemicolons();
        usesCtxOp = true;
        return { kind: 'op', op: valTok.value };
      }
      if (member.value !== '_source') {
        throw scriptSyntaxError(
          `Unsupported ctx property [ctx.${member.value}]`,
          member.line,
          member.col,
        );
      }
      if (
        peek().kind === 'punct' &&
        peek().value === '.' &&
        peek(1).kind === 'ident' &&
        peek(1).value === 'remove' &&
        peek(2).kind === 'punct' &&
        peek(2).value === '('
      ) {
        next();
        next();
        next();
        const pathTok = expect('string');
        expect('punct', ')');
        consumeSemicolons();
        const segs = pathTok.value.split('.').filter(Boolean);
        if (segs.length === 0) {
          throw scriptSyntaxError(
            'ctx._source.remove() requires a non-empty field path',
            pathTok.line,
            pathTok.col,
          );
        }
        segs.forEach(s => validateScriptSegment(s, pathTok));
        recordPath(segs);
        return { kind: 'remove', path: segs };
      }

      const chain = parsePropertyChain(cursor);
      if (chain.length === 0) {
        throw scriptSyntaxError(
          'Assignment target must specify a field on ctx._source',
          tok.line,
          tok.col,
        );
      }
      recordPath(chain);
      const assignOp = peek();
      if (assignOp.kind === 'op' && assignOp.value === '=') {
        next();
        const value = parseValueExpr(cursor);
        consumeSemicolons();
        return { kind: 'assign', path: chain, value };
      }
      if (
        assignOp.kind === 'op' &&
        (assignOp.value === '+=' || assignOp.value === '-=')
      ) {
        next();
        const rhs = parseValueExpr(cursor);
        consumeSemicolons();
        return {
          kind: 'assign',
          path: chain,
          value: {
            kind: 'binary',
            op: assignOp.value === '+=' ? '+' : '-',
            left: { kind: 'field', path: chain },
            right: rhs,
          },
        };
      }
      throw scriptSyntaxError(
        `Expected assignment operator after ctx._source.${chain.join('.')}`,
        assignOp.line,
        assignOp.col,
      );
    }

    throw scriptSyntaxError(
      `Unsupported statement starting with [${tok.value || 'EOF'}]`,
      tok.line,
      tok.col,
    );
  };

  const statements: ScriptStatement[] = [];
  while (peek().kind !== 'eof') {
    consumeSemicolons();
    if (peek().kind === 'eof') break;
    statements.push(parseStatement());
    consumeSemicolons();
  }

  if (statements.length === 0) {
    throw new DataApiError({
      status: 400,
      type: 'illegal_argument_exception',
      reason: 'Script contains no executable statements',
    });
  }

  return { statements, usesCtxOp, referencedFields };
}
