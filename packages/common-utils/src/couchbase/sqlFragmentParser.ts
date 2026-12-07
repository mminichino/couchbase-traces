/**
 * Restricted SQL++ expression parser used to validate user-supplied fragments
 * (filters, select items, group-by, order-by, having) before they are spliced
 * into a rendered statement. It accepts one expression and nothing else:
 * no statements, subqueries, set operations, keyspace references or `system:`.
 *
 * It recognises the expression subset the query builders emit; anything it
 * cannot parse is refused (fail closed). Parsing succeeds only when every
 * token is consumed, so a payload that closes the fragment's parentheses early
 * (`1=1) OR (1=1`) leaves tokens behind or unbalances the parentheses.
 */
import { tokenizeSqlpp } from './fieldRefs';
import { CompoundParser } from './sqlFragmentCompound';
import {
  BINDERS,
  type ExprKind,
  FragmentSyntaxError,
  LITERAL_WORDS,
} from './sqlFragmentCursor';

export { type ExprKind, FragmentSyntaxError } from './sqlFragmentCursor';

class Parser extends CompoundParser {
  // ---- expression levels, lowest precedence first ----

  expression(): ExprKind {
    let kind = this.andExpr();
    while (this.takeWord('OR')) {
      this.andExpr();
      kind = 'bool';
    }
    return kind;
  }

  private andExpr(): ExprKind {
    let kind = this.notExpr();
    while (this.takeWord('AND')) {
      this.notExpr();
      kind = 'bool';
    }
    return kind;
  }

  private notExpr(): ExprKind {
    if (this.takeWord('NOT')) {
      this.notExpr();
      return 'bool';
    }
    return this.comparison();
  }

  private comparison(): ExprKind {
    let kind = this.concat();
    for (;;) {
      if (
        this.takeOp('=', '=') ||
        this.takeOp('!', '=') ||
        this.takeOp('<', '>') ||
        this.takeOp('<', '=') ||
        this.takeOp('>', '=') ||
        this.takeOp('=') ||
        this.takeOp('<') ||
        this.takeOp('>')
      ) {
        this.concat();
      } else if (this.isWord('IS')) {
        this.pos++;
        this.takeWord('NOT');
        if (
          !['NULL', 'MISSING', 'UNKNOWN', 'VALUED'].some(w => this.takeWord(w))
        ) {
          this.fail('expected NULL, MISSING, UNKNOWN or VALUED');
        }
      } else {
        const negated = this.isWord('NOT') && !this.isWord('NOT', 1);
        const o = negated ? 1 : 0;
        if (this.isWord('LIKE', o) || this.isWord('ILIKE', o)) {
          this.pos += o + 1;
          this.concat();
          if (this.takeWord('ESCAPE')) this.concat();
        } else if (BINDERS.has(this.wordAt(o))) {
          this.pos += o + 1;
          if (this.takePunct('(')) {
            // `IN ('a', 'b')`; the renderer rewrites it to an array literal.
            this.list(')');
            this.expectPunct(')');
          } else {
            this.concat();
          }
        } else if (this.isWord('BETWEEN', o)) {
          this.pos += o + 1;
          this.concat();
          this.expectWord('AND');
          this.concat();
        } else {
          return kind;
        }
      }
      kind = 'bool';
    }
  }

  private concat(): ExprKind {
    let kind = this.additive();
    while (this.isPunct('|') && this.isPunct('|', 1)) {
      this.pos += 2;
      this.additive();
      kind = 'other';
    }
    return kind;
  }

  private additive(): ExprKind {
    let kind = this.multiplicative();
    while (this.isPunct('+') || this.isPunct('-')) {
      this.pos++;
      this.multiplicative();
      kind = 'other';
    }
    return kind;
  }

  private multiplicative(): ExprKind {
    let kind = this.unary();
    while (this.isPunct('*') || this.isPunct('/') || this.isPunct('%')) {
      this.pos++;
      this.unary();
      kind = 'other';
    }
    return kind;
  }

  private unary(): ExprKind {
    if (this.isPunct('-') || this.isPunct('+')) {
      this.pos++;
      this.unary();
      return 'other';
    }
    if (this.takeWord('EXISTS')) {
      this.unary();
      return 'bool';
    }
    return this.postfix();
  }

