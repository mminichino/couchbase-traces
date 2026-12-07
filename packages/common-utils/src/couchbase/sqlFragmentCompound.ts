/**
 * Compound expression forms (calls, CASE, quantifiers, comprehensions) of the
 * restricted SQL++ fragment parser. `expression` is supplied by the concrete
 * parser in `sqlFragmentParser.ts`.
 */
import {
  BINDERS,
  type ExprKind,
  FORBIDDEN_FUNCTIONS,
  FORBIDDEN_WORDS,
  TokenCursor,
} from './sqlFragmentCursor';

export abstract class CompoundParser extends TokenCursor {
  abstract expression(): ExprKind;

  protected wordAt(offset: number): string {
    const t = this.peek(offset);
    return t?.kind === 'ident' && !t.quoted ? t.text.toUpperCase() : '';
  }

  protected list(close: string): void {
    do {
      this.expression();
    } while (this.takePunct(',') && !this.isPunct(close));
  }

  protected call(upper: string): ExprKind {
    if (FORBIDDEN_FUNCTIONS.has(upper) || FORBIDDEN_WORDS.has(upper)) {
      this.fail(`function ${upper} is not allowed`);
    }
    this.pos += 2;
    if (upper === 'CAST') {
      this.expression();
      this.expectWord('AS');
      this.identName(true);
      this.expectPunct(')');
      return 'value';
    }
    if (this.takePunct('*')) {
      this.expectPunct(')');
      return 'value';
    }
    if (!this.isPunct(')')) {
      if (!this.takeWord('DISTINCT')) this.takeWord('ALL');
      this.list(')');
    }
    this.expectPunct(')');
    return 'value';
  }

  protected caseExpr(): ExprKind {
    this.pos++;
    if (!this.isWord('WHEN')) this.expression();
    let whens = 0;
    while (this.takeWord('WHEN')) {
      this.expression();
      this.expectWord('THEN');
      this.expression();
      whens++;
    }
    if (whens === 0) this.fail('CASE needs a WHEN');
    if (this.takeWord('ELSE')) this.expression();
    this.expectWord('END');
    return 'value';
  }

  private bindings(): void {
    do {
      this.identName(false);
      if (!BINDERS.has(this.wordAt(0))) this.fail('expected IN or WITHIN');
      this.pos++;
      this.expression();
    } while (this.takePunct(','));
  }

  protected quantifier(): ExprKind {
    this.pos++;
    if (this.takeWord('AND')) this.expectWord('EVERY');
    this.bindings();
    this.expectWord('SATISFIES');
    this.expression();
    this.expectWord('END');
    return 'bool';
  }

  protected comprehension(word: string): ExprKind {
    this.pos++;
    this.expression();
    if (word === 'OBJECT') {
      this.expectPunct(':');
      this.expression();
    }
    this.expectWord('FOR');
    this.bindings();
    if (this.takeWord('WHEN')) this.expression();
    this.expectWord('END');
    return 'value';
  }
}
