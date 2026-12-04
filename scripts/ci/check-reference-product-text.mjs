#!/usr/bin/env node
// Fails when any disallowed reference product name (case-insensitive, word-
// bounded) appears in tracked files outside vendored/upstream paths. Patterns
// are stored base64-encoded so this script names nothing directly (plan D8).
// Deliberate exceptions go in reference-product-allowlist.json with a reason.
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
]);

function decodeTerm(b64) {
  return Buffer.from(b64, 'base64').toString('utf8');
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const PATTERN = new RegExp(
  `\\b(?:${ENCODED_TERMS.map(decodeTerm).map(escapeRegex).join('|')})\\b`,
  'i',
);

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

const SKIP_PREFIXES = [
  'node_modules/',
  'licenses/',
  'docs/upstream/',
  '.yarn/',
];

const SKIP_EXACT = new Set(['yarn.lock']);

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

/** Allowlist entries: `{ file, match, reason }`; `match` is a case-insensitive substring of the hit's line. */
export function loadAllowlist(file) {
  const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const e of entries) {
    if (!e.file || !e.match || !e.reason?.trim()) {
      throw new Error(
        `allowlist entry needs file, match, and reason: ${JSON.stringify(e)}`,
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
    if (isExcludedPath(rel)) continue;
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
      a => a.file === h.file && lower.includes(a.match.toLowerCase()),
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
      `::error::stale reference-product allowlist entry (no longer matches): ${s.file} "${s.match}"`,
    );
  }
  if (failures.length || stale.length) {
    console.error(
      'Do not name reference products in code, docs, or fixtures (docs/plans/access-and-data/README.md, D8).',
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
