import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const SLOTS = path.join(REPO, 'scripts', 'slots.sh');
const WITH_SLOTS = path.join(REPO, 'scripts', 'with-slots.sh');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-slots-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A throwaway git worktree whose folder name picks the slot. */
function worktree(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'packages', 'api'), { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
  return dir;
}

// No inherited CBT_* variables, so a developer's shell can't leak into results.
const cleanEnv = (extra = {}) => ({
  PATH: process.env.PATH,
  HOME: path.join(tmp, 'home'),
  ...extra,
});

const pick = output =>
  Object.fromEntries(
    output
      .trim()
      .split('\n')
      .filter(line => /^(CBT_|E2E_PROJECT=)/.test(line))
      .map(line => line.split('=')),
  );

/** Variables exported by `. slots.sh && <fn> [dir]`, run from `cwd`. */
function ports(fn, { cwd, dir, env } = {}) {
  const script = `. "$0" && ${fn} ${dir == null ? '' : '"$1"'} && env`;
  return pick(
    execFileSync('sh', ['-c', script, SLOTS, ...(dir == null ? [] : [dir])], {
      cwd,
      env: cleanEnv(env),
      encoding: 'utf8',
    }),
  );
}

const cbtDev = worktree('cbt-dev');

test('exports the dev stack ports', () => {
  assert.deepEqual(ports('cbt_dev_ports', { cwd: cbtDev }), {
    CBT_DEV_SLOT: '45',
    CBT_API_PORT: '30145',
    CBT_APP_PORT: '30245',
    CBT_OPAMP_PORT: '30345',
    CBT_DEV_CH_HTTP_PORT: '30545',
    CBT_DEV_CH_NATIVE_PORT: '30645',
    CBT_DEV_OTEL_HEALTH_PORT: '30745',
    CBT_DEV_OTEL_GRPC_PORT: '30845',
    CBT_DEV_OTEL_HTTP_PORT: '30945',
    CBT_DEV_OTEL_METRICS_PORT: '31045',
    CBT_DEV_OTEL_JSON_HTTP_PORT: '31145',
    CBT_DEV_INGEST_PORT: '31245',
    CBT_DEV_CB_MGMT_PORT: '18136',
    CBT_DEV_CB_PORT_8092: '18137',
    CBT_DEV_CB_PORT_8093: '18138',
    CBT_DEV_CB_PORT_8094: '18139',
    CBT_DEV_CB_PORT_8095: '18140',
    CBT_DEV_CB_PORT_8096: '18141',
    CBT_DEV_CB_PORT_8097: '18142',
    CBT_DEV_CB_KV_PORT: '19055',
    CBT_DEV_PROJECT: 'cbt-dev-45',
  });
});

test('exports the integration test ports', () => {
  assert.deepEqual(ports('cbt_ci_ports', { cwd: cbtDev }), {
    CBT_CI_SLOT: '45',
    CBT_CI_CH_PORT: '18168',
    CBT_CI_API_PORT: '19045',
    CBT_CI_OPAMP_PORT: '14365',
    CBT_CI_PROJECT: 'int-45',
  });
});

test('exports the E2E test ports', () => {
  assert.deepEqual(ports('cbt_e2e_ports', { cwd: cbtDev }), {
    CBT_E2E_SLOT: '45',
    CBT_E2E_OPAMP_PORT: '20365',
    CBT_E2E_CH_PORT: '20545',
    CBT_E2E_CH_NATIVE_PORT: '20645',
    CBT_E2E_API_PORT: '21045',
    CBT_E2E_APP_LOCAL_PORT: '21245',
    CBT_E2E_APP_PORT: '21345',
    CBT_E2E_REPORT_PORT: '9368',
    CBT_E2E_CB_MGMT_PORT: '28136',
    CBT_E2E_CB_VIEW_PORT: '28236',
    CBT_E2E_CB_QUERY_PORT: '28336',
    CBT_E2E_CB_FTS_PORT: '28436',
    CBT_E2E_CB_ANALYTICS_PORT: '28536',
    CBT_E2E_CB_EVENTING_PORT: '28636',
    CBT_E2E_CB_BACKUP_PORT: '28736',
    CBT_E2E_CB_KV_PORT: '28836',
    E2E_PROJECT: 'e2e-45',
  });
});

test('derives the slot from the worktree folder name', () => {
  const plain = worktree('cbt');
  assert.equal(ports('cbt_dev_ports', { cwd: plain }).CBT_DEV_SLOT, '86');
});

