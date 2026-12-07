import {
  DEFAULT_MAX_NDJSON_LINE_BYTES,
  NdjsonLineTooLongError,
  StreamingNdjsonParser,
} from '@/fileUpload/ndjsonParser';

function parseInChunks(text: string, cuts: number[], maxLineBytes?: number) {
  const parser = new StreamingNdjsonParser({ maxLineBytes });
  const items: { line: number; record: Record<string, unknown> }[] = [];
  const errors: { line: number; message: string }[] = [];
  let prev = 0;
  for (const cut of [...cuts, text.length]) {
    const out = parser.push(text.slice(prev, cut));
    items.push(...out.items);
    errors.push(...out.errors.map(e => ({ line: e.line, message: e.message })));
    prev = cut;
  }
  const tail = parser.finish();
  items.push(...tail.items);
  errors.push(...tail.errors.map(e => ({ line: e.line, message: e.message })));
  return { items, errors };
}

const nextTick = () => new Promise<void>(resolve => setImmediate(resolve));

describe('StreamingNdjsonParser', () => {
  const sample =
    '\uFEFF{"a":1}\r\n\n{"b":"two"}\nnot json\n[1]\n{"c":{"d":[1,2]}}';

  it('parses lines, CRLF, blank lines, bad rows and an unterminated tail', () => {
    const { items, errors } = parseInChunks(sample, []);
    expect(items).toEqual([
      { line: 1, record: { a: 1 } },
      { line: 3, record: { b: 'two' } },
      { line: 6, record: { c: { d: [1, 2] } } },
    ]);
    expect(errors.map(e => e.line)).toEqual([4, 5]);
  });

  it('yields identical output for every single split position', () => {
    const whole = parseInChunks(sample, []);
    for (let cut = 0; cut <= sample.length; cut++) {
      expect(parseInChunks(sample, [cut])).toEqual(whole);
    }
  });

  it('yields identical output when fed one character at a time', () => {
    const whole = parseInChunks(sample, []);
    const cuts = Array.from({ length: sample.length }, (_, i) => i);
    expect(parseInChunks(sample, cuts)).toEqual(whole);
  });

  it('rejects a complete line over the limit', () => {
    const text = `{"a":"${'x'.repeat(100)}"}\n{"b":1}\n`;
    expect(() => parseInChunks(text, [], 50)).toThrow(NdjsonLineTooLongError);
  });

  it('rejects a pending line once it passes the limit and reports its line', () => {
    const parser = new StreamingNdjsonParser({ maxLineBytes: 100 });
    parser.push('{"a":1}\n');
    parser.push('{"b":"');
    let thrown: unknown;
    try {
      for (let i = 0; i < 10; i++) parser.push('x'.repeat(20));
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(NdjsonLineTooLongError);
    expect((thrown as NdjsonLineTooLongError).line).toBe(2);
    expect((thrown as NdjsonLineTooLongError).maxBytes).toBe(100);
  });

  it('counts UTF-8 bytes, not UTF-16 code units', () => {
    const parser = new StreamingNdjsonParser({ maxLineBytes: 20 });
    expect(() => parser.push('é'.repeat(11))).toThrow(NdjsonLineTooLongError);
    const emoji = new StreamingNdjsonParser({ maxLineBytes: 20 });
    expect(() => emoji.push('😀'.repeat(6))).toThrow(NdjsonLineTooLongError);
  });

  it('accepts a line exactly at the limit', () => {
    const body = '{"a":"xx"}';
    const { items } = parseInChunks(`${body}\n`, [3], body.length);
    expect(items).toHaveLength(1);
  });

  it('rejects a 100 MB body with no newline quickly without stalling the event loop', async () => {
    const chunk = 'x'.repeat(256 * 1024);
    const parser = new StreamingNdjsonParser();
    let fed = 0;
    let slowestStepMs = 0;
    let thrown: unknown;

    const started = performance.now();
    try {
      for (let i = 0; i < (100 * 1024 * 1024) / chunk.length; i++) {
        const t0 = performance.now();
        parser.push(chunk);
        fed += chunk.length;
        await nextTick();
        slowestStepMs = Math.max(slowestStepMs, performance.now() - t0);
      }
    } catch (err) {
      thrown = err;
    }
    const totalMs = performance.now() - started;

    expect(thrown).toBeInstanceOf(NdjsonLineTooLongError);
    // Aborted at the limit instead of consuming the whole body.
    expect(fed).toBeLessThanOrEqual(DEFAULT_MAX_NDJSON_LINE_BYTES);
    // Generous: this guards against reading the whole body, not against a
    // loaded CI host.
    expect(totalMs).toBeLessThan(10000);
    // Each push plus one loop turn stays short, so timers keep firing.
    expect(slowestStepMs).toBeLessThan(1500);
  });

  it('parses one large line spread over thousands of chunks in linear time', () => {
    const timeLine = (chunks: number) => {
      const parts = [
        '{"a":"',
        ...Array.from({ length: chunks }, () => 'y'.repeat(4096)),
        '"}\n',
      ];
      const parser = new StreamingNdjsonParser();
      const started = performance.now();
      let rows = 0;
      for (const part of parts) rows += parser.push(part).items.length;
      expect(rows).toBe(1);
      return performance.now() - started;
    };
    // Relative, not absolute: machine load scales both runs alike. Linear work
    // makes 4x the chunks take about 4x as long; the old whole-buffer re-scan
    // took about 16x.
    timeLine(500);
    const small = Math.max(timeLine(1000), 1);
    const large = timeLine(4000);
    expect(large / small).toBeLessThan(9);
  });
});
