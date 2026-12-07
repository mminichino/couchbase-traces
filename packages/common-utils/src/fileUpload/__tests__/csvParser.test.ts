import { StreamingCsvParser } from '@/fileUpload/csvParser';

type Rows = { line: number; values: string[] }[];

function parse(
  text: string,
  cuts: number[] = [],
  opts = { delimiter: ',', quoteChar: '"' },
): { rows: Rows; errors: string[] } {
  const parser = new StreamingCsvParser(opts);
  const rows: Rows = [];
  const errors: string[] = [];
  let prev = 0;
  for (const cut of [...cuts, text.length]) {
    const out = parser.push(text.slice(prev, cut));
    rows.push(...out.rows);
    errors.push(...out.errors.map(e => e.message));
    prev = cut;
  }
  const tail = parser.finish();
  rows.push(...tail.rows);
  errors.push(...tail.errors.map(e => e.message));
  return { rows, errors };
}

// Small deterministic PRNG so failures are reproducible.
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIXTURES: Record<string, string> = {
  escapedQuotePair:
    'id,msg\n1,"say ""hi"" now"\n2,"""leading"\n3,"trailing"""\n',
  onlyQuotes: 'a,b\n"""",""""""\n',
  emptyQuoted: 'a,b,c\n"","x",""\n',
  crlf: 'a,b\r\n"line1\r\nline2 ""q""",2\r\n"x",y\r\n',
  mixed: '\uFEFFh1,h2,h3\n1,"he said ""no""\nand left",3\n"",,"""",\n"end"',
  quoteAtEof: 'a\n"abc""',
  closedQuoteAtEof: 'a,b\n1,"abc"',
};

describe('StreamingCsvParser quote handling across chunk boundaries', () => {
  it('keeps an escaped quote pair that is split between two chunks', () => {
    const text = 'a,b\n1,"x""y"\n';
    const cut = text.indexOf('""') + 1;
    const split = parse(text, [cut]);
    expect(split.rows.map(r => r.values)).toEqual([
      ['a', 'b'],
      ['1', 'x"y'],
    ]);
    expect(split).toEqual(parse(text));
  });

  it('treats a lone closing quote at the end of a chunk as a close', () => {
    const text = 'a,b\n"x",2\n';
    const cut = text.indexOf('x"') + 2;
    expect(parse(text, [cut]).rows.map(r => r.values)).toEqual([
      ['a', 'b'],
      ['x', '2'],
    ]);
  });

  it('does not report an unterminated field when the file ends on a closing quote', () => {
    const { rows, errors } = parse('a\n"abc"', [6]);
    expect(errors).toEqual([]);
    expect(rows.map(r => r.values)).toEqual([['a'], ['abc']]);
  });

  it('still reports a genuinely unterminated quoted field', () => {
    const { errors } = parse('a\n"abc', [3]);
    expect(errors).toEqual(['Unterminated quoted CSV field at end of file']);
  });

  describe.each(Object.entries(FIXTURES))('%s', (_name, text) => {
    const whole = parse(text);

    it('is identical for every two-way split position', () => {
      for (let cut = 0; cut <= text.length; cut++) {
        expect(parse(text, [cut])).toEqual(whole);
      }
    });

    it('is identical for every three-way split', () => {
      for (let a = 0; a <= text.length; a++) {
        for (let b = a; b <= text.length; b++) {
          expect(parse(text, [a, b])).toEqual(whole);
        }
      }
    });

    it('is identical when fed one character at a time', () => {
      const cuts = Array.from({ length: text.length }, (_, i) => i);
      expect(parse(text, cuts)).toEqual(whole);
    });

    it('is identical for 200 random multi-way splits', () => {
      const rand = mulberry32(text.length * 7919);
      for (let n = 0; n < 200; n++) {
        const parts = 2 + Math.floor(rand() * 8);
        const cuts = Array.from({ length: parts }, () =>
          Math.floor(rand() * (text.length + 1)),
        ).sort((x, y) => x - y);
        expect(parse(text, cuts)).toEqual(whole);
      }
    });
  });

  it('parses the escaped pair fixture to the expected values', () => {
    expect(parse(FIXTURES.escapedQuotePair).rows.map(r => r.values)).toEqual([
      ['id', 'msg'],
      ['1', 'say "hi" now'],
      ['2', '"leading'],
      ['3', 'trailing"'],
    ]);
  });
});
