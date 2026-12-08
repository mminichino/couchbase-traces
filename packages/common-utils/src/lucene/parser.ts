import type {
  AST,
  Node,
  NodeRangedTerm,
  NodeTerm,
  Operator,
  Position,
  Span,
} from './types';

export class LuceneSyntaxError extends SyntaxError {
  readonly location: Span;

  constructor(message: string, location: Span) {
    super(message);
    this.name = 'SyntaxError';
    this.location = location;
  }
}

const WHITESPACE = new Set([' ', '\t', '\r', '\n', '\f']);

// Characters a backslash may escape; the pair is kept verbatim in the term.
const ESCAPABLE = new Set([
  '+',
  '-',
  '!',
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  '^',
  '"',
  '?',
  ':',
  '\\',
  '&',
  '|',
  "'",
  '/',
  '~',
  '*',
  ' ',
]);

// Characters that end a term. A field name stops at ':' as well; range bounds
// allow ':' but stop at '/'.
const TERM_STOP = new Set([
  ':',
  ' ',
  '\t',
  '\r',
  '\n',
  '\f',
  '{',
  '}',
  '(',
  ')',
  '"',
  '^',
  '~',
  '[',
  ']',
]);
const RANGE_STOP = new Set([...TERM_STOP].filter(c => c !== ':').concat('/'));

// Longest first so "OR NOT" wins over "OR".
const OPERATORS: readonly Operator[] = [
  'OR NOT',
  'AND NOT',
  'OR',
  'AND',
  'NOT',
  '||',
  '&&',
];

const PREFIXES = new Set(['+', '-', '!']);

type Located<T> = { value: T; location: Span };

// Mutable shape the grammar builds. Blank input yields {} and a lone operator
// yields { operator }; callers guard with `'left' in ast`, so those pass
// through under the AST type unchanged.
interface RawNode {
  start?: Operator;
  left?: RawNode | Node;
  operator?: Operator;
  right?: RawNode | Node;
  parenthesized?: boolean;
  field?: string;
  fieldLocation?: Span | null;
}

type Group = RawNode | Node;

type TermParts = Omit<NodeTerm, 'field' | 'fieldLocation'>;

function assertAst(_raw: RawNode): asserts _raw is AST {}

/**
 * Hand-written ordered-choice (PEG style) parser for the Lucene query syntax.
 * Every rule returns null on failure after restoring the cursor, so callers
 * can try the next alternative.
 */
class Parser {
  private pos = 0;
  private farthest = 0;
  constructor(private readonly src: string) {}

  parse(): AST {
    this.skipWhitespace();
    const nodes: RawNode[] = [];
    for (let n = this.node(); n !== null; n = this.node()) nodes.push(n);
    if (this.pos !== this.src.length) {
      this.fail(this.pos);
      throw this.syntaxError();
    }
    const ast: RawNode = nodes.length > 0 ? nodes[0] : {};
    assertAst(ast);
    return ast;
  }

  // --- diagnostics ---------------------------------------------------------

  private fail(at: number): null {
    if (at > this.farthest) this.farthest = at;
    return null;
  }

  private position(offset: number): Position {
    const before = this.src.slice(0, offset);
    const lineStart = before.lastIndexOf('\n') + 1;
    return {
      offset,
      line: before.split('\n').length,
      column: offset - lineStart + 1,
    };
  }

  private span(start: number, end: number): Span {
    return { start: this.position(start), end: this.position(end) };
  }

  private syntaxError(): LuceneSyntaxError {
    const at = this.farthest;
    const found =
      at >= this.src.length ? 'end of input' : `"${this.src.charAt(at)}"`;
    const { line, column } = this.position(at);
    return new LuceneSyntaxError(
      `Unexpected ${found} at line ${line}, column ${column}`,
      this.span(at, Math.min(at + 1, this.src.length)),
    );
  }

  // --- primitives ----------------------------------------------------------

  private atEnd(): boolean {
    if (this.pos >= this.src.length) return true;
    this.fail(this.pos);
    return false;
  }

  private skipWhitespace(): boolean {
    const begin = this.pos;
    while (
      this.pos < this.src.length &&
      WHITESPACE.has(this.src.charAt(this.pos))
    ) {
      this.pos++;
    }
    if (this.pos < this.src.length) this.fail(this.pos);
    return this.pos > begin;
  }

  private literal(text: string): boolean {
    if (this.src.startsWith(text, this.pos)) {
      this.pos += text.length;
      return true;
    }
    this.fail(this.pos);
    return false;
  }

  private digits(): string | null {
    const begin = this.pos;
    while (
      this.pos < this.src.length &&
      /[0-9]/.test(this.src.charAt(this.pos))
    ) {
      this.pos++;
    }
    if (this.pos === begin) return this.fail(this.pos);
    return this.src.slice(begin, this.pos);
  }

