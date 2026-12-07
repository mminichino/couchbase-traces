import { splitAndTrimWithBracket } from '@/core/utils';

// Backticks are stripped before the column is spliced into time-bucket and
// time-range text, so a backticked segment takes only identifier characters.
const SEGMENT = /^(?:[A-Za-z_][A-Za-z0-9_]*|`[A-Za-z0-9_$-]+`)$/;
const FIELD_PATH = (text: string): boolean =>
  text.split('.').every(segment => SEGMENT.test(segment));
const TO_DATE = /^toDate\(\s*(\S+)\s*\)$/;

const isAllowedToken = (token: string): boolean => {
  if (FIELD_PATH(token)) return true;
  const inner = TO_DATE.exec(token)?.[1];
  return inner !== undefined && FIELD_PATH(inner);
};

/**
 * Why `expr` is not a valid source `timestampValueExpression`, or `null`.
 *
 * The renderer splices the first column into the statement unquoted, so each
 * comma-separated entry must be a plain field path (backticks allowed around
 * a segment) or `toDate(path)`. Nothing else, so a payload cannot reach the
 * statement text.
 */
export function timestampExpressionError(expr: unknown): string | null {
  if (typeof expr !== 'string' || !expr.trim()) {
    return 'Timestamp expression is required';
  }
  if (expr.length > 512) return 'Timestamp expression is too long';
  const tokens = splitAndTrimWithBracket(expr);
  if (tokens.length === 0 || tokens.length > 4) {
    return 'Timestamp expression must list one to four columns';
  }
  for (const token of tokens) {
    if (!isAllowedToken(token)) {
      return `Timestamp expression entry "${token.slice(0, 60)}" must be a field path or toDate(field path)`;
    }
  }
  return null;
}

export function assertValidTimestampExpression(expr: unknown): void {
  const err = timestampExpressionError(expr);
  if (err) throw new Error(err);
}