  private postfix(): ExprKind {
    let kind = this.primary();
    for (;;) {
      if (this.isPunct('.') && !this.isPunct('*', 1)) {
        this.pos++;
        if (this.takePunct('[')) {
          this.expression();
          this.expectPunct(']');
        } else {
          this.identName(true);
        }
      } else if (this.takePunct('[')) {
        if (!this.takePunct('*')) {
          this.expression();
          if (this.takePunct(':')) {
            if (!this.isPunct(']')) this.expression();
          }
        }
        this.expectPunct(']');
      } else {
        return kind;
      }
      kind = 'value';
    }
  }

  private primary(): ExprKind {
    const t = this.peek();
    if (!t) this.fail('unexpected end of expression');
    if (t.kind === 'number') {
      this.pos++;
      return 'other';
    }
    if (t.kind === 'string') {
      this.pos++;
      return 'other';
    }
    if (t.kind === 'param') {
      // `$__timeInterval(x)` style macros are calls; `$name` is a parameter.
      if (this.isPunct('(', 1)) return this.call(t.text.toUpperCase());
      this.pos++;
      return 'value';
    }
    if (t.kind === 'punct') return this.groupOrLiteral(t.text);
    if (t.kind === 'ident' && !t.quoted) {
      const upper = t.text.toUpperCase();
      if (LITERAL_WORDS.has(upper)) {
        this.pos++;
        return upper === 'TRUE' || upper === 'FALSE' ? 'bool' : 'other';
      }
      if (upper === 'CASE') return this.caseExpr();
      if (['ANY', 'SOME', 'EVERY'].includes(upper)) return this.quantifier();
      if (
        ['ARRAY', 'FIRST', 'OBJECT'].includes(upper) &&
        !this.isPunct('(', 1)
      ) {
        return this.comprehension(upper);
      }
      if (this.isPunct('(', 1)) return this.call(upper);
    }
    this.identName(false);
    return 'value';
  }

  private groupOrLiteral(open: string): ExprKind {
    this.pos++;
    if (open === '(') {
      const kind = this.expression();
      this.expectPunct(')');
      return kind;
    }
    if (open === '[') {
      if (!this.isPunct(']')) this.list(']');
      this.expectPunct(']');
      return 'other';
    }
    if (open === '{') {
      while (!this.isPunct('}')) {
        const key = this.peek();
        if (key?.kind === 'string' || key?.kind === 'ident') this.pos++;
        else this.fail('expected an object key');
        this.expectPunct(':');
        this.expression();
        if (!this.takePunct(',')) break;
      }
      this.expectPunct('}');
      return 'other';
    }
    return this.fail(`unexpected "${open}"`);
  }

  /** `AS alias` where alias is a name or a double-quoted string. */
  optionalAlias(): void {
    if (!this.takeWord('AS')) return;
    const t = this.peek();
    if (t?.kind === 'string') this.pos++;
    else this.identName(true);
  }

  /** `*` or `alias.*` at the start of a select item. */
  takeStar(): boolean {
    if (this.takePunct('*')) return true;
    if (
      this.peek()?.kind === 'ident' &&
      this.isPunct('.', 1) &&
      this.isPunct('*', 2)
    ) {
      this.pos += 3;
      return true;
    }
    return false;
  }

  /** `ASC`/`DESC` and `NULLS FIRST|LAST` after an order-by expression. */
  optionalSortSuffix(): void {
    if (!this.takeWord('ASC')) this.takeWord('DESC');
    if (this.takeWord('NULLS') && !this.takeWord('FIRST'))
      this.expectWord('LAST');
  }

  takeComma(): boolean {
    return this.takePunct(',');
  }
}

export function parserFor(text: string): Parser {
  const tokens = tokenizeSqlpp(text);
  if (tokens === null) throw new FragmentSyntaxError('unterminated literal');
  const depth = new Map<string, number>([
    ['(', 0],
    ['[', 0],
    ['{', 0],
  ]);
  const opener = new Map<string, string>([
    [')', '('],
    [']', '['],
    ['}', '{'],
  ]);
  for (const t of tokens) {
    if (t.kind !== 'punct') continue;
    if (t.text === ';') throw new FragmentSyntaxError('semicolon');
    const current = depth.get(t.text);
    if (current !== undefined) depth.set(t.text, current + 1);
    const open = opener.get(t.text);
    if (open !== undefined) {
      const next = (depth.get(open) ?? 0) - 1;
      depth.set(open, next);
      if (next < 0) throw new FragmentSyntaxError('unbalanced parentheses');
    }
  }
  if (Array.from(depth.values()).some(n => n !== 0)) {
    throw new FragmentSyntaxError('unbalanced parentheses');
  }
  return new Parser(tokens);
}

export type { Parser };