  // --- structure -----------------------------------------------------------

  private node(): RawNode | null {
    const begin = this.pos;

    // A lone operator is reported as { operator }.
    const lone = this.operatorExp();
    if (lone !== null) {
      if (this.atEnd()) return { operator: lone };
    }
    this.pos = begin;

    const start = this.operatorExp();
    if (start !== null) {
      const left = this.groupExp();
      if (left !== null) {
        const node: RawNode = { start, left };
        this.attachRight(node);
        return node;
      }
    }
    this.pos = begin;

    if (this.operatorExp() !== null) {
      const right = this.node();
      if (right !== null) return right;
    }
    this.pos = begin;

    const left = this.groupExp();
    if (left !== null) {
      const node: RawNode = { left };
      this.attachRight(node);
      return node;
    }
    this.pos = begin;
    return null;
  }

  // Shared tail of the two group-led alternatives: optional operators, then
  // the remainder of the expression as the right-hand side.
  private attachRight(node: RawNode): void {
    const operators: Operator[] = [];
    for (let op = this.operatorExp(); op !== null; op = this.operatorExp()) {
      operators.push(op);
    }
    const rest: RawNode[] = [];
    for (let n = this.node(); n !== null; n = this.node()) rest.push(n);
    if (rest.length === 0) return;

    const first = rest[0];
    const right = first.right == null ? first.left : first;
    if (right == null) return;
    node.operator = operators.length === 0 ? '<implicit>' : operators[0];
    node.right = right;
  }

  private groupExp(): Group | null {
    const begin = this.pos;
    const field = this.fieldExp();
    if (field !== null) {
      this.skipWhitespace();
      return field;
    }
    this.pos = begin;
    return this.parenExp();
  }

  private parenExp(): RawNode | null {
    const begin = this.pos;
    if (!this.literal('(')) return null;
    this.skipWhitespace();
    const nodes: RawNode[] = [];
    for (let n = this.node(); n !== null; n = this.node()) nodes.push(n);
    if (nodes.length === 0 || !this.literal(')')) {
      this.pos = begin;
      return null;
    }
    this.skipWhitespace();
    nodes[0].parenthesized = true;
    return nodes[0];
  }

  private fieldExp(): Group | null {
    const begin = this.pos;

    let name = this.fieldName();
    const range = this.rangeExp();
    if (range !== null) {
      return Object.assign(range, {
        field: name === null ? '<implicit>' : name.value,
        fieldLocation: name === null ? null : name.location,
      });
    }
    this.pos = begin;

    name = this.fieldName();
    if (name !== null) {
      const group = this.parenExp();
      if (group !== null) {
        group.field = name.value;
        group.fieldLocation = name.location;
        return group;
      }
    }
    this.pos = begin;

    name = this.fieldName();
    const term = this.term();
    if (term === null) {
      this.pos = begin;
      return null;
    }
    return {
      field: name === null ? '<implicit>' : name.value,
      fieldLocation: name === null ? null : name.location,
      ...term,
    };
  }

  private fieldName(): Located<string> | null {
    const label = this.unquotedTerm();
    if (label === null) return null;
    if (!this.literal(':')) {
      this.pos = label.location.start.offset;
      return null;
    }
    this.skipWhitespace();
    return label;
  }

  // --- terms ---------------------------------------------------------------

  private term(): TermParts | null {
    const begin = this.pos;

    const prefix = this.prefix();
    const quoted = this.quotedTerm();
    if (quoted !== null) {
      const proximity = this.modifier('~', () => this.integer());
      const boost = this.modifier('^', () => this.decimalOrInteger());
      this.skipWhitespace();
      const result: TermParts = {
        term: quoted,
        quoted: true,
        regex: false,
        termLocation: this.span(begin, this.pos),
        prefix,
      };
      // A modifier that parses to zero is left off the node entirely, while
      // an absent modifier is reported as null.
      if (proximity !== 0) result.proximity = proximity;
      if (boost !== 0) result.boost = boost;
      return result;
    }
    this.pos = begin;

    const prefixed = this.prefix();
    const label = this.unquotedTerm();
    if (label !== null) {
      const similarity = this.modifier('~', () => this.fuzziness(), 0.5);
      const boost = this.modifier('^', () => this.decimalOrInteger());
      this.skipWhitespace();
      const result: TermParts = {
        term: label.value,
        quoted: false,
        regex: false,
        termLocation: this.span(begin, this.pos),
        prefix: prefixed,
      };
      if (similarity !== 0) result.similarity = similarity;
      if (boost !== 0) result.boost = boost;
      return result;
    }
    this.pos = begin;
    return null;
  }

