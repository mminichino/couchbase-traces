const MAX_CAUSES = 5;

function describe(error: Error): string {
  return error.stack ?? `${error.name}: ${error.message}`;
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Extra `exception.*` attributes for a thrown value. The SDK already records
 * errors and strings; this covers thrown non-errors (as JSON text) and adds an
 * error's cause chain to the stack trace.
 */
export function exceptionAttributes(thrown: unknown): Record<string, string> {
  if (typeof thrown === 'string') return {};
  if (!(thrown instanceof Error)) {
    return { 'exception.message': jsonText(thrown) };
  }

  const seen = new Set<unknown>([thrown]);
  const sections: string[] = [];
  let cause: unknown = thrown.cause;
  while (cause !== undefined && sections.length < MAX_CAUSES) {
    if (seen.has(cause)) break;
    seen.add(cause);
    sections.push(
      `Caused by: ${cause instanceof Error ? describe(cause) : jsonText(cause)}`,
    );
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  if (sections.length === 0) return {};
  return {
    'exception.stacktrace': [describe(thrown), ...sections].join('\n'),
  };
}
