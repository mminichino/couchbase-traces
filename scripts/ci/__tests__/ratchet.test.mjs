import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { collectCounts, compare, discoverPackages } from '../ratchet.mjs';
import {
  evaluateLintCap,
  parseLintCapArgs,
  parseMaxWarningsFromScript,
  verifyLintCapManifests,
} from '../lint-cap.mjs';

/** Builds a throwaway workspace: { pkgName: { 'src/a.ts': 'source' } }. */
function fixture(packages, workspaces = ['packages/*']) {
  const root = mkdtempSync(path.join(tmpdir(), 'ratchet-'));
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'root', private: true, workspaces }),
  );
  for (const [pkg, files] of Object.entries(packages)) {
    const dir = path.join(root, 'packages', pkg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: pkg }),
    );
    for (const [rel, source] of Object.entries(files)) {
      const file = path.join(dir, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, source);
    }
  }
  test.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('counts escape hatches across a package, not just src/', () => {
  const root = fixture({
    app: {
      'src/a.ts': 'const x = y as any;\n// @ts-ignore\n',
      'scripts/gen.ts': '// eslint-disable-next-line no-console\n',
    },
  });
  assert.deepEqual(collectCounts(root), {
    app: { 'as-any': 1, 'ts-ignore': 1, 'eslint-disable': 1, '@source': 0 },
  });
});

test('`as any` is word-anchored, so prose does not inflate the count', () => {
  const root = fixture({
    app: {
      'src/a.ts': [
        '// true if the user has any dashboards',
        'const klass = node as anything;',
        'const real = node as any;',
      ].join('\n'),
    },
  });
  assert.equal(collectCounts(root).app['as-any'], 1);
});

test('skips node_modules and build output', () => {
  const root = fixture({
    app: {
      'src/a.ts': 'const x = y as any;',
      'node_modules/dep/index.ts': 'const a = b as any;',
      'dist/bundle.ts': 'const a = b as any;',
      // `NEXT_DIST_DIR` renames this, so it is matched by prefix.
      '.next/dev/types/validator.ts': 'const a = b as any;',
      '.next-e2e/dev/types/validator.ts': 'const a = b as any;',
    },
  });
  assert.equal(collectCounts(root).app['as-any'], 1);
});

test('discovers new workspace packages automatically', () => {
  const root = fixture({
    app: { 'src/a.ts': '' },
    'brand-new': { 'src/a.ts': 'const x = y as any;' },
  });
  assert.deepEqual([...discoverPackages(root).keys()].sort(), [
    'app',
    'brand-new',
  ]);
  // Not in the baseline yet, so its implicit ceiling is zero.
  assert.equal(compare(collectCounts(root), { app: {} }).failed, true);
});

test('above baseline fails', () => {
  const { failed, messages } = compare(
    { app: { 'as-any': 3, 'ts-ignore': 0, 'eslint-disable': 0 } },
    { app: { 'as-any': 2, 'ts-ignore': 0, 'eslint-disable': 0 } },
  );
  assert.equal(failed, true);
  assert.match(messages.join('\n'), /app\/as-any: 3 > baseline 2/);
});

test('an advisory pattern above baseline warns instead of failing', () => {
  const { failed, messages } = compare(
    {
      cli: { 'as-any': 0, 'ts-ignore': 0, 'eslint-disable': 0, '@source': 38 },
    },
    {
      cli: { 'as-any': 0, 'ts-ignore': 0, 'eslint-disable': 0, '@source': 37 },
    },
  );
  assert.equal(failed, false);
  assert.match(messages.join('\n'), /! cli\/@source: 38 > baseline 37/);
});

test('an advisory rise does not mask a gated pattern rising too', () => {
  const { failed, messages } = compare(
    {
      cli: { 'as-any': 1, 'ts-ignore': 0, 'eslint-disable': 0, '@source': 38 },
    },
    {
      cli: { 'as-any': 0, 'ts-ignore': 0, 'eslint-disable': 0, '@source': 37 },
    },
  );
  assert.equal(failed, true);
  assert.match(messages.join('\n'), /x cli\/as-any: 1 > baseline 0/);
});

test('at baseline passes quietly', () => {
  const counts = { app: { 'as-any': 2, 'ts-ignore': 0, 'eslint-disable': 0 } };
  assert.deepEqual(compare(counts, counts), {
    failed: false,
    improved: false,
    messages: [],
  });
});

test('below baseline warns but does not fail', () => {
  const { failed, improved, messages } = compare(
    { app: { 'as-any': 1, 'ts-ignore': 0, 'eslint-disable': 0 } },
    { app: { 'as-any': 2, 'ts-ignore': 0, 'eslint-disable': 0 } },
  );
  assert.equal(failed, false);
  assert.equal(improved, true);
  assert.match(messages.join('\n'), /app\/as-any: 1 < baseline 2/);
});

