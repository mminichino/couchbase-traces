// Writes the `/docs/<latest>/...` -> `/docs/...` redirects into docs/vercel.json.
//
// Docusaurus serves the latest version at `/docs/` and older minors at
// `/docs/X.Y/`. A caller that only knows its own minor (the in-app help link)
// can always link to `/docs/X.Y/...`: for the latest minor this redirect sends it
// to the unversioned path, and once a newer minor is cut the older one is served
// at that path directly.
//
//   node docs/scripts/versions-redirects.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const docsRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const MINOR_RE = /^\d+\.\d+$/;

/**
 * Temporary (307) so the redirect can be dropped when a newer minor becomes the
 * latest without browsers caching it.
 *
 * @param {string[]} versions `versions.json` content, newest first
 * @returns {Array<{ source: string, destination: string, permanent: false }>}
 */
export function buildRedirects(versions) {
  for (const v of versions) {
    if (!MINOR_RE.test(v)) {
      throw new Error(
        `Invalid docs version ${JSON.stringify(v)}: expected X.Y`,
      );
    }
  }
  const latest = versions[0];
  if (!latest) return [];
  return [
    { source: `/docs/${latest}`, destination: '/docs', permanent: false },
    {
      source: `/docs/${latest}/:path*`,
      destination: '/docs/:path*',
      permanent: false,
    },
  ];
}

/**
 * Replaces `redirects` in vercel.json and keeps every other key.
 *
 * @param {string} [root]
 * @returns {Array<{ source: string, destination: string, permanent: false }>}
 */
export function writeRedirects(root = docsRoot) {
  const versionsFile = join(root, 'versions.json');
  const versions = existsSync(versionsFile)
    ? JSON.parse(readFileSync(versionsFile, 'utf8'))
    : [];
  const redirects = buildRedirects(versions);

  const vercelFile = join(root, 'vercel.json');
  const config = JSON.parse(readFileSync(vercelFile, 'utf8'));
  delete config.redirects;
  if (redirects.length > 0) config.redirects = redirects;
  writeFileSync(vercelFile, `${JSON.stringify(config, null, 2)}\n`);
  return redirects;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const written = writeRedirects();
  console.log(`vercel.json: ${written.length} redirect(s)`);
}
