import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DUPES_SCRIPT = join(ROOT, 'scripts/ci/dupes.mjs');

function runDupes(extraArgs) {
  return spawnSync(process.execPath, [DUPES_SCRIPT, ...extraArgs], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('dupes.mjs passes with exit code 0 when no duplicate clones exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dupes-test-clean-'));
  try {
    writeFileSync(
      join(dir, 'a.ts'),
      'export function add(a: number, b: number) { return a + b; }\n',
    );
    writeFileSync(
      join(dir, 'b.ts'),
      'export function mul(x: number, y: number) { return x * y; }\n',
    );
    const res = runDupes(['--all', '--root', dir, '--paths', dir]);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /No duplicate code found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dupes.mjs fails with exit code 1 when a clone exceeds configured thresholds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dupes-test-clone-'));
  try {
    const repeatedBlock = `
export function computeTelemetryBucketSummary(
  values: number[],
  multiplier: number,
  offset: number,
): { total: number; average: number; adjusted: number } {
  const sum = values.reduce((acc, item) => acc + item * multiplier + offset, 0);
  const average = values.length > 0 ? sum / values.length : 0;
  const adjusted = Math.round((average + offset) * 100) / 100;
  return { total: sum, average, adjusted };
}
`.trimStart();
    writeFileSync(join(dir, 'first.ts'), repeatedBlock);
    writeFileSync(join(dir, 'second.ts'), repeatedBlock);

    const res = runDupes(['--all', '--root', dir, '--paths', dir]);
    assert.equal(res.status, 1, 'Expected non-zero exit status on clone');
    assert.match(res.stdout, /1 clone in app, api and common-utils/);
    assert.match(res.stdout, /first\.ts/);
    assert.match(res.stdout, /second\.ts/);

    const mdRes = runDupes([
      '--all',
      '--markdown',
      '--root',
      dir,
      '--paths',
      dir,
    ]);
    assert.equal(
      mdRes.status,
      1,
      'Expected non-zero exit status in --markdown mode on clone',
    );
    assert.match(mdRes.stdout, /\*\*1 new clone\*\* introduced by this PR/);
    assert.match(mdRes.stdout, /This check is \*\*blocking\*\*/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dupes.mjs fails with exit code 1 when .jscpd.json contains an undocumented ignore pattern', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dupes-test-undoc-'));
  try {
    const cfgPath = join(dir, '.jscpd.json');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        minLines: 5,
        minTokens: 70,
        format: ['typescript', 'tsx'],
        ignore: ['packages/app/src/unexplained-ignore.tsx'],
      }),
    );
    writeFileSync(join(dir, 'a.ts'), 'export const x = 1;\n');
    const res = runDupes([
      '--all',
      '--config',
      cfgPath,
      '--root',
      dir,
      '--paths',
      dir,
    ]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /documented reason/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
