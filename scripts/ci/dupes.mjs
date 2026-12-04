#!/usr/bin/env node
// Blocking duplicate-code check.
//
// jscpd's console reporter ignores --baseline-from-ref and prints every clone,
// so "what did this branch add" is only available as an `isNew` flag in the
// JSON report. This wraps the JSON run, renders clones, and exits non-zero if
// any unignored duplicate is present (or if an ignore pattern lacks a reason).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_PACKAGES = [
  'packages/app',
  'packages/api',
  'packages/common-utils',
];
const DEFAULT_CONFIG = join(ROOT, '.jscpd.json');

// Every pattern in .jscpd.json `ignore` must have an entry here explaining why
// it is excluded from duplicate detection.
const IGNORE_REASONS = {
  '**/__tests__/**': 'Unit and integration test suites repeat fixture setup by design.',
  '**/__mocks__/**': 'Jest module mocks mirror upstream interfaces.',
  '**/__snapshots__/**': 'Generated Jest snapshots.',
  '**/__fixtures__/**': 'Static test fixture payloads.',
  '**/*.test.ts': 'Unit test files.',
  '**/*.test.tsx': 'Component test files.',
  '**/*.spec.ts': 'Playwright / spec test files.',
  '**/*.spec.tsx': 'Component spec files.',
  '**/*.stories.tsx': 'Storybook stories enumerate component variants.',
  '**/*.d.ts': 'TypeScript ambient declaration files.',
  'packages/app/tests/e2e/**': 'End-to-end Playwright suites and page objects.',
};

// Cap the number of duplicates listed in the PR comment
const MAX_LISTED_IN_COMMENT = 20;

const argv = process.argv.slice(2);
const all = argv.includes('--all');
const markdown = argv.includes('--markdown');

function readFlag(name) {
  const idx = argv.indexOf(name);
  if (idx === -1) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('--')) {
    console.error(`${name} requires a value`);
    process.exit(1);
  }
  return val;
}

const configPath = resolve(readFlag('--config') ?? DEFAULT_CONFIG);
const rootDir = resolve(readFlag('--root') ?? ROOT);
const packagesArg = readFlag('--paths');
const scanTargets = packagesArg
  ? packagesArg.split(',').filter(Boolean)
  : DEFAULT_PACKAGES;

const explicitBase = readFlag('--base');

function gitRefExists(ref) {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', ref], {
      cwd: rootDir,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

const base = explicitBase ?? 'origin/main';
const useBaseline = !all && (explicitBase != null || gitRefExists(base));

let parsedConfig;
try {
  parsedConfig = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (e) {
  console.error(`Cannot parse ${configPath}: ${e.message}`);
  process.exit(1);
}

const configuredIgnores = Array.isArray(parsedConfig.ignore)
  ? parsedConfig.ignore
  : [];
const undocumentedIgnores = configuredIgnores.filter(
  pattern => !(pattern in IGNORE_REASONS),
);
if (undocumentedIgnores.length > 0) {
  console.error(
    'Every .jscpd.json ignore pattern must have a documented reason in scripts/ci/dupes.mjs (IGNORE_REASONS):\n' +
      undocumentedIgnores.map(p => `  - ${p}`).join('\n'),
  );
  process.exit(1);
}

const out = mkdtempSync(join(tmpdir(), 'jscpd-'));
const bail = message => {
  console.error(message);
  rmSync(out, { recursive: true, force: true });
  process.exit(1);
};

const args = [
  ...scanTargets,
  '--config',
  configPath,
  '--absolute',
  '--no-tips',
  '--reporters',
  'json',
  '--output',
  out,
];
if (useBaseline) args.push('--baseline-from-ref', base);

try {
  execFileSync(join(ROOT, 'node_modules', '.bin', 'jscpd'), args, {
    cwd: rootDir,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
} catch (e) {
  bail(`jscpd failed to run: ${e.message}`);
}

const report = join(out, 'jscpd-report.json');
if (!existsSync(report)) bail('jscpd produced no report.');

const data = JSON.parse(readFileSync(report, 'utf8'));
rmSync(out, { recursive: true, force: true });
const total = data.statistics?.total ?? {};
const rel = p =>
  p.startsWith(`${rootDir}/`) ? p.slice(rootDir.length + 1) : p;
const at = f => `${rel(f.name)}:${f.start}-${f.end}`;
const duplicates = useBaseline
  ? (data.duplicates ?? []).filter(c => c.isNew)
  : (data.duplicates ?? []);
const plural = duplicates.length === 1 ? '' : 's';

if (markdown) {
  const lines = ['## Duplicate code analysis', ''];
  if (duplicates.length === 0) {
    lines.push('No new duplicate code introduced by this PR.');
  } else {
    lines.push(
      `**${duplicates.length} new clone${plural}** introduced by this PR.`,
      '',
    );
    for (const c of duplicates.slice(0, MAX_LISTED_IN_COMMENT)) {
      lines.push(
        `- \`${at(c.firstFile)}\` ↔ \`${at(c.secondFile)}\` — ${c.lines} lines`,
      );
    }
    if (duplicates.length > MAX_LISTED_IN_COMMENT) {
      lines.push(`- …and ${duplicates.length - MAX_LISTED_IN_COMMENT} more`);
    }
    lines.push(
      '',
      'This check is **blocking**. Fold the duplicate into a shared helper, or if',
      'the duplication is deliberate, add the path to `.jscpd.json` `ignore` with a',
      'documented reason in `scripts/ci/dupes.mjs`.',
    );
  }
  lines.push(
    '',
    '---',
    useBaseline
      ? `[jscpd](https://github.com/kucherenko/jscpd) compared this branch against \`${base}\``
      : '[jscpd](https://github.com/kucherenko/jscpd) scanned the full workspace',
    'across app, api and common-utils.',
    `Codebase total: ${total.clones ?? 0} clones (${(total.percentage ?? 0).toFixed(2)}%).`,
    'Run `yarn dupes` locally to reproduce, or `yarn dupes:all` for the full picture.',
  );
  console.log(lines.join('\n'));
  process.exit(duplicates.length > 0 ? 1 : 0);
}

if (duplicates.length === 0) {
  console.log(
    useBaseline
      ? `No new duplicate code vs ${base}.`
      : 'No duplicate code found.',
  );
} else {
  const scope = useBaseline ? `vs ${base}` : 'in app, api and common-utils';
  console.log(`${duplicates.length} clone${plural} ${scope}:\n`);
  for (const c of duplicates) {
    console.log(`  ${at(c.firstFile)}`);
    console.log(`  ${at(c.secondFile)}  (${c.lines} lines)\n`);
  }
}
if (useBaseline) {
  console.log(
    `Total duplication: ${total.clones ?? 0} clones (${(total.percentage ?? 0).toFixed(2)}%). ` +
      'Run `yarn dupes:all` to list them.',
  );
}
if (duplicates.length > 0) {
  process.exit(1);
}