test('a baselined package that vanished is a hard error, not a free pass', () => {
  const { failed, messages } = compare(
    {},
    { app: { 'as-any': 212, 'ts-ignore': 11, 'eslint-disable': 133 } },
  );
  assert.equal(failed, true);
  assert.match(messages.join('\n'), /not a workspace package any more/);
});

test('the committed baseline is not already breached by the real repo', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const baseline = JSON.parse(
    readFileSync(
      path.join(repoRoot, 'scripts/ci/ratchet-baseline.json'),
      'utf8',
    ),
  );
  // Only asserts not-above-baseline: below-baseline is a deliberate warn.
  assert.equal(compare(collectCounts(repoRoot), baseline).failed, false);
});

test('evaluateLintCap fails when --max-warnings sits above measured warnings (P5/P17)', () => {
  const above = evaluateLintCap({
    packageName: '@couchbase-traces/api',
    maxWarnings: 312,
    errorCount: 0,
    warningCount: 310,
    fullPackageLint: true,
  });
  assert.equal(above.ok, false);
  assert.equal(above.reason, 'cap-above-measured');
  assert.match(above.message, /Lower --max-warnings to 310/);

  const exact = evaluateLintCap({
    packageName: '@couchbase-traces/api',
    maxWarnings: 310,
    errorCount: 0,
    warningCount: 310,
    fullPackageLint: true,
  });
  assert.equal(exact.ok, true);

  const exceeded = evaluateLintCap({
    packageName: '@couchbase-traces/api',
    maxWarnings: 310,
    errorCount: 0,
    warningCount: 311,
    fullPackageLint: true,
  });
  assert.equal(exceeded.ok, false);
  assert.equal(exceeded.reason, 'exceeds-cap');

  const withErrors = evaluateLintCap({
    packageName: '@couchbase-traces/api',
    maxWarnings: 310,
    errorCount: 1,
    warningCount: 310,
    fullPackageLint: true,
  });
  assert.equal(withErrors.ok, false);
  assert.equal(withErrors.reason, 'errors');

  // Single-file lint (`yarn lint src/foo.ts`) must not fail for having fewer
  // warnings than the whole-package cap.
  const singleFile = evaluateLintCap({
    packageName: '@couchbase-traces/api',
    maxWarnings: 310,
    errorCount: 0,
    warningCount: 0,
    fullPackageLint: false,
  });
  assert.equal(singleFile.ok, true);
});

test('parseLintCapArgs and parseMaxWarningsFromScript validate --max-warnings', () => {
  assert.equal(
    parseMaxWarningsFromScript(
      'node ../../scripts/ci/lint-cap.mjs . --max-warnings 310',
    ),
    310,
  );
  assert.equal(
    parseMaxWarningsFromScript(
      'node ../../scripts/ci/lint-cap.mjs . --max-warnings=0',
    ),
    0,
  );
  assert.equal(parseMaxWarningsFromScript('eslint .'), null);
  assert.equal(parseMaxWarningsFromScript('eslint . --max-warnings -1'), null);

  const full = parseLintCapArgs(['.', '--ext', '.ts', '--max-warnings', '80']);
  assert.equal(full.maxWarnings, 80);
  assert.equal(full.fullPackageLint, true);
  assert.deepEqual(full.patterns, ['.']);

  const targeted = parseLintCapArgs(['src/index.ts', '--max-warnings=80']);
  assert.equal(targeted.fullPackageLint, false);
  assert.deepEqual(targeted.patterns, ['src/index.ts']);

  assert.throws(() => parseLintCapArgs(['.']), /non-negative integer/);
});

test('verifyLintCapManifests rejects bypassed lint scripts and validates real repo', () => {
  const badRoot = fixture({
    bypassed: {
      'eslint.config.mjs': 'export default [];\n',
    },
  });
  writeFileSync(
    path.join(badRoot, 'packages/bypassed/package.json'),
    JSON.stringify({
      name: '@couchbase-traces/bypassed',
      scripts: { lint: 'npx eslint . --max-warnings 5' },
    }),
  );
  const badResult = verifyLintCapManifests(badRoot);
  assert.equal(badResult.errors.length, 1);
  assert.match(badResult.errors[0], /must invoke scripts\/ci\/lint-cap\.mjs/);

  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const realResult = verifyLintCapManifests(repoRoot);
  assert.deepEqual(realResult.errors, []);
  assert.equal(realResult.entries.length, 7);
});