test('gives the same slot from a subdirectory or a directory argument', () => {
  const subdir = path.join(cbtDev, 'packages', 'api');
  assert.equal(ports('cbt_dev_ports', { cwd: subdir }).CBT_DEV_SLOT, '45');
  assert.equal(
    ports('cbt_dev_ports', { cwd: tmp, dir: subdir }).CBT_DEV_SLOT,
    '45',
  );
});

test('CBT_SLOT_FROM=path gives same-named worktrees their own slots', () => {
  const slotOf = s =>
    Number(
      execFileSync('cksum', { input: s, encoding: 'utf8' }).split(' ')[0],
    ) % 100;
  for (const name of ['a/cbt', 'b/cbt']) {
    const dir = worktree(name);
    const subdir = path.join(dir, 'packages', 'api');
    const env = { CBT_SLOT_FROM: 'path' };
    assert.equal(ports('cbt_dev_ports', { cwd: dir }).CBT_DEV_SLOT, '86');
    assert.equal(
      ports('cbt_dev_ports', { cwd: subdir, env }).CBT_DEV_SLOT,
      String(slotOf(fs.realpathSync(dir))),
    );
  }
});

test('warns about an unknown CBT_SLOT_FROM and uses the folder name', () => {
  const result = spawnSync(
    'sh',
    ['-c', '. "$0" && cbt_dev_ports && printf %s "$CBT_DEV_SLOT"', SLOTS],
    {
      cwd: cbtDev,
      env: cleanEnv({ CBT_SLOT_FROM: 'paths' }),
      encoding: 'utf8',
    },
  );
  assert.equal(result.stdout, '45');
  assert.match(result.stderr, /CBT_SLOT_FROM must be 'name' or 'path'/);
});

test('overrides each slot independently', () => {
  const env = { CBT_DEV_SLOT: '5', CBT_E2E_SLOT: '7' };
  const dev = ports('cbt_dev_ports', { cwd: cbtDev, env });
  assert.equal(dev.CBT_API_PORT, '30105');
  assert.equal(dev.CBT_DEV_PROJECT, 'cbt-dev-5');
  assert.equal(
    ports('cbt_e2e_ports', { cwd: cbtDev, env }).E2E_PROJECT,
    'e2e-7',
  );
  assert.equal(
    ports('cbt_ci_ports', { cwd: cbtDev, env }).CBT_CI_SLOT,
    '45',
  );
});

test('keeps E2E ports that are already set, as CI pins them', () => {
  const e2e = ports('cbt_e2e_ports', {
    cwd: cbtDev,
    env: { CBT_E2E_API_PORT: '21000' },
  });
  assert.equal(e2e.CBT_E2E_API_PORT, '21000');
  assert.equal(e2e.CBT_E2E_APP_PORT, '21345');
});

test('writes, deletes, and prints nothing', () => {
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const snapshot = () =>
    [home, cbtDev].map(dir => fs.readdirSync(dir, { recursive: true }));
  const before = snapshot();
  const output = execFileSync(
    'sh',
    ['-c', '. "$0" && cbt_dev_ports && cbt_ci_ports && cbt_e2e_ports', SLOTS],
    { cwd: cbtDev, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' },
  );
  assert.equal(output, '');
  assert.deepEqual(snapshot(), before);
});

test('with-slots.sh runs a command with the dev ports of its own worktree', () => {
  const expected = ports('cbt_dev_ports', { cwd: REPO });
  // Run from outside the repo: the slot must come from the script's location.
  const output = execFileSync(WITH_SLOTS, ['env'], {
    cwd: tmp,
    env: cleanEnv(),
    encoding: 'utf8',
  });
  const actual = pick(output);
  assert.equal(actual.CBT_DEV_CH_HTTP_PORT, expected.CBT_DEV_CH_HTTP_PORT);
  assert.equal(actual.CBT_DEV_SLOT, expected.CBT_DEV_SLOT);
});

test('no other code derives a slot', () => {
  // The slot formula is `cksum` of the folder name; slots.sh must be the only
  // copy so the dev stack, tests, and tools can never disagree. Any tracked use
  // of the word fails this; if a file needs `cksum` for something else,
  // exclude it below.
  const files = execFileSync(
    'git',
    [
      'grep',
      '-lw',
      'cksum',
      '--',
      '*.sh',
      '*.js',
      '*.mjs',
      '*.ts',
      'Makefile',
      '*.yml',
      ':!scripts/__tests__/slots.test.mjs',
    ],
    { cwd: REPO, encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  assert.deepEqual(files, ['scripts/slots.sh']);
});
