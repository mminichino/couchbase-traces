import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { buildRedirects, writeRedirects } from '../versions-redirects.mjs';

test('no versions, no redirects', () => {
  assert.deepEqual(buildRedirects([]), []);
});

test('redirects only the latest minor to the unversioned path', () => {
  assert.deepEqual(buildRedirects(['1.3']), [
    { source: '/docs/1.3', destination: '/docs', permanent: false },
    {
      source: '/docs/1.3/:path*',
      destination: '/docs/:path*',
      permanent: false,
    },
  ]);
});

test('an older minor is served directly once a newer one is cut', () => {
  const sources = buildRedirects(['1.4', '1.3']).map(r => r.source);
  assert.deepEqual(sources, ['/docs/1.4', '/docs/1.4/:path*']);
});

test('rejects entries that are not X.Y', () => {
  assert.throws(() => buildRedirects(['1.3.0']), /expected X\.Y/);
});

test('writeRedirects keeps other keys and drops stale redirects', () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-redirects-'));
  writeFileSync(join(root, 'vercel.json'), JSON.stringify({ framework: 'x' }));
  writeFileSync(join(root, 'versions.json'), '["1.3"]');
  writeRedirects(root);
  let out = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  assert.equal(out.framework, 'x');
  assert.equal(out.redirects.length, 2);

  writeFileSync(join(root, 'versions.json'), '[]');
  writeRedirects(root);
  out = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  assert.equal(out.redirects, undefined);
});
