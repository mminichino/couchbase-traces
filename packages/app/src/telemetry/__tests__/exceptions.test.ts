import {
  exceptionAttributes,
  firstError,
  serializeConsoleArgs,
} from '@/telemetry/exceptions';

describe('exceptionAttributes', () => {
  it('describes an error', () => {
    const attrs = exceptionAttributes(new TypeError('bad'));
    expect(attrs['exception.type']).toBe('TypeError');
    expect(attrs['exception.message']).toBe('bad');
    expect(attrs['exception.stacktrace']).toContain('bad');
  });

  it('handles strings and plain objects', () => {
    expect(exceptionAttributes('boom')).toEqual({
      'exception.message': 'boom',
    });
    expect(exceptionAttributes({ a: 1 })).toEqual({
      'exception.message': '{"a":1}',
    });
  });

  it('appends the cause chain, five levels deep at most', () => {
    let error = new Error('level-0');
    for (let i = 1; i <= 8; i++)
      error = new Error(`level-${i}`, { cause: error });
    const stack = exceptionAttributes(error)['exception.stacktrace'];
    expect(stack.match(/Caused by:/g)).toHaveLength(5);
    expect(stack).toContain('level-3');
    expect(stack).not.toContain('level-2');
  });

  it('stops on a cause cycle', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    const stack = exceptionAttributes(a)['exception.stacktrace'];
    expect(stack.match(/Caused by:/g)).toHaveLength(1);
  });
});

describe('serializeConsoleArgs', () => {
  it('joins plain arguments with spaces', () => {
    expect(serializeConsoleArgs(['a', 1, { b: 2 }, undefined])).toBe(
      'a 1 {"b":2} undefined',
    );
  });

  it('consumes arguments for format specifiers', () => {
    expect(
      serializeConsoleArgs(['%s is %d years, %i, %f', 'Al', 42.5, 7.9, '1.5x']),
    ).toBe('Al is 42.5 years, 7, 1.5');
  });

  it('renders objects for %o and %O and drops %c', () => {
    expect(
      serializeConsoleArgs(['%o|%O|%cx', { a: 1 }, [1], 'color:red']),
    ).toBe('{"a":1}|[1]|x');
  });

  it('keeps %% as a percent sign and leftovers after the text', () => {
    expect(serializeConsoleArgs(['100%% %s', 'done', 'extra'])).toBe(
      '100% done extra',
    );
  });

  it('leaves a specifier without an argument alone', () => {
    expect(serializeConsoleArgs(['%s and %s', 'one'])).toBe('one and %s');
  });

  it('renders errors with their stack', () => {
    expect(serializeConsoleArgs([new Error('nope')])).toContain('nope');
  });

  it('survives circular objects', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(serializeConsoleArgs([a])).toBe('{"self":"[Circular]"}');
  });

  it('finds the first error argument', () => {
    const err = new Error('x');
    expect(firstError(['a', err, new Error('y')])).toBe(err);
    expect(firstError(['a'])).toBeUndefined();
  });
});
