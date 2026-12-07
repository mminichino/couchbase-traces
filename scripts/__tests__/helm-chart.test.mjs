import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const CHART = path.join(REPO, 'charts/couchbase-traces');
const ROOT_VERSION = JSON.parse(
  fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'),
).version;

// The reporter is on by default and needs a shared token (M7), so renders
// that do not set auth.existingSecret pass one inline.
const REPORTER_TOKEN_ARGS = [
  '--set',
  'auth.reporterToken=0123456789abcdef0123456789abcdef0123456789abcdef',
];

function helmTemplate(extraArgs = [], { reporterToken = true } = {}) {
  const args = [...(reporterToken ? REPORTER_TOKEN_ARGS : []), ...extraArgs];
  return spawnSync('helm', ['template', 'cbt', CHART, ...args], {
    cwd: REPO,
    encoding: 'utf8',
  });
}

describe('charts/couchbase-traces', () => {
  it('defaults app, ingest, reporter, and otel-collector image tags to the project version', () => {
    const res = helmTemplate();
    assert.equal(res.status, 0, res.stderr);
    const ver = ROOT_VERSION.replace(/\./g, '\\.');
    assert.match(
      res.stdout,
      new RegExp(`image: "ghcr\\.io/mminichino/couchbase-traces:${ver}"`),
    );
    assert.match(
      res.stdout,
      new RegExp(
        `image: "ghcr\\.io/mminichino/couchbase-traces-ingest:${ver}"`,
      ),
    );
    assert.match(
      res.stdout,
      new RegExp(
        `image: "ghcr\\.io/mminichino/couchbase-traces-reporter:${ver}"`,
      ),
    );
    assert.match(
      res.stdout,
      new RegExp(
        `image: "ghcr\\.io/mminichino/couchbase-traces-otel-collector:${ver}"`,
      ),
    );
    assert.match(res.stdout, /path: \/health/);
    assert.match(res.stdout, /path: \/ready/);
    assert.match(
      res.stdout,
      /name: OPAMP_SERVER_URL\s+value: "http:\/\/cbt-couchbase-traces-app:4320"/,
    );
    assert.match(res.stdout, /\$\(CBT_COUCHBASE_QUERY_PASSWORD\)/);
  });

  it('renders pre-install hook Secret and Job for self-managed cluster setup', () => {
    const res = helmTemplate([
      '--set',
      'setup.enabled=true',
      '--set',
      'setup.createBucket=true',
      '--set',
      'setup.createUsers=true',
      '--set',
      'setup.bucketRamMb=4096',
    ]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /kind: Job/);
    assert.match(res.stdout, /name: cbt-couchbase-traces-setup/);
    assert.match(res.stdout, /"helm\.sh\/hook": "pre-install,pre-upgrade"/);
    assert.match(res.stdout, /"helm\.sh\/hook-weight": "-5"/);
    assert.match(res.stdout, /- --create-bucket/);
    assert.match(res.stdout, /- "4096"/);
    assert.match(res.stdout, /- --create-users/);
  });

  it('supports Capella with existingSecret, private CA bundle, and TLS Ingress', () => {
    const res = helmTemplate([
      '--set',
      'couchbase.connectionString=couchbases://cb.example.cloud.couchbase.com',
      '--set',
      'couchbase.tls.caSecretName=capella-ca',
      '--set',
      'auth.existingSecret=cbt-external-secret',
      '--set',
      'setup.enabled=true',
      '--set',
      'ingress.enabled=true',
      '--set',
      'ingress.hosts[0].host=traces.example.com',
      '--set',
      'ingress.hosts[0].paths[0].path=/',
      '--set',
      'ingress.hosts[0].paths[0].pathType=Prefix',
      '--set',
      'ingress.tls[0].secretName=traces-tls',
      '--set',
      'ingress.tls[0].hosts[0]=traces.example.com',
    ]);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /kind: Secret/);
    assert.match(res.stdout, /name: cbt-external-secret/);
    assert.match(res.stdout, /value: "\/etc\/cbt\/certs\/ca\.crt"/);
    assert.match(
      res.stdout,
      /name: FRONTEND_URL\s+value: "https:\/\/traces\.example\.com"/,
    );
    assert.doesNotMatch(res.stdout, /--create-bucket/);
    assert.doesNotMatch(res.stdout, /--create-users/);
  });

  it('requires a reporter token or an existing Secret while the reporter is enabled', () => {
    const missing = helmTemplate([], { reporterToken: false });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /auth\.reporterToken/);

    for (const args of [
      ['--set', 'auth.existingSecret=cbt-external-secret'],
      ['--set', 'reporter.enabled=false'],
    ]) {
      const ok = helmTemplate(args, { reporterToken: false });
      assert.equal(ok.status, 0, ok.stderr);
    }
  });

  it('fails fast on invalid chart values', () => {
    for (const [args, pattern] of [
      [['--set', 'couchbase.connectionString='], /couchbase\.connectionString/],
      [['--set', 'auth.ingestToken=too-short'], /at least 32 characters/],
      [['--set', 'otelCollector.mode=invalid'], /otelCollector\.mode/],
      [
        [
          '--set',
          'otelCollector.mode=standalone',
          '--set',
          'otelCollector.standaloneAuth.oidcIssuerUrl=https://issuer.example.com',
        ],
        /oidcAudience is required/,
      ],
    ]) {
      const res = helmTemplate(args);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, pattern);
    }
  });
});
