import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderReleaseNotes, rewriteLink } from '../release-notes.mjs';

const CHANGELOG = `# Couchbase Traces Changelog

Release-level highlights.

## v1.3.0 — 2026-12-08

<!-- cbt-release-notes version=1.3.0 -->

See [upgrading](DEPLOY.md#upgrading-from-v11x) and [the guide](docs/rbac.md).
External [link](https://example.com/x).

## v1.2.2 — 2026-12-07

Fixes.
`;

test('drops the preamble and HTML comments, keeps every release', () => {
  const page = renderReleaseNotes(CHANGELOG);
  assert.match(page, /^---\ntitle: Release notes/);
  assert.doesNotMatch(page, /Release-level highlights/);
  assert.doesNotMatch(page, /cbt-release-notes/);
  assert.match(page, /## v1\.3\.0 — 2026-12-08/);
  assert.match(page, /## v1\.2\.2 — 2026-12-07/);
});

test('rewrites repository-relative links', () => {
  const page = renderReleaseNotes(CHANGELOG);
  assert.match(page, /\]\(\.\.\/deploy\/upgrading\.md#upgrading-from-v11x\)/);
  assert.match(
    page,
    /\]\(https:\/\/github\.com\/mminichino\/couchbase-traces\/blob\/main\/docs\/rbac\.md\)/,
  );
  assert.match(page, /\]\(https:\/\/example\.com\/x\)/);
});

test('leaves anchors and absolute URLs alone', () => {
  assert.equal(rewriteLink('#section'), '#section');
  assert.equal(rewriteLink('mailto:a@b.c'), 'mailto:a@b.c');
});

test('fails when the changelog has no release section', () => {
  assert.throws(() => renderReleaseNotes('# Title\n'), /no "## " release/);
});
