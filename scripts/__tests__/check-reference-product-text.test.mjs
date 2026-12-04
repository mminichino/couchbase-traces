import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  check,
  ENCODED_TERMS,
  loadAllowlist,
  scanFile,
  targets,
} from '../ci/check-reference-product-text.mjs';

const decode = b64 => Buffer.from(b64, 'base64').toString('utf8');

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-product-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

test('detects encoded terms in code, docs, and JSON case-insensitively', () => {
  const [termA, termB, termC] = ENCODED_TERMS.map(decode);
  const codeHits = scanFile(
    'packages/api/src/x.ts',
    `// adapter for ${termA.toUpperCase()}\nconst ok = true;\n`,
  );
  assert.equal(codeHits.length, 1);
  assert.equal(codeHits[0].line, 1);

  const docHits = scanFile(
    'docs/guide.md',
    `# Title\nMigrating from ${termB} dashboards\n`,
  );
  assert.equal(docHits.length, 1);
  assert.equal(docHits[0].line, 2);

  const jsonHits = scanFile(
    'packages/cbt-eval/fixture.json',
    JSON.stringify({ service: `${termC}-node` }, null, 2),
  );
  assert.equal(jsonHits.length, 1);
  assert.equal(jsonHits[0].line, 2);
});

test('does not false-positive on substring inside unrelated identifier', () => {
  const hits = scanFile(
    'port/rebrand/token-map.json',
    '{"token": "hyperdx-package-list"}\n',
  );
  assert.deepEqual(hits, []);
});

test('excludes node_modules, licenses, and docs/upstream and respects allowlist', () => {
  const [termA, termB] = ENCODED_TERMS.map(decode);
  const root = fixture({
    'packages/app/src/a.ts': `export const kind = '${termA}';\n`,
    'docs/design.md': `Compatible with ${termB} clients.\n`,
    'packages/cbt-eval/data.json': `{"engine":"${termA}"}\n`,
    'licenses/third-party.txt': `Includes ${termA} notice\n`,
    'docs/upstream/CHANGELOG.md': `Added ${termB} support\n`,
    'node_modules/pkg/index.js': `module.exports = '${termA}';\n`,
  });

  const files = targets(root);
  assert.deepEqual(files, [
    'docs/design.md',
    'packages/app/src/a.ts',
    'packages/cbt-eval/data.json',
  ]);

  const failing = check({ root, files });
  assert.equal(failing.failures.length, 3);

  const allowed = check({
    root,
    files,
    allowlist: [
      { file: 'packages/app/src/a.ts', match: termA, reason: 'fixture test' },
      { file: 'docs/design.md', match: termB, reason: 'doc test' },
      {
        file: 'packages/cbt-eval/data.json',
        match: termA,
        reason: 'json test',
      },
    ],
  });
  assert.deepEqual(allowed, { failures: [], stale: [] });
});

test('reports stale allowlist entries and validates allowlist schema', () => {
  const root = fixture({
    'packages/app/src/clean.ts': "export const store = 'Couchbase';\n",
    'bad-allow.json': JSON.stringify([{ file: 'a.ts', match: 'x' }]),
  });

  assert.throws(
    () => loadAllowlist(path.join(root, 'bad-allow.json')),
    /reason/,
  );

  const { failures, stale } = check({
    root,
    allowlist: [
      {
        file: 'packages/app/src/clean.ts',
        match: decode(ENCODED_TERMS[0]),
        reason: 'obsolete',
      },
    ],
  });
  assert.equal(failures.length, 0);
  assert.equal(stale.length, 1);
});

test('the repository is clean', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const allowlist = loadAllowlist(
    path.join(root, 'scripts', 'ci', 'reference-product-allowlist.json'),
  );
  assert.deepEqual(check({ root, allowlist }), { failures: [], stale: [] });
});
