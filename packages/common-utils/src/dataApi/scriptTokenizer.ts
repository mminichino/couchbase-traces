import { DataApiError } from './errors';

export type ScriptTokenKind =
  | 'ident'
  | 'string'
  | 'number'
  | 'punct'
  | 'op'
  | 'eof';

export type ScriptToken = {
  kind: ScriptTokenKind;
  value: string;
  line: number;
  col: number;
};

const MULTI_OPS = [
  '===',
  '!==',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '+=',
  '-=',
];
const SINGLE_OPS = new Set(['=', '<', '>', '!', '+', '-', '*', '/']);
const PUNCT = new Set(['.', ',', ';', '(', ')', '{', '}', '[', ']', ':']);

export function tokenizeScript(source: string): ScriptToken[] {
  const tokens: ScriptToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (source.charAt(i) === '\n') {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };

  while (i < source.length) {
    const ch = source.charAt(i);
    if (/\s/.test(ch)) {
      advance();
      continue;
    }
    if (ch === '/' && source.charAt(i + 1) === '/') {
      while (i < source.length && source.charAt(i) !== '\n') advance();
      continue;
    }
    if (ch === '/' && source.charAt(i + 1) === '*') {
      const startLine = line;
      const startCol = col;
      advance(2);
      while (
        i < source.length &&
        !(source.charAt(i) === '*' && source.charAt(i + 1) === '/')
      ) {
        advance();
      }
      if (i >= source.length) {
        throw scriptSyntaxError(
          'Unterminated block comment',
          startLine,
          startCol,
        );
      }
      advance(2);
      continue;
    }

    const startLine = line;
    const startCol = col;

    if (ch === "'" || ch === '"') {
      const quote = ch;
      advance();
      let str = '';
      while (i < source.length && source.charAt(i) !== quote) {
        if (source.charAt(i) === '\\') {
          advance();
          if (i >= source.length) {
            throw scriptSyntaxError(
              'Unterminated string escape',
              startLine,
              startCol,
            );
          }
          const esc = source.charAt(i);
          str +=
            esc === 'n' ? '\n' : esc === 'r' ? '\r' : esc === 't' ? '\t' : esc;
          advance();
        } else {
          str += source.charAt(i);
          advance();
        }
      }
      if (i >= source.length) {
        throw scriptSyntaxError(
          'Unterminated string literal',
          startLine,
          startCol,
        );
      }
      advance();
      tokens.push({
        kind: 'string',
        value: str,
        line: startLine,
        col: startCol,
      });
      continue;
    }

    if (/\d/.test(ch)) {
      let num = '';
      let dots = 0;
      while (i < source.length && /[\d.]/.test(source.charAt(i))) {
        const c = source.charAt(i);
        if (c === '.') dots += 1;
        num += c;
        advance();
      }
      if (dots > 1 || num.startsWith('.') || num.endsWith('.')) {
        throw scriptSyntaxError(
          `Invalid numeric literal [${num}]`,
          startLine,
          startCol,
        );
      }
      tokens.push({
        kind: 'number',
        value: num,
        line: startLine,
        col: startCol,
      });
      continue;
    }

    const matchedMulti = MULTI_OPS.find(op => source.startsWith(op, i));
    if (matchedMulti) {
      advance(matchedMulti.length);
      tokens.push({
        kind: 'op',
        value: matchedMulti,
        line: startLine,
        col: startCol,
      });
      continue;
    }

    if (SINGLE_OPS.has(ch)) {
      advance();
      tokens.push({ kind: 'op', value: ch, line: startLine, col: startCol });
      continue;
    }

    if (PUNCT.has(ch)) {
      advance();
      tokens.push({ kind: 'punct', value: ch, line: startLine, col: startCol });
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let id = '';
      while (i < source.length && /[A-Za-z0-9_$]/.test(source.charAt(i))) {
        id += source.charAt(i);
        advance();
      }
      tokens.push({ kind: 'ident', value: id, line: startLine, col: startCol });
      continue;
    }

    throw scriptSyntaxError(
      `Unexpected character [${ch}]`,
      startLine,
      startCol,
    );
  }

  tokens.push({ kind: 'eof', value: '', line, col });
  return tokens;
}

export function scriptSyntaxError(
  reason: string,
  line: number,
  col: number,
): DataApiError {
  return new DataApiError({
    status: 400,
    type: 'illegal_argument_exception',
    reason: `compile error at line ${line}, col ${col}: ${reason}`,
  });
}
