import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

describe('scripts/dev-env-init.sh', () => {
  let dir;
  const run = () =>
    spawnSync('bash', [path.join(dir, 'scripts/dev-env-init.sh')], {
      encoding: 'utf8',
    });
  const read = () => fs.readFileSync(path.join(dir, '.env'), 'utf8');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-env-init-'));
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.copyFileSync(
      path.join(REPO, 'scripts/dev-env-init.sh'),
      path.join(dir, 'scripts/dev-env-init.sh'),
    );
    fs.copyFileSync(
      path.join(REPO, '.env.example'),
      path.join(dir, '.env.example'),
    );
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes .env with every placeholder replaced by a random secret', () => {
    assert.equal(run().status, 0);
    const env = read();
    assert.doesNotMatch(env, /^[A-Z_]+=CHANGE_ME/m);
    assert.match(env, /^CBT_MASTER_KEY=[0-9a-f]{64}$/m);
    assert.match(env, /^CBT_INGEST_TOKEN=[0-9a-f]{48}$/m);
    assert.match(env, /^CBT_API_KEY=[0-9a-f]{48}$/m);
    assert.match(env, /^CBT_COUCHBASE_ADMIN_PASSWORD=[0-9a-f]{48}$/m);
    // Non-secret defaults carry over.
    assert.match(env, /^CBT_API_PORT=8000$/m);
  });

  it('gives each run its own secrets and every key its own value', () => {
    run();
    const first = read();
    fs.rmSync(path.join(dir, '.env'));
    run();
    assert.notEqual(read(), first);
    const values = [...first.matchAll(/^CBT_[A-Z_]+=([0-9a-f]{48,64})$/gm)].map(
      m => m[1],
    );
    assert.equal(new Set(values).size, values.length);
  });

  it('never overwrites an existing .env', () => {
    fs.writeFileSync(path.join(dir, '.env'), 'MINE=1\n');
    assert.equal(run().status, 0);
    assert.equal(read(), 'MINE=1\n');
  });

  it('keeps the file private', () => {
    run();
    assert.equal(fs.statSync(path.join(dir, '.env')).mode & 0o077, 0);
  });
});

describe('tracked env files', () => {
  it('passes the guard', () => {
    const r = spawnSync('bash', ['scripts/ci/check-no-tracked-env.sh'], {
      cwd: REPO,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });
});
