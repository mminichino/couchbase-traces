import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { VERSION_LOCATIONS } from '../release/version-locations.mjs';

const execFileAsync = promisify(execFile);

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const CHART = path.join(REPO, 'charts/couchbase-traces');
const ROOT_VERSION = JSON.parse(
  fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'),
).version;

function exec(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', ...opts });
}

function mustExec(cmd, args, opts = {}) {
  const res = exec(cmd, args, opts);
  assert.equal(
    res.status,
    0,
    `${cmd} ${args.join(' ')} failed:\n${res.stderr}\n${res.stdout}`,
  );
  return res;
}

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}

describe('release-helm.sh', () => {
  it('seeds gh-pages, preserves prior versions across releases, and serves helm pull', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-helm-'));
    const remoteDir = path.join(tmp, 'remote.git');
    const workDir = path.join(tmp, 'work');
    const serveDir = path.join(tmp, 'served');
    const helmHome = path.join(tmp, 'helm-home');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(helmHome, { recursive: true });

    try {
      mustExec('git', ['init', '--bare', '--template=', remoteDir], {
        cwd: tmp,
      });
      mustExec('git', ['init', '-b', 'main', '--template=', workDir], {
        cwd: tmp,
      });
      mustExec('git', ['-C', workDir, 'config', 'user.name', 'Test'], {
        cwd: tmp,
      });
      mustExec(
        'git',
        ['-C', workDir, 'config', 'user.email', 'test@example.com'],
        { cwd: tmp },
      );
      mustExec('git', ['-C', workDir, 'remote', 'add', 'origin', remoteDir], {
        cwd: tmp,
      });

      const files = new Set([
        ...VERSION_LOCATIONS.map(l => l.file),
        'scripts/release/semver.mjs',
        'scripts/release/version-locations.mjs',
        'scripts/release/set-version.mjs',
        'scripts/release/release-helm.sh',
      ]);
      for (const rel of files) {
        const dst = path.join(workDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(path.join(REPO, rel), dst);
      }
      fs.chmodSync(
        path.join(workDir, 'scripts/release/release-helm.sh'),
        0o755,
      );
      copyTree(CHART, path.join(workDir, 'charts/couchbase-traces'));

      mustExec('git', ['-C', workDir, 'add', '.'], { cwd: workDir });
      mustExec('git', ['-C', workDir, 'commit', '-m', 'Initial'], {
        cwd: workDir,
      });
      mustExec('git', ['-C', workDir, 'push', '-u', 'origin', 'main'], {
        cwd: workDir,
      });

      fs.mkdirSync(serveDir, { recursive: true });
      const server = http.createServer((req, res) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(
          /^\/+/,
          '',
        );
        const target = path.join(serveDir, rel);
        if (
          !target.startsWith(serveDir) ||
          !fs.existsSync(target) ||
          fs.statSync(target).isDirectory()
        ) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200);
        fs.createReadStream(target).pipe(res);
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      const repoUrl = `http://127.0.0.1:${port}`;

      try {
        mustExec(
          './scripts/release/release-helm.sh',
          [ROOT_VERSION, '--seed', '--repo-url', repoUrl],
          { cwd: workDir },
        );

        mustExec(
          'git',
          [
            'clone',
            '--template=',
            '-b',
            'gh-pages',
            remoteDir,
            path.join(tmp, 'check1'),
          ],
          { cwd: tmp },
        );
        const v1Archive = `couchbase-traces-${ROOT_VERSION}.tgz`;
        const v1ShaBefore = crypto
          .createHash('sha256')
          .update(fs.readFileSync(path.join(tmp, 'check1', v1Archive)))
          .digest('hex');

        mustExec(
          process.execPath,
          ['scripts/release/set-version.mjs', '2.0.0'],
          { cwd: workDir },
        );
        mustExec('git', ['-C', workDir, 'add', '.'], { cwd: workDir });
        mustExec('git', ['-C', workDir, 'commit', '-m', 'Release v2.0.0'], {
          cwd: workDir,
        });
        mustExec(
          'git',
          ['-C', workDir, 'tag', '-a', 'v2.0.0', '-m', 'v2.0.0'],
          { cwd: workDir },
        );
        mustExec('git', ['-C', workDir, 'push', 'origin', 'main', 'v2.0.0'], {
          cwd: workDir,
        });

        mustExec(
          './scripts/release/release-helm.sh',
          ['2.0.0', '--repo-url', repoUrl],
          { cwd: workDir },
        );

        const dup = exec(
          './scripts/release/release-helm.sh',
          ['2.0.0', '--repo-url', repoUrl],
          { cwd: workDir },
        );
        assert.notEqual(dup.status, 0);
        assert.match(dup.stderr, /already exists/);

        fs.rmSync(serveDir, { recursive: true, force: true });
        mustExec(
          'git',
          ['clone', '--template=', '-b', 'gh-pages', remoteDir, serveDir],
          { cwd: tmp },
        );
        assert.ok(fs.existsSync(path.join(serveDir, '.nojekyll')));
        const v1ShaAfter = crypto
          .createHash('sha256')
          .update(fs.readFileSync(path.join(serveDir, v1Archive)))
          .digest('hex');
        assert.equal(v1ShaAfter, v1ShaBefore);

        const helmEnv = {
          ...process.env,
          HELM_REPOSITORY_CONFIG: path.join(helmHome, 'repositories.yaml'),
          HELM_REPOSITORY_CACHE: path.join(helmHome, 'cache'),
          HELM_CONTENT_CACHE: path.join(helmHome, 'content'),
        };
        await execFileAsync('helm', ['repo', 'add', 'cbt-test', repoUrl], {
          cwd: tmp,
          env: helmEnv,
        });
        const pullDir = path.join(tmp, 'pulled');
        fs.mkdirSync(pullDir);
        for (const ver of [ROOT_VERSION, '2.0.0']) {
          await execFileAsync(
            'helm',
            [
              'pull',
              'cbt-test/couchbase-traces',
              '--version',
              ver,
              '--destination',
              pullDir,
            ],
            { cwd: tmp, env: helmEnv },
          );
          assert.ok(
            fs.existsSync(path.join(pullDir, `couchbase-traces-${ver}.tgz`)),
          );
        }
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
