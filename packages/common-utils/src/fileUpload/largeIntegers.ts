/**
 * Integers outside the IEEE-754 safe range (|n| > 2^53 - 1) cannot round-trip
 * through a JS `number`. Upload keeps them as strings so the value written to
 * Couchbase is exactly the value in the file.
 */

// Number.MAX_SAFE_INTEGER (9007199254740991) has 16 digits.
const MAX_SAFE_DIGITS = 16;

/** True when `raw` is a plain integer literal outside the safe integer range. */
export function isUnsafeIntegerString(raw: string): boolean {
  const s = raw.trim();
  const digits = s.startsWith('-') || s.startsWith('+') ? s.slice(1) : s;
  if (digits.length < MAX_SAFE_DIGITS || !/^\d+$/.test(digits)) return false;
  return BigInt(digits) > BigInt(Number.MAX_SAFE_INTEGER);
}

const DIGIT_RUN = /\d{16}/;

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/**
 * Wraps unsafe integer literals (outside strings) in quotes so `JSON.parse`
 * keeps their exact digits. Fractions and exponents are left alone. Lines
 * without a run of 16 digits are returned untouched without being scanned.
 */
export function quoteUnsafeIntegerLiterals(text: string): string {
  if (!DIGIT_RUN.test(text)) return text;

  const n = text.length;
  let out = '';
  let copiedUpTo = 0;
  let inString = false;
  let i = 0;

  while (i < n) {
    const code = text.charCodeAt(i);
    if (inString) {
      if (code === 92) {
        i += 2;
        continue;
      }
      if (code === 34) inString = false;
      i++;
      continue;
    }
    if (code === 34) {
      inString = true;
      i++;
      continue;
    }
    if (code !== 45 && !isDigit(code)) {
      i++;
      continue;
    }

    const start = i;
    if (code === 45) i++;
    const digitsStart = i;
    while (i < n && isDigit(text.charCodeAt(i))) i++;
    const digitCount = i - digitsStart;
    const next = text.charCodeAt(i);
    if (next === 46 || next === 101 || next === 69) {
      // Fraction or exponent: not an integer literal, skip the whole token.
      i++;
      while (i < n && /[0-9eE+\-.]/.test(text.charAt(i))) i++;
      continue;
    }
    if (digitCount >= MAX_SAFE_DIGITS) {
      const token = text.slice(start, i);
      if (isUnsafeIntegerString(token)) {
        out += `${text.slice(copiedUpTo, start)}"${token}"`;
        copiedUpTo = i;
      }
    }
  }

  return copiedUpTo === 0 ? text : out + text.slice(copiedUpTo);
}

/** `JSON.parse` that keeps integers above 2^53 as exact digit strings. */
export function parseJsonPreservingLargeIntegers(text: string): unknown {
  return JSON.parse(quoteUnsafeIntegerLiterals(text));
}
