import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { check, findReferences, MAX_BYTES } from '../check-screenshots.mjs';

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-shots-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

test('finds image references with line numbers', () => {
  const refs = findReferences(
    'text\n![Search results](/img/screenshots/search/results.png)\n![](/img/other.png)\n',
  );
  assert.deepEqual(refs, [
    { alt: 'Search results', src: '/img/screenshots/search/results.png', line: 2 },
  ]);
});

test('is clean when references resolve and images are small', () => {
  const root = fixture({
    'content/a.md': '![Results](/img/screenshots/search/results.png)\n',
    'static/img/screenshots/search/results.png': 'png',
  });
  assert.deepEqual(check({ root }), []);
});

test('reports a missing image, empty alt text, a bad name and an oversize file', () => {
  const root = fixture({
    'content/a.md': [
      '![](/img/screenshots/search/results.png)',
      '![Gone](/img/screenshots/search/gone.png)',
    ].join('\n'),
    'static/img/screenshots/search/results.png': 'png',
    'static/img/screenshots/search/Bad_Name.png': 'png',
    'static/img/screenshots/search/big.png': Buffer.alloc(MAX_BYTES + 1),
  });
  const problems = check({ root });
  assert.equal(problems.length, 4);
  assert.match(problems.join('\n'), /Bad_Name\.png: file name must be kebab-case/);
  assert.match(problems.join('\n'), /big\.png: \d+ KB is over/);
  assert.match(problems.join('\n'), /a\.md:1: .* has no alt text/);
  assert.match(problems.join('\n'), /a\.md:2: .*gone\.png does not exist/);
});

test('checks versioned docs as well as current docs', () => {
  const root = fixture({
    'versioned_docs/version-1.3/a.md': '![Gone](/img/screenshots/x/gone.png)\n',
  });
  assert.equal(check({ root }).length, 1);
});
