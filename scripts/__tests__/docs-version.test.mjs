import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { VersionInputError } from '../release/semver.mjs';
import {
  checkDocsVersion,
  freezeSpec,
  planDocsVersion,
  repointApiPages,
  runDocsVersion,
} from '../release/docs-version.mjs';

describe('planDocsVersion', () => {
  it('cuts the first version', () => {
    const plan = planDocsVersion('1.3.0', []);
    assert.equal(plan.mode, 'cut');
    assert.equal(plan.minor, '1.3');
    assert.equal(plan.isLatest, true);
    assert.deepEqual(plan.versionsAfter, ['1.3']);
  });

  it('cuts a newer minor on top, newest first', () => {
    const plan = planDocsVersion('1.4.0', ['1.3']);
    assert.equal(plan.mode, 'cut');
    assert.deepEqual(plan.versionsAfter, ['1.4', '1.3']);
  });

  it('orders minors numerically, not lexically', () => {
    const plan = planDocsVersion('1.10.0', ['1.9']);
    assert.deepEqual(plan.versionsAfter, ['1.10', '1.9']);
  });

  it('re-syncs the latest minor on a patch release', () => {
    const plan = planDocsVersion('1.3.1', ['1.3']);
    assert.equal(plan.mode, 'resync');
    assert.equal(plan.isLatest, true);
    assert.deepEqual(plan.versionsAfter, ['1.3']);
  });

  it('refuses a prerelease', () => {
    assert.throws(() => planDocsVersion('1.4.0-rc.1', ['1.3']), /prerelease/);
  });

  it('refuses an invalid version', () => {
    assert.throws(() => planDocsVersion('v1.4', []), VersionInputError);
  });

  it('refuses to cut a minor older than the latest unless forced', () => {
    assert.throws(() => planDocsVersion('1.2.0', ['1.3']), /older than/);
    const plan = planDocsVersion('1.2.0', ['1.3'], { force: true });
    assert.deepEqual(plan.versionsAfter, ['1.3', '1.2']);
    assert.equal(plan.isLatest, false);
  });

  it('refuses to re-sync a minor that is not the latest unless forced', () => {
    assert.throws(
      () => planDocsVersion('1.3.1', ['1.4', '1.3']),
      /not the latest/,
    );
    assert.equal(
      planDocsVersion('1.3.1', ['1.4', '1.3'], { force: true }).mode,
      'resync',
    );
  });
});

describe('freezeSpec', () => {
  it('records the release and keeps the API contract version', () => {
    const out = freezeSpec(
      'openapi: 3.0.0\ninfo:\n  title: T\n  version: 2.0.0\n',
      '1.3.0',
    );
    assert.match(out, /x-cbt-release: 1\.3\.0/);
    assert.match(out, /version: 2\.0\.0/);
  });

  it('rejects a spec without info', () => {
    assert.throws(() => freezeSpec('openapi: 3.0.0\n', '1.3.0'), /no info/);
  });
});

describe('repointApiPages', () => {
  it('rewrites the spec path in mdx files only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-version-'));
    fs.writeFileSync(
      path.join(dir, 'a.info.mdx'),
      'url={"/openapi/next/openapi.yaml"}',
    );
    fs.writeFileSync(path.join(dir, 'b.json'), '"/openapi/next/openapi.yaml"');
    assert.equal(repointApiPages(dir, '1.3'), 1);
    assert.equal(
      fs.readFileSync(path.join(dir, 'a.info.mdx'), 'utf8'),
      'url={"/openapi/1.3/openapi.yaml"}',
    );
    assert.match(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'), /next/);
  });

  it('tolerates a missing directory', () => {
    assert.equal(repointApiPages('/nonexistent-dir-xyz', '1.3'), 0);
  });
});

describe('runDocsVersion', () => {
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-version-run-'));
    const docs = path.join(root, 'docs');
    fs.mkdirSync(path.join(docs, 'openapi/next'), { recursive: true });
    fs.writeFileSync(
      path.join(docs, 'openapi/next/openapi.yaml'),
      'openapi: 3.0.0\ninfo:\n  title: T\n  version: 2.0.0\n',
    );
    return { root, docs };
  };

  it('dry run writes nothing and runs nothing', async () => {
    const { root, docs } = setup();
    const calls = [];
    await runDocsVersion(planDocsVersion('1.3.0', []), {
      dryRun: true,
      root,
      exec: cmd => calls.push(cmd),
    });
    assert.deepEqual(calls, []);
    assert.equal(fs.existsSync(path.join(docs, 'openapi/1.3')), false);
  });

  it('cut: freezes the spec, snapshots, and fixes the version order', async () => {
    const { root, docs } = setup();
    fs.writeFileSync(path.join(docs, 'versions.json'), '["1.3"]');
    const calls = [];
    await runDocsVersion(planDocsVersion('1.4.0', ['1.3']), {
      dryRun: false,
      root,
      exec: cmd => {
        calls.push(cmd.join(' '));
        // Docusaurus prepends the new version; emulate it.
        if (cmd.includes('docs:version')) {
          fs.writeFileSync(path.join(docs, 'versions.json'), '["1.4","1.3"]');
        }
      },
    });
    assert.match(
      fs.readFileSync(path.join(docs, 'openapi/1.4/openapi.yaml'), 'utf8'),
      /x-cbt-release: 1\.4\.0/,
    );
    assert.ok(calls.some(c => c.endsWith('docs:version 1.4')));
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(docs, 'versions.json'), 'utf8')),
      ['1.4', '1.3'],
    );
    assert.equal(calls.at(-1), 'node docs/scripts/versions-redirects.mjs');
  });

  it('resync: removes the old snapshot before re-cutting', async () => {
    const { root, docs } = setup();
    fs.writeFileSync(path.join(docs, 'versions.json'), '["1.3"]');
    const old = path.join(docs, 'versioned_docs/version-1.3');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'stale.md'), 'stale');
    fs.mkdirSync(path.join(docs, 'versioned_sidebars'), { recursive: true });
    fs.writeFileSync(
      path.join(docs, 'versioned_sidebars/version-1.3-sidebars.json'),
      '{}',
    );

    let seenAtSnapshot;
    await runDocsVersion(planDocsVersion('1.3.1', ['1.3']), {
      dryRun: false,
      root,
      exec: cmd => {
        if (cmd.includes('docs:version')) {
          seenAtSnapshot = {
            stale: fs.existsSync(path.join(old, 'stale.md')),
            versions: JSON.parse(
              fs.readFileSync(path.join(docs, 'versions.json'), 'utf8'),
            ),
          };
          fs.writeFileSync(path.join(docs, 'versions.json'), '["1.3"]');
        }
      },
    });
    assert.deepEqual(seenAtSnapshot, { stale: false, versions: [] });
    assert.match(
      fs.readFileSync(path.join(docs, 'openapi/1.3/openapi.yaml'), 'utf8'),
      /x-cbt-release: 1\.3\.1/,
    );
  });
});

describe('checkDocsVersion', () => {
  it('passes when the latest docs version is the product minor', () => {
    assert.equal(checkDocsVersion('1.3.2', ['1.3']), null);
  });

  it('fails when the docs version is missing or behind', () => {
    assert.match(
      checkDocsVersion('1.4.0', ['1.3']),
      /make docs-version VERSION=1\.4\.0/,
    );
    assert.match(checkDocsVersion('1.3.0', []), /null/);
  });

  it('skips prereleases', () => {
    assert.equal(checkDocsVersion('1.4.0-rc.1', ['1.3']), null);
  });
});
