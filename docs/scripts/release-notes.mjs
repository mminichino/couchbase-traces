// Renders CHANGELOG.md into docs/content/reference/release-notes.md.
//
//   node docs/scripts/release-notes.mjs
//
// The page is generated at build time and gitignored in `content/`. A version
// snapshot (`docusaurus docs:version`) copies it, so each snapshot lists the
// releases up to the one it was cut for.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const docsRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/mminichino/couchbase-traces';

// Root-level links in old release notes whose target moved onto the site.
const SITE_LINKS = {
  'DEPLOY.md#upgrading-from-v11x': '../deploy/upgrading.md#upgrading-from-v11x',
};

/**
 * Relative links in CHANGELOG.md point at repository files, which the site does
 * not serve. Known pages map to site pages; everything else becomes a GitHub
 * link so the docs build never has a broken relative link.
 *
 * @param {string} target
 */
export function rewriteLink(target) {
  if (/^([a-z][a-z0-9+.-]*:|#)/i.test(target)) return target;
  if (SITE_LINKS[target]) return SITE_LINKS[target];
  return `${REPO}/blob/main/${target.replace(/^\.\//, '')}`;
}

/**
 * @param {string} changelog CHANGELOG.md content
 * @returns {string} Markdown page with front matter
 */
export function renderReleaseNotes(changelog) {
  const start = changelog.search(/^## /m);
  if (start === -1)
    throw new Error('CHANGELOG.md has no "## " release section');

  const body = changelog
    .slice(start)
    .replace(/<!--[\s\S]*?-->\n?/g, '')
    .replace(
      /(\]\()([^)\s]+)(\))/g,
      (_m, open, target, close) => `${open}${rewriteLink(target)}${close}`,
    )
    .trimEnd();

  return `---
title: Release notes
description: What changed in each Couchbase Traces release.
sidebar_position: 10
---

<!-- Generated from CHANGELOG.md by docs/scripts/release-notes.mjs; do not edit. -->

# Release notes

${body}
`;
}

export function writeReleaseNotes(root = docsRoot) {
  const changelog = readFileSync(join(root, '..', 'CHANGELOG.md'), 'utf8');
  const out = join(root, 'content', 'reference', 'release-notes.md');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, renderReleaseNotes(changelog));
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`Wrote ${writeReleaseNotes()}`);
}
