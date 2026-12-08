export const REDACTED = '[REDACTED]';

const SENSITIVE_PARTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'api_key',
  'apikey',
  'api-key',
  'authorization',
  'cookie',
  'session',
];

export function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_PARTS.some(part => lower.includes(part));
}

function tryParse(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function looksLikeJson(text: string): boolean {
  const first = text.trimStart()[0];
  return first === '{' || first === '[';
}

/** Walks parsed JSON. `changed` records whether anything was hidden. */
function scrub(
  value: unknown,
  allowEmbedded: boolean,
  state: { changed: boolean },
): unknown {
  if (Array.isArray(value)) {
    return value.map(item => scrub(item, allowEmbedded, state));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (isSensitiveKey(key)) {
        out[key] = REDACTED;
        state.changed = true;
      } else {
        out[key] = scrub(inner, allowEmbedded, state);
      }
    }
    return out;
  }
  if (allowEmbedded && typeof value === 'string' && looksLikeJson(value)) {
    const parsed = tryParse(value);
    if (parsed) {
      const inner = { changed: false };
      // Only one level of JSON-in-a-string is unwrapped.
      const cleaned = scrub(parsed.value, false, inner);
      if (inner.changed) {
        state.changed = true;
        return JSON.stringify(cleaned);
      }
    }
  }
  return value;
}

/** Index just past the string literal that opens at `start` (a quote). */
function skipString(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"') return i + 1;
  }
  return text.length;
}

/** Index just past the value that starts at `start`. Runs to the end of a cut value. */
function skipValue(text: string, start: number): number {
  const first = text[start];
  if (first === '"') return skipString(text, start);
  if (first === '{' || first === '[') {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        i = skipString(text, i) - 1;
      } else if (ch === '{' || ch === '[') {
        depth++;
      } else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return text.length;
  }
  let i = start;
  while (i < text.length && !',}] \t\r\n'.includes(text[i])) i++;
  return i;
}

/**
 * Text-level pass for JSON that does not parse, such as a body cut at the
 * size cap. Finds `"key":` pairs and replaces the values of sensitive keys.
 */
function scanAndRedact(text: string): string {
  let out = '';
  let cursor = 0;
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('"', at);
    if (open === -1) break;
    const close = skipString(text, open);
    let after = close;
    while (after < text.length && /\s/.test(text[after])) after++;
    if (text[close - 1] !== '"' || text[after] !== ':') {
      at = close;
      continue;
    }
    after++;
    while (after < text.length && /\s/.test(text[after])) after++;
    let key = text.slice(open + 1, close - 1);
    const decoded = tryParse(`"${key}"`);
    if (decoded && typeof decoded.value === 'string') key = decoded.value;
    if (!isSensitiveKey(key) || after >= text.length) {
      at = close;
      continue;
    }
    const end = skipValue(text, after);
    out += `${text.slice(cursor, after)}"${REDACTED}"`;
    cursor = end;
    at = end;
  }
  return out + text.slice(cursor);
}

export function redactJson(text: string): string {
  const parsed = tryParse(text);
  if (!parsed) return scanAndRedact(text);
  const state = { changed: false };
  const cleaned = scrub(parsed.value, true, state);
  if (!state.changed) return text;
  // Keep the original layout where the value hiding is purely textual.
  const scanned = scanAndRedact(text);
  return tryParse(scanned) && !hasEmbeddedJson(parsed.value)
    ? scanned
    : JSON.stringify(cleaned);
}

function hasEmbeddedJson(value: unknown): boolean {
  if (typeof value === 'string') return looksLikeJson(value);
  if (Array.isArray(value)) return value.some(hasEmbeddedJson);
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some(hasEmbeddedJson);
  }
  return false;
}

function decodeFormKey(raw: string): string {
  const spaced = raw.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

export function redactForm(text: string): string {
  return text
    .split('&')
    .map(pair => {
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      const rawKey = pair.slice(0, eq);
      return isSensitiveKey(decodeFormKey(rawKey))
        ? `${rawKey}=${REDACTED}`
        : pair;
    })
    .join('&');
}
