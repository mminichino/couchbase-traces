import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const DOCKER_INIT = path.join(REPO, 'docker/couchbase/init.sh');
const HARNESS_INIT = path.join(REPO, 'test/harness/couchbase/init.sh');

function runBash(script, env) {
  return new Promise(resolve => {
    const child = spawn('bash', [script], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.on('close', code => {
      resolve({ status: code, stdout, stderr });
    });
  });
}

describe('docker/couchbase/init.sh rebalance gate (P9)', () => {
  let tmp;
  let server;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-docker-init-'));
  });

  afterEach(async () => {
    if (server) {
      await new Promise(resolve => server.close(resolve));
      server = null;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function writeFakeSetupCli() {
    const setupDir = path.join(tmp, 'packages/ingest/dist/setup');
    const marker = path.join(tmp, 'setup-ran.json');
    fs.mkdirSync(setupDir, { recursive: true });
    fs.writeFileSync(
      path.join(setupDir, 'cli.js'),
      `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ args: process.argv.slice(2) }));
`,
    );
    return marker;
  }

  async function startMockCouchbase(rebalanceResponses) {
    let rebalanceCalls = 0;
    server = http.createServer((req, res) => {
      if (req.url === '/ui/index.html') {
        res.writeHead(200);
        res.end('ok');
        return;
      }
      if (req.url === '/pools/default') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ nodes: [{ status: 'healthy' }] }));
        return;
      }
      if (req.url === '/pools/default/rebalanceProgress') {
        const idx = Math.min(rebalanceCalls, rebalanceResponses.length - 1);
        rebalanceCalls += 1;
        const next = rebalanceResponses[idx];
        res.writeHead(next.status ?? 200, {
          'Content-Type': 'application/json',
        });
        res.end(next.body);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
      port,
      getRebalanceCalls: () => rebalanceCalls,
    };
  }

  it('polls rebalanceProgress past running and transient errors until status is none before setup', async () => {
    const marker = writeFakeSetupCli();
    const mock = await startMockCouchbase([
      { status: 200, body: JSON.stringify({ status: 'running' }) },
      { status: 503, body: '' },
      { status: 200, body: '{}' },
      { status: 200, body: JSON.stringify({ status: 'none' }) },
    ]);

    const res = await runBash(DOCKER_INIT, {
      ...process.env,
      CBT_COUCHBASE_HOST: '127.0.0.1',
      CBT_COUCHBASE_MGMT_PORT: String(mock.port),
      CBT_COUCHBASE_ADMIN_USER: 'Administrator',
      CBT_COUCHBASE_ADMIN_PASSWORD: 'password123',
      CBT_COUCHBASE_INIT_WAIT_SECONDS: '5',
      CBT_COUCHBASE_REBALANCE_WAIT_SECONDS: '5',
      CBT_COUCHBASE_REBALANCE_POLL_SECONDS: '0.05',
      CBT_INGEST_ROOT: tmp,
    });

    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(mock.getRebalanceCalls(), 4);
    assert.equal(fs.existsSync(marker), true);
  });

  it('exits non-zero with a clear timeout message and skips setup when rebalance stays running', async () => {
    const marker = writeFakeSetupCli();
    const mock = await startMockCouchbase([
      { status: 200, body: JSON.stringify({ status: 'running' }) },
    ]);

    const res = await runBash(DOCKER_INIT, {
      ...process.env,
      CBT_COUCHBASE_HOST: '127.0.0.1',
      CBT_COUCHBASE_MGMT_PORT: String(mock.port),
      CBT_COUCHBASE_ADMIN_USER: 'Administrator',
      CBT_COUCHBASE_ADMIN_PASSWORD: 'password123',
      CBT_COUCHBASE_INIT_WAIT_SECONDS: '5',
      CBT_COUCHBASE_REBALANCE_WAIT_SECONDS: '1',
      CBT_COUCHBASE_REBALANCE_POLL_SECONDS: '0.1',
      CBT_INGEST_ROOT: tmp,
    });

    assert.equal(res.status, 1);
    assert.match(
      res.stdout + res.stderr,
      /Couchbase rebalance did not finish within 1s \(last status: running\)/,
    );
    assert.equal(fs.existsSync(marker), false);
  });
});

