/**
 * Token cursor and fragment vocabulary shared by the restricted SQL++
 * fragment parser (`sqlFragmentParser.ts`).
 */
import { type Token } from './fieldRefs';
import { SQLPP_RESERVED_WORDS } from './reservedWords';

/** Unquoted words that open a statement, a subquery or a second keyspace. */
export const FORBIDDEN_WORDS = new Set([
  'SELECT',
  'FROM',
  'JOIN',
  'NEST',
  'UNNEST',
  'WITH',
  'INFER',
  'EXPLAIN',
  'ADVISE',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'MINUS',
  'INSERT',
  'UPSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'CREATE',
  'DROP',
  'ALTER',
  'GRANT',
  'REVOKE',
  'EXECUTE',
  'PREPARE',
  'BUILD',
  'USE',
  'LET',
  'LETTING',
  'GROUP',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'RETURNING',
  'INTO',
  'CALL',
  'WINDOW',
  'OVER',
  'SYSTEM',
]);

/** Functions that reach outside the row (network access). */
export const FORBIDDEN_FUNCTIONS = new Set(['CURL']);

export const LITERAL_WORDS = new Set(['TRUE', 'FALSE', 'NULL', 'MISSING']);
export const BINDERS = new Set(['IN', 'WITHIN']);

/** What the parsed expression is, for the "boolean expression" check. */
export type ExprKind = 'bool' | 'value' | 'other';

export class FragmentSyntaxError extends Error {}

export class TokenCursor {
  protected pos = 0;
  constructor(protected readonly tokens: Token[]) {}

  done(): boolean {
    return this.pos >= this.tokens.length;
  }

  protected peek(offset = 0): Token | undefined {
    return this.tokens.at(this.pos + offset);
  }

  protected fail(msg: string): never {
    throw new FragmentSyntaxError(msg);
  }

  protected isWord(word: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.kind === 'ident' && !t.quoted && t.text.toUpperCase() === word;
  }

  protected isPunct(text: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.kind === 'punct' && t.text === text;
  }

  protected takeWord(word: string): boolean {
    if (!this.isWord(word)) return false;
    this.pos++;
    return true;
  }

  protected takePunct(text: string): boolean {
    if (!this.isPunct(text)) return false;
    this.pos++;
    return true;
  }

  protected expectPunct(text: string): void {
    if (!this.takePunct(text)) this.fail(`expected "${text}"`);
  }

  protected expectWord(word: string): void {
    if (!this.takeWord(word)) this.fail(`expected ${word}`);
  }

  /** Consumes the punctuation sequence `chars` (e.g. `<`, `=`) or nothing. */
  protected takeOp(...chars: string[]): boolean {
    if (!chars.every((c, i) => this.isPunct(c, i))) return false;
    this.pos += chars.length;
    return true;
  }

  /** A field name or alias: backticked, or an unreserved bare word. */
  protected identName(afterDot: boolean): string {
    const t = this.peek();
    if (t?.kind !== 'ident') this.fail('expected a name');
    if (t.quoted) {
      if (t.text.includes('\\')) this.fail('backslash in quoted identifier');
    } else {
      const upper = t.text.toUpperCase();
      // After a dot the renderer quotes reserved path segments itself.
      if (
        !afterDot &&
        (FORBIDDEN_WORDS.has(upper) || SQLPP_RESERVED_WORDS.has(upper))
      ) {
        this.fail(`reserved word ${upper}`);
      }
      if (upper === 'SYSTEM' && this.isPunct(':', 1))
        this.fail('system keyspace');
    }
    this.pos++;
    return t.text;
  }
}
