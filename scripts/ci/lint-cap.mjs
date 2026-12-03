#!/usr/bin/env node
// Tight ESLint warning-cap runner and workspace manifest verifier (P5, P17).
//
// Standard `eslint --max-warnings N` only fails when warnings exceed N, which
// allows caps in `packages/*/package.json` to sit above the actual warning
// count and absorb new warnings silently. Running package `lint` scripts
// through this wrapper runs ESLint once and fails both when warnings exceed N
// and (on a full-package lint) when N sits above the measured warning count.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');
const ESLINT_CONFIG_FILES = [
  'eslint.config.mjs',
  'eslint.config.js',
  'eslint.config.cjs',
];

export function parseMaxWarningsFromScript(lintScript) {
  if (typeof lintScript !== 'string') return null;
  const match = lintScript.match(
    /(?:^|\s)--max-warnings(?:=|\s+)(-?\d+)(?:\s|$)/,
  );
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

export function verifyLintCapManifests(repoRoot) {
  const packagesDir = path.join(repoRoot, 'packages');
  if (!fs.existsSync(packagesDir)) {
    return { entries: [], errors: [] };
  }
  const entries = [];
  const errors = [];
  const dirs = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();

  for (const dir of dirs) {
    const pkgDir = path.join(packagesDir, dir);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    const hasEslintConfig = ESLINT_CONFIG_FILES.some(cfg =>
      fs.existsSync(path.join(pkgDir, cfg)),
    );
    if (!fs.existsSync(pkgJsonPath) || !hasEslintConfig) continue;

    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const packageName = pkg.name ?? `packages/${dir}`;
    const lintScript = pkg.scripts?.lint;
    if (typeof lintScript !== 'string' || lintScript.trim().length === 0) {
      errors.push(
        `${packageName}: missing scripts.lint in packages/${dir}/package.json`,
      );
      continue;
    }
    if (!lintScript.includes('scripts/ci/lint-cap.mjs')) {
      errors.push(
        `${packageName}: scripts.lint in packages/${dir}/package.json must invoke scripts/ci/lint-cap.mjs so --max-warnings cannot sit above the measured count`,
      );
    }
    const maxWarnings = parseMaxWarningsFromScript(lintScript);
    if (maxWarnings === null) {
      errors.push(
        `${packageName}: scripts.lint in packages/${dir}/package.json must declare a non-negative integer --max-warnings cap`,
      );
      continue;
    }
    entries.push({ dir, pkgDir, packageName, lintScript, maxWarnings });
  }

  return { entries, errors };
}

export function parseLintCapArgs(argv) {
  let maxWarnings = null;
  let fix = false;
  let quiet = false;
  let checkWorkspace = false;
  const patterns = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check-workspace') {
      checkWorkspace = true;
    } else if (arg === '--max-warnings') {
      const raw = argv[i + 1];
      i += 1;
      maxWarnings = raw === undefined ? NaN : Number(raw);
    } else if (arg.startsWith('--max-warnings=')) {
      maxWarnings = Number(arg.slice('--max-warnings='.length));
    } else if (arg === '--ext') {
      i += 1;
    } else if (arg.startsWith('--ext=')) {
      // ESLint 9 flat config defines extensions in eslint.config.*; ignore legacy flag.
    } else if (arg === '--fix') {
      fix = true;
    } else if (arg === '--quiet') {
      quiet = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unsupported lint-cap flag: ${arg}`);
    } else {
      patterns.push(arg);
    }
  }

  if (!checkWorkspace) {
    if (!Number.isInteger(maxWarnings) || maxWarnings < 0) {
      throw new Error(
        'lint-cap requires a non-negative integer --max-warnings <count>',
      );
    }
  }

  const normalizedPatterns = patterns.length > 0 ? patterns : ['.'];
  const fullPackageLint =
    !quiet &&
    normalizedPatterns.length === 1 &&
    (normalizedPatterns[0] === '.' || normalizedPatterns[0] === './');

  return {
    checkWorkspace,
    maxWarnings,
    fix,
    quiet,
    patterns: normalizedPatterns,
    fullPackageLint,
  };
}

export function evaluateLintCap({
  packageName,
  maxWarnings,
  errorCount,
  warningCount,
  fullPackageLint = true,
}) {
  if (errorCount > 0) {
    return {
      ok: false,
      reason: 'errors',
      message: `[lint-cap] ${packageName}: ESLint reported ${errorCount} error(s) and ${warningCount} warning(s).`,
    };
  }
  if (warningCount > maxWarnings) {
    return {
      ok: false,
      reason: 'exceeds-cap',
      message: `[lint-cap] ${packageName}: ESLint found ${warningCount} warning(s) (maximum allowed: ${maxWarnings}).`,
    };
  }
  if (fullPackageLint && warningCount < maxWarnings) {
    return {
      ok: false,
      reason: 'cap-above-measured',
      message: `[lint-cap] ${packageName}: --max-warnings cap (${maxWarnings}) is above the measured warning count (${warningCount}). Lower --max-warnings to ${warningCount} in package.json.`,
    };
  }
  return { ok: true, reason: 'ok', message: null };
}

function readPackageName(cwd) {
  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) return path.basename(cwd);
  return (
    JSON.parse(fs.readFileSync(pkgPath, 'utf8')).name ?? path.basename(cwd)
  );
}

function runWorkspaceCheck(repoRoot) {
  const { entries, errors } = verifyLintCapManifests(repoRoot);
  if (errors.length > 0) {
    for (const err of errors) {
      process.stderr.write(`[lint-cap] ${err}\n`);
    }
    return 1;
  }
  let exitCode = 0;
  for (const entry of entries) {
    const res = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '.', '--max-warnings', String(entry.maxWarnings)],
      { cwd: entry.pkgDir, stdio: 'inherit' },
    );
    if (res.status !== 0) {
      exitCode = 1;
    }
  }
  return exitCode;
}

async function runPackageLint(cwd, parsed) {
  const packageName = readPackageName(cwd);
  const eslint = new ESLint({ cwd, fix: parsed.fix });
  const rawResults = await eslint.lintFiles(parsed.patterns);
  if (parsed.fix) {
    await ESLint.outputFixes(rawResults);
  }
  const results = parsed.quiet
    ? ESLint.getErrorResults(rawResults)
    : rawResults;

  const formatter = await eslint.loadFormatter('stylish');
  const formatted = await formatter.format(results);
  if (formatted) {
    process.stdout.write(
      formatted.endsWith('\n') ? formatted : `${formatted}\n`,
    );
  }

  let errorCount = 0;
  let warningCount = 0;
  for (const r of rawResults) {
    errorCount += r.errorCount;
    warningCount += r.warningCount;
  }

  const verdict = evaluateLintCap({
    packageName,
    maxWarnings: parsed.maxWarnings,
    errorCount,
    warningCount,
    fullPackageLint: parsed.fullPackageLint,
  });

  if (!verdict.ok) {
    process.stderr.write(`${verdict.message}\n`);
    return 1;
  }
  return 0;
}

async function main() {
  const parsed = parseLintCapArgs(process.argv.slice(2));
  if (parsed.checkWorkspace) {
    const repoRoot = process.env.CBT_LINT_CAP_ROOT ?? REPO_ROOT;
    process.exit(runWorkspaceCheck(repoRoot));
  }
  const code = await runPackageLint(process.cwd(), parsed);
  process.exit(code);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)
) {
  main().catch(err => {
    process.stderr.write(`[lint-cap] ${err?.message ?? err}\n`);
    process.exit(1);
  });
}