describe('test/harness/couchbase/init.sh rebalance gate before metadata provisioning (P9)', () => {
  let tmp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-harness-init-'));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function setupHarnessFixture(rebalanceBodies) {
    const harnessDir = path.join(tmp, 'harness');
    const binDir = path.join(tmp, 'bin');
    const stateFile = path.join(tmp, 'rebalance-idx.txt');
    const eventsFile = path.join(tmp, 'events.log');
    const bodiesPath = path.join(tmp, 'bodies.json');
    fs.mkdirSync(harnessDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.copyFileSync(HARNESS_INIT, path.join(harnessDir, 'init.sh'));
    fs.writeFileSync(stateFile, '0');
    fs.writeFileSync(eventsFile, '');
    fs.writeFileSync(bodiesPath, JSON.stringify(rebalanceBodies));
    fs.writeFileSync(
      path.join(harnessDir, 'provision-metadata.js'),
      `require('node:fs').appendFileSync(${JSON.stringify(eventsFile)}, 'provision-metadata\\n');\n`,
    );
    fs.writeFileSync(
      path.join(binDir, 'curl'),
      '#!/usr/bin/env bash\nexit 0\n',
      {
        mode: 0o755,
      },
    );
    fs.writeFileSync(
      path.join(binDir, 'docker'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const cmd = process.argv.slice(2).join(' ');
const eventsFile = ${JSON.stringify(eventsFile)};
const stateFile = ${JSON.stringify(stateFile)};
const bodies = JSON.parse(fs.readFileSync(${JSON.stringify(bodiesPath)}, 'utf8'));
if (cmd.includes('rebalanceProgress')) {
  const idx = Number(fs.readFileSync(stateFile, 'utf8'));
  const entry = bodies[Math.min(idx, bodies.length - 1)];
  fs.writeFileSync(stateFile, String(idx + 1));
  fs.appendFileSync(eventsFile, 'rebalance:' + (entry.body || '<empty>') + '\\n');
  if (entry.exitCode) process.exit(entry.exitCode);
  process.stdout.write(entry.body);
  process.exit(0);
}
if (cmd.includes('server-list')) process.stdout.write('ns_1@127.0.0.1 127.0.0.1:8091 healthy active\\n');
else if (cmd.includes('bucket-list')) process.stdout.write('test\\nrestricted\\n');
else if (cmd.includes('query/service')) {
  if (cmd.includes('CREATE INDEX')) fs.appendFileSync(eventsFile, 'create-index\\n');
  process.stdout.write('{"status": "success", "results": [1000], "metrics": {"resultCount": 3}}');
}
`,
      { mode: 0o755 },
    );
    return { script: path.join(harnessDir, 'init.sh'), binDir, eventsFile };
  }

  it('does not treat empty rebalanceProgress output as none and waits until status is none before provision-metadata.js', async () => {
    const fixture = setupHarnessFixture([
      // create_index rebalance check
      { body: JSON.stringify({ status: 'none' }) },
      // provision_metadata rebalance check: empty output, then running, then none
      { body: '' },
      { body: JSON.stringify({ status: 'running' }) },
      { body: JSON.stringify({ status: 'none' }) },
    ]);

    const res = await runBash(fixture.script, {
      ...process.env,
      PATH: `${fixture.binDir}:${process.env.PATH}`,
      CBT_TEST_COUCHBASE_WAIT_SECONDS: '5',
      CBT_TEST_COUCHBASE_REBALANCE_WAIT_SECONDS: '5',
      CBT_TEST_COUCHBASE_REBALANCE_POLL_SECONDS: '0.05',
    });

    assert.equal(res.status, 0, res.stderr || res.stdout);
    const events = fs
      .readFileSync(fixture.eventsFile, 'utf8')
      .trim()
      .split('\n');
    const provisionIdx = events.indexOf('provision-metadata');
    assert.notEqual(provisionIdx, -1);
    assert.deepEqual(events.slice(0, provisionIdx), [
      'rebalance:{"status":"none"}',
      'create-index',
      'create-index',
      'create-index',
      'rebalance:<empty>',
      'rebalance:{"status":"running"}',
      'rebalance:{"status":"none"}',
    ]);
  });

  it('fails with a clear message before provision-metadata.js if rebalance does not finish in time', async () => {
    const fixture = setupHarnessFixture([
      { body: JSON.stringify({ status: 'none' }) },
      { body: JSON.stringify({ status: 'running' }) },
    ]);

    const res = await runBash(fixture.script, {
      ...process.env,
      PATH: `${fixture.binDir}:${process.env.PATH}`,
      CBT_TEST_COUCHBASE_WAIT_SECONDS: '5',
      CBT_TEST_COUCHBASE_REBALANCE_WAIT_SECONDS: '1',
      CBT_TEST_COUCHBASE_REBALANCE_POLL_SECONDS: '0.1',
    });

    assert.equal(res.status, 1);
    assert.match(
      res.stderr,
      /Couchbase rebalance did not finish within 1s \(last status: running\)/,
    );
    const events = fs
      .readFileSync(fixture.eventsFile, 'utf8')
      .trim()
      .split('\n');
    assert.equal(events.includes('provision-metadata'), false);
  });
});
