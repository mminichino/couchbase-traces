const MAX_CAUSES = 5;

function jsonText(value: unknown): string {
  try {
    const seen = new WeakSet<object>();
    return (
      JSON.stringify(value, (_key, inner: unknown) => {
        if (typeof inner === 'bigint') return inner.toString();
        if (inner !== null && typeof inner === 'object') {
          if (seen.has(inner)) return '[Circular]';
          seen.add(inner);
        }
        return inner;
      }) ?? String(value)
    );
  } catch {
    return String(value);
  }
}

/** The stack as the browser gives it, with the message when the stack omits it. */
export function errorText(error: Error): string {
  const stack = error.stack ?? '';
  const head = `${error.name}: ${error.message}`;
  if (!stack) return head;
  return stack.includes(error.message) ? stack : `${head}\n${stack}`;
}

/** `exception.*` attributes for a thrown value, cause chain included. */
export function exceptionAttributes(thrown: unknown): Record<string, string> {
  if (typeof thrown === 'string') return { 'exception.message': thrown };
  if (!(thrown instanceof Error)) {
    return { 'exception.message': jsonText(thrown) };
  }
  const sections = [errorText(thrown)];
  const seen = new Set<unknown>([thrown]);
  let cause: unknown = thrown.cause;
  while (cause !== undefined && sections.length <= MAX_CAUSES) {
    if (seen.has(cause)) break;
    seen.add(cause);
    sections.push(
      `Caused by: ${cause instanceof Error ? errorText(cause) : jsonText(cause)}`,
    );
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return {
    'exception.type': thrown.name,
    'exception.message': thrown.message,
    'exception.stacktrace': sections.join('\n'),
  };
}

function renderValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return errorText(value);
  if (value === undefined) return 'undefined';
  if (typeof value === 'symbol' || typeof value === 'function') {
    return String(value);
  }
  if (value !== null && typeof value === 'object') return jsonText(value);
  return String(value);
}

/**
 * Renders console arguments the way the browser console prints them: a
 * leading format string consumes arguments, the rest follow separated by
 * spaces.
 */
export function serializeConsoleArgs(args: unknown[]): string {
  if (args.length === 0) return '';
  const [first, ...rest] = args;
  if (typeof first !== 'string' || !first.includes('%')) {
    return args.map(renderValue).join(' ');
  }
  let next = 0;
  const text = first.replace(/%([sOodifc%])/g, (match, code: string) => {
    if (code === '%') return '%';
    if (next >= rest.length) return match;
    const value = rest[next++];
    switch (code) {
      case 's':
        return typeof value === 'object' && value !== null
          ? renderValue(value)
          : String(value);
      case 'o':
      case 'O':
        return renderValue(value);
      case 'd':
      case 'i':
        return typeof value === 'object' && value !== null
          ? 'NaN'
          : String(code === 'i' ? parseInt(String(value), 10) : Number(value));
      case 'f':
        return String(parseFloat(String(value)));
      default:
        return ''; // %c: CSS styling has no text form
    }
  });
  return [text, ...rest.slice(next).map(renderValue)].join(' ');
}

/** The first error among console arguments, if any. */
export function firstError(args: unknown[]): Error | undefined {
  return args.find((arg): arg is Error => arg instanceof Error);
}
