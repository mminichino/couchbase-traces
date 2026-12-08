import { LuceneSyntaxError, parse } from '@/lucene';

import golden from './fixtures/golden.json';

// golden.json was captured from the Lucene parser this module replaced
// (grammar v3.1.1), so the AST shape and its quirks stay compatible.
describe('lucene parser', () => {
  describe('golden corpus', () => {
    it.each(golden.map(entry => [entry.q, entry] as const))(
      'parses %j like the reference grammar',
      (_query, entry) => {
        if ('error' in entry) {
          expect(() => parse(entry.q)).toThrow(LuceneSyntaxError);
        } else {
          expect(JSON.parse(JSON.stringify(parse(entry.q)))).toEqual(entry.ast);
        }
      },
    );
  });

  it('returns an empty AST for blank input', () => {
    expect(parse('')).toEqual({});
    expect(parse('   ')).toEqual({});
  });

  it('keeps a slash inside a term and never produces a regex term', () => {
    expect(parse('/x/')).toMatchObject({
      left: { term: '/x/', regex: false, quoted: false },
    });
  });

  it('reports a lone operator', () => {
    expect(parse('NOT')).toEqual({ operator: 'NOT' });
  });

  it('marks parenthesized groups and field groups', () => {
    expect(parse('a:(b c)')).toMatchObject({
      left: { parenthesized: true, field: 'a', operator: '<implicit>' },
    });
  });

  it('records offsets, lines and columns', () => {
    const ast = parse('a\nb:c') as {
      left: { termLocation: { end: { offset: number; line: number } } };
      right: { fieldLocation: { start: { line: number; column: number } } };
    };
    expect(ast.left.termLocation.end).toMatchObject({ offset: 2, line: 2 });
    expect(ast.right.fieldLocation.start).toMatchObject({ line: 2, column: 1 });
  });

  it('throws a located syntax error', () => {
    let error: unknown;
    try {
      parse('a AND (b');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(LuceneSyntaxError);
    expect((error as LuceneSyntaxError).message).toMatch(/end of input/);
    expect((error as LuceneSyntaxError).location.start.offset).toBe(8);
  });
});
