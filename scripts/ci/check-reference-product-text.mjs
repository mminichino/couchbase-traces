#!/usr/bin/env node
// Fails when any disallowed product name (case-insensitive, letter-bounded)
// appears in a tracked file's contents or path, or names a package in
// yarn.lock, outside vendored and history paths. Patterns are stored
// base64-encoded so this script names nothing directly. Deliberate exceptions
// go in reference-product-allowlist.json with a reason; an entry that no
// longer matches fails the check so the list cannot grow silently.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENCODED_TERMS = Object.freeze([
  'ZWxhc3RpY3NlYXJjaA==',
  'a2liYW5h',
  'b3BlbnNlYXJjaA==',
  'eC1wYWNr',
  'eHBhY2s=',
  'aHlwZXJkeA==',
  'Y2xpY2tob3VzZQ==',
  'Y2xpY2tzdGFjaw==',
  'aGR4',
  'Y2hkYg==',
]);

function decodeTerm(b64) {
  return Buffer.from(b64, 'base64').toString('utf8');
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Long names match anywhere, so `<name>Proxy` and `<name>io` are caught. Short
// names need letter-only boundaries to stay out of unrelated words.
const bounded = term =>
  term.length < 7
    ? `(?<![a-z])${escapeRegex(term)}(?![a-z])`
    : escapeRegex(term);

export const PATTERN = new RegExp(
  ENCODED_TERMS.map(decodeTerm).map(bounded).join('|'),
  'i',
);

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

const SKIP_PREFIXES = [
  'node_modules/',
  'docs/history/',
  '.yarn/',
];

const SKIP_EXACT = new Set();

// Generated content frozen into a docs version snapshot. The API pages carry a
// compressed spec blob that matches by chance, and the release notes page is the
// root CHANGELOG.md, which has its own allowlist entry. Neither is hand-written.
const SKIP_PATTERNS = [
  /^docs\/versioned_docs\/[^/]+\/api\//,
  /^docs\/versioned_docs\/[^/]+\/reference\/release-notes\.md$/,
];

const BINARY_EXT = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.pdf',
  '.tgz',
  '.gz',
  '.zip',
  '.wasm',
]);

function isExcludedPath(rel) {
  const normalized = rel.split(path.sep).join('/');
  if (SKIP_EXACT.has(normalized)) return true;
  if (
    normalized
      .split('/')
      .some(part => part === 'node_modules' || part === '.git')
  ) {
    return true;
  }
  if (SKIP_PREFIXES.some(prefix => normalized.startsWith(prefix))) return true;
  if (SKIP_PATTERNS.some(re => re.test(normalized))) return true;
  if (BINARY_EXT.has(path.extname(normalized).toLowerCase())) return true;
  return false;
}

function walkDir(root, dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        SKIP_PREFIXES.some(prefix => `${rel}/`.startsWith(prefix))
      ) {
        continue;
      }
      walkDir(root, full, out);
    } else if (entry.isFile() && !isExcludedPath(rel)) {
      out.push(rel);
    }
  }
  return out;
}

/** Files the guard reads, relative to `root`. Uses `git ls-files` when in a git repo. */
export function targets(root = ROOT) {
  if (fs.existsSync(path.join(root, '.git'))) {
    const stdout = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout
      .split('\0')
      .filter(Boolean)
      .filter(rel => !isExcludedPath(rel))
      .filter(rel => fs.existsSync(path.join(root, rel)));
  }
  return walkDir(root, root, []).sort();
}

/** Scans one file's text line by line for disallowed reference product names. */
export function scanFile(file, text) {
  return text.split('\n').flatMap((line, idx) => {
    const m = PATTERN.exec(line);
    if (!m) return [];
    return [
      {
        file,
        line: idx + 1,
        term: m[0],
        text: line.trim().slice(0, 160),
      },
    ];
  });
}

/** A file whose own path carries a disallowed name. Reported as line 0. */
export function scanPath(file) {
  const m = PATTERN.exec(file);
  return m ? [{ file, line: 0, term: m[0], text: file }] : [];
}

/** Package descriptor lines in yarn.lock (unindented, e.g. `"@scope/name@npm:^1":`). */
export function scanLockfile(file, text) {
  return text.split('\n').flatMap((line, idx) => {
    if (!line || line.startsWith(' ') || line.startsWith('#')) return [];
    const m = PATTERN.exec(line);
    return m
      ? [{ file, line: idx + 1, term: m[0], text: line.trim().slice(0, 160) }]
      : [];
  });
}

/**
 * Allowlist entries: `{ file, match?, reason }`. `match` is a case-insensitive
 * substring of the hit's line (or of the path for a file-name hit); without it
 * the entry covers every hit in that file.
 */
export function loadAllowlist(file) {
  const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const e of entries) {
    if (!e.file || !e.reason?.trim()) {
      throw new Error(
        `allowlist entry needs file and reason: ${JSON.stringify(e)}`,
      );
    }
  }
  return entries;
}

export function check({
  root = ROOT,
  files = targets(root),
  allowlist = [],
} = {}) {
  const hits = [];
  for (const rel of files) {
    // yarn.lock is third-party data: only package descriptor lines count, never
    // the resolved URLs and checksums.
    if (rel === 'yarn.lock') {
      hits.push(
        ...scanLockfile(rel, fs.readFileSync(path.join(root, rel), 'utf8')),
      );
      continue;
    }
    if (isExcludedPath(rel)) continue;
    hits.push(...scanPath(rel));
    const buf = fs.readFileSync(path.join(root, rel));
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    if (!PATTERN.test(text)) continue;
    hits.push(...scanFile(rel, text));
  }
  const used = new Set();
  const failures = hits.filter(h => {
    const lower = h.text.toLowerCase();
    const idx = allowlist.findIndex(
      a =>
        a.file === h.file &&
        (a.match === undefined || lower.includes(a.match.toLowerCase())),
    );
    if (idx === -1) return true;
    used.add(idx);
    return false;
  });
  const stale = allowlist.filter((_, idx) => !used.has(idx));
  return { failures, stale };
}

function main() {
  const allowlistFile = path.join(
    ROOT,
    'scripts',
    'ci',
    'reference-product-allowlist.json',
  );
  const { failures, stale } = check({
    allowlist: loadAllowlist(allowlistFile),
  });
  for (const f of failures) {
    console.error(
      `::error file=${f.file},line=${f.line}::reference product name "${f.term}" found: ${f.text}`,
    );
  }
  for (const s of stale) {
    console.error(
      `::error::stale reference-product allowlist entry (no longer matches): ${s.file} "${s.match ?? '*'}"`,
    );
  }
  if (failures.length || stale.length) {
    console.error(
      'Do not name legacy or reference products in code, docs, file names, or fixtures. See AGENTS.md (naming guard).',
    );
    process.exit(1);
  }
  console.log('reference product text: clean');
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
