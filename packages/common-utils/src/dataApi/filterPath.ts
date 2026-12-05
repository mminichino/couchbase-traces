/**
 * Applies `filter_path` response projection (comma-separated dot paths with `*`
 * single-segment and `**` multi-segment wildcards, plus leading `-` exclusions).
 */
export function applyFilterPath(
  body: unknown,
  filterPath: string | string[] | undefined,
): unknown {
  if (filterPath === undefined) return body;
  const rawList = Array.isArray(filterPath) ? filterPath : [filterPath];
  const patterns = rawList
    .flatMap(item => item.split(','))
    .map(s => s.trim())
    .filter(Boolean);

  if (patterns.length === 0) return body;

  const includes = patterns
    .filter(p => !p.startsWith('-'))
    .map(p => p.split('.'));
  const excludes = patterns
    .filter(p => p.startsWith('-') && p.length > 1)
    .map(p => p.slice(1).split('.'));

  let current = body;
  if (includes.length > 0) {
    const included = projectInclude(current, includes, []);
    current = included === OMIT ? {} : included;
  }
  if (excludes.length > 0) {
    const excluded = projectExclude(current, excludes, []);
    current = excluded === OMIT ? {} : excluded;
  }
  return current;
}

const OMIT = Symbol('OMIT');

function matchesExactOrAncestor(pattern: string[], path: string[]): boolean {
  return matchSegments(pattern, 0, path, 0, false);
}

function canMatchDescendant(pattern: string[], path: string[]): boolean {
  return matchSegments(pattern, 0, path, 0, true);
}

function matchSegments(
  pattern: string[],
  pi: number,
  path: string[],
  xi: number,
  prefixOnly: boolean,
): boolean {
  while (pi < pattern.length && xi < path.length) {
    const seg = pattern.at(pi) ?? '';
    if (seg === '**') {
      if (pi === pattern.length - 1) return true;
      for (let k = xi; k <= path.length; k++) {
        if (matchSegments(pattern, pi + 1, path, k, prefixOnly)) return true;
      }
      return false;
    }
    if (!segmentMatch(seg, path.at(xi) ?? '')) {
      return false;
    }
    pi += 1;
    xi += 1;
  }
  while (pi < pattern.length && pattern.at(pi) === '**') {
    pi += 1;
  }
  if (xi === path.length) {
    return prefixOnly ? true : pi === pattern.length;
  }
  return false;
}

function segmentMatch(patternSeg: string, actualSeg: string): boolean {
  if (patternSeg === '*' || patternSeg === '**') return true;
  if (!patternSeg.includes('*')) return patternSeg === actualSeg;
  const parts = patternSeg.split('*');
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts.at(i) ?? '';
    if (i === 0) {
      if (!actualSeg.startsWith(part)) return false;
      pos = part.length;
    } else if (i === parts.length - 1) {
      if (!actualSeg.slice(pos).endsWith(part)) return false;
    } else {
      const idx = actualSeg.indexOf(part, pos);
      if (idx === -1) return false;
      pos = idx + part.length;
    }
  }
  return true;
}

function projectInclude(
  value: unknown,
  includes: string[][],
  path: string[],
): unknown {
  if (
    path.length > 0 &&
    includes.some(pat => matchesExactOrAncestor(pat, path))
  ) {
    return value;
  }
  if (value === null || typeof value !== 'object') {
    return OMIT;
  }
  if (Array.isArray(value)) {
    const mapped = value
      .map(item => projectInclude(item, includes, path))
      .filter(item => item !== OMIT);
    return mapped.length > 0 ? mapped : OMIT;
  }
  const entries: [string, unknown][] = [];
  for (const [key, child] of Object.entries(value)) {
    const nextPath = [...path, key];
    if (!includes.some(pat => canMatchDescendant(pat, nextPath))) {
      continue;
    }
    const projected = projectInclude(child, includes, nextPath);
    if (projected !== OMIT) {
      entries.push([key, projected]);
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : OMIT;
}

function projectExclude(
  value: unknown,
  excludes: string[][],
  path: string[],
): unknown {
  if (
    path.length > 0 &&
    excludes.some(pat => matchesExactOrAncestor(pat, path))
  ) {
    return OMIT;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map(item => projectExclude(item, excludes, path))
      .filter(item => item !== OMIT);
  }
  const entries: [string, unknown][] = [];
  for (const [key, child] of Object.entries(value)) {
    const nextPath = [...path, key];
    const projected = projectExclude(child, excludes, nextPath);
    if (projected !== OMIT) {
      entries.push([key, projected]);
    }
  }
  return Object.fromEntries(entries);
}