  // Optional "<marker><value>"; backtracks to before the marker when the
  // value is malformed, leaving the marker for the caller's next rule.
  private modifier(
    marker: string,
    value: () => number | null,
    fallback?: number,
  ): number | null {
    const begin = this.pos;
    if (!this.literal(marker)) return null;
    const parsed = value();
    if (parsed !== null) return parsed;
    if (fallback !== undefined) return fallback;
    this.pos = begin;
    return null;
  }

  private integer(): number | null {
    const text = this.digits();
    return text === null ? null : parseInt(text, 10);
  }

  private decimal(): number | null {
    const begin = this.pos;
    if (!this.literal('0.')) return null;
    const text = this.digits();
    if (text === null) {
      this.pos = begin;
      return null;
    }
    return parseFloat(`0.${text}`);
  }

  private decimalOrInteger(): number | null {
    return this.decimal() ?? this.integer();
  }

  // "~" alone means the default similarity; only "0.<digits>" is a value.
  private fuzziness(): number | null {
    return this.decimal();
  }

  private prefix(): string | null {
    const begin = this.pos;
    this.skipWhitespace();
    const ch = this.src.charAt(this.pos);
    if (this.pos < this.src.length && PREFIXES.has(ch)) {
      this.pos++;
      return ch;
    }
    this.fail(this.pos);
    this.pos = begin;
    return null;
  }

  // Reads one character of a term, treating a backslash plus an escapable
  // character as a single unit. Returns the consumed text or null.
  private termChar(stop: ReadonlySet<string>): string | null {
    if (this.pos >= this.src.length) return this.fail(this.pos);
    const ch = this.src.charAt(this.pos);
    if (ch === '\\' && ESCAPABLE.has(this.src.charAt(this.pos + 1))) {
      const pair = this.src.slice(this.pos, this.pos + 2);
      this.pos += 2;
      return pair;
    }
    if (stop.has(ch)) return this.fail(this.pos);
    this.pos++;
    return ch;
  }

  private unquotedTerm(): Located<string> | null {
    const begin = this.pos;
    let text = '';
    for (
      let c = this.termChar(TERM_STOP);
      c !== null;
      c = this.termChar(TERM_STOP)
    ) {
      text += c;
    }
    if (text === '') return null;
    return { value: text, location: this.span(begin, this.pos) };
  }

  private rangeBound(): string | null {
    let text = '';
    for (
      let c = this.termChar(RANGE_STOP);
      c !== null;
      c = this.termChar(RANGE_STOP)
    ) {
      text += c;
    }
    return text === '' ? null : text;
  }

  private quotedTerm(): string | null {
    const begin = this.pos;
    if (!this.literal('"')) return null;
    let text = '';
    for (;;) {
      if (this.pos >= this.src.length) return this.reset(begin);
      const ch = this.src.charAt(this.pos);
      if (ch === '"') break;
      if (ch === '\\') {
        const next = this.src.charAt(this.pos + 1);
        if (!ESCAPABLE.has(next)) {
          this.fail(this.pos);
          return this.reset(begin);
        }
        text += `\\${next}`;
        this.pos += 2;
        continue;
      }
      text += ch;
      this.pos++;
    }
    this.pos++;
    return text;
  }

  private reset(to: number): null {
    this.pos = to;
    return null;
  }

  private rangeExp(): Omit<NodeRangedTerm, 'field' | 'fieldLocation'> | null {
    const begin = this.pos;
    const open = this.src.charAt(this.pos);
    if (open !== '[' && open !== '{') return this.fail(this.pos);
    this.pos++;

    const min = this.rangeBound();
    if (min !== null) {
      this.skipWhitespace();
      if (this.literal('TO') && this.skipWhitespace()) {
        const max = this.rangeBound();
        const close = this.src.charAt(this.pos);
        if (max !== null && (close === ']' || close === '}')) {
          this.pos++;
          const inclusive =
            open === '['
              ? close === ']'
                ? 'both'
                : 'left'
              : close === '}'
                ? 'none'
                : 'right';
          return { term_min: min, term_max: max, inclusive };
        }
        this.fail(this.pos);
      }
    }
    this.pos = begin;
    return null;
  }

  // --- operators -----------------------------------------------------------

  // An operator must be followed by whitespace or the end of input, so a word
  // such as "ORACLE" stays a term.
  private operatorExp(): Operator | null {
    const begin = this.pos;
    this.skipWhitespace();
    for (const op of OPERATORS) {
      if (this.src.startsWith(op, this.pos)) {
        this.pos += op.length;
        if (this.skipWhitespace() || this.atEnd()) return op;
        break;
      }
      this.fail(this.pos);
    }
    this.pos = begin;
    return null;
  }
}

export function parse(query: string): AST {
  return new Parser(query).parse();
}
