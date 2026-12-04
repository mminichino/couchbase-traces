import { formatDialect, n1ql } from 'sql-formatter';

/**
 * Formats a SQL++ query string (or raw-SQL macro template) for display.
 *
 * On top of sql-formatter this treats `$__…` template macros as params so the
 * formatter doesn't choke on them (a no-op for already-resolved SQL that
 * contains no macros), and tightens the spacing it inserts after a macro name,
 * so `$__name (` — which `parseMacroArgs` would reject — stays `$__name(`.
 *
 * Throws if the SQL can't be parsed (callers that want resilience should catch).
 */
export function format(query: string, _dialect: 'n1ql' = 'n1ql'): string {
  const formatted = formatDialect(query, {
    dialect: n1ql,
    // sql-formatter can't parse $__macros, so treat them as params.
    paramTypes: { custom: [{ regex: String.raw`\$__\w+` }] },
  });

  return (
    formatted
      // Remove any spaces inserted between a macro name and its opening paren, so `$__name (` → `$__name(`.
      .replace(/\$__(\w+)\s+\(/g, (_m, name) => `$__${name}(`)
  );
}
