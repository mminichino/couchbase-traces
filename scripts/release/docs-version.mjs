#!/usr/bin/env node
// Cuts or re-syncs the documentation site version for a release
// (docs/plans/docs-site-plan.md section 3.1).
//
//   node scripts/release/docs-version.mjs <X.Y.Z> [--dry-run] [--force]
//   node scripts/release/docs-version.mjs --check [X.Y.Z]
//
// X.Y.0 (or any release whose minor is not in docs/versions.json) cuts a new
// Docusaurus version. A later patch of the same minor re-syncs that minor's
// snapshot from the current docs. Prereleases never get a snapshot.
//
// Exit 0 on success, 1 on a failure, 2 on invalid input.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse, stringify } from 'yaml';

import { parseSemver, VersionInputError } from './semver.mjs';

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
const SPEC_NEXT = '/openapi/next/openapi.yaml';

/**
 * @typedef {{
 *   version: string,
 *   minor: string,
 *   mode: 'cut' | 'resync',
 *   isLatest: boolean,
 *   versionsAfter: string[],
 *   writes: string[],
 * }} DocsVersionPlan
 */

const compareMinor = (a, b) => {
  const [am, an] = a.split('.').map(Number);
  const [bm, bn] = b.split('.').map(Number);
  return am - bm || an - bn;
};

/**
 * @param {string} version X.Y.Z
 * @param {string[]} versions docs/versions.json, newest first
 * @param {{ force?: boolean }} [opts]
 * @returns {DocsVersionPlan}
 */
export function planDocsVersion(version, versions, opts = {}) {
  const parsed = parseSemver(version);
  if (parsed.prerelease) {
    throw new VersionInputError(
      `${version} is a prerelease: documentation versions are cut only for final releases`,
    );
  }
  const minor = `${parsed.major}.${parsed.minor}`;
  const mode = versions.includes(minor) ? 'resync' : 'cut';

  if (
    mode === 'cut' &&
    versions.length > 0 &&
    compareMinor(minor, versions[0]) < 0
  ) {
    if (!opts.force) {
      throw new VersionInputError(
        `${minor} is older than the latest docs version ${versions[0]}; ` +
          'pass --force to add it anyway (it is placed in sorted order)',
      );
    }
  }
  if (mode === 'resync' && versions[0] !== minor && !opts.force) {
    throw new VersionInputError(
      `${minor} is not the latest docs version (${versions[0]}); ` +
        'its snapshot would be rebuilt from newer docs. Pass --force to do it anyway',
    );
  }

  const versionsAfter =
    mode === 'cut'
      ? [...versions, minor].sort((a, b) => compareMinor(b, a))
      : [...versions];

  return {
    version,
    minor,
    mode,
    isLatest: versionsAfter[0] === minor,
    versionsAfter,
    writes: [
      `docs/openapi/${minor}/openapi.yaml`,
      `docs/versioned_docs/version-${minor}/`,
      `docs/versioned_sidebars/version-${minor}-sidebars.json`,
      'docs/versions.json',
      'docs/vercel.json',
    ],
  };
}

/**
 * Frozen copy of the "next" spec with the product release recorded. The API
 * contract version (`info.version`) is left alone.
 *
 * @param {string} yamlText
 * @param {string} version X.Y.Z
 */
export function freezeSpec(yamlText, version) {
  const doc = parse(yamlText);
  if (!doc?.info) throw new Error('OpenAPI spec has no info object');
  doc.info['x-cbt-release'] = version;
  return stringify(doc, { lineWidth: 0 });
}

/**
 * Points a snapshot's API pages at the frozen spec instead of "next".
 *
 * @param {string} dir versioned_docs/version-X.Y/api
 * @param {string} minor
 * @returns {number} files changed
 */
export function repointApiPages(dir, minor) {
  if (!fs.existsSync(dir)) return 0;
  let changed = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.mdx')) continue;
    const file = path.join(dir, name);
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(SPEC_NEXT)) continue;
    fs.writeFileSync(
      file,
      text.replaceAll(SPEC_NEXT, `/openapi/${minor}/openapi.yaml`),
    );
    changed += 1;
  }
  return changed;
}

/**
 * The docs site invariant behind `make version-check`: on a final release the
 * latest docs version is the product's minor. Prereleases are skipped because
 * their docs are cut only at the final release.
 *
 * @param {string} rootVersion root package.json version
 * @param {string[]} versions docs/versions.json
 * @returns {string | null} a failure message, or null when consistent
 */
export function checkDocsVersion(rootVersion, versions) {
  const parsed = parseSemver(rootVersion);
  if (parsed.prerelease) return null;
  const minor = `${parsed.major}.${parsed.minor}`;
  if (versions[0] === minor) return null;
  return (
    `docs/versions.json[0] is ${JSON.stringify(versions[0] ?? null)} but the product ` +
    `version ${rootVersion} needs ${JSON.stringify(minor)}; run ` +
    `\`make docs-version VERSION=${rootVersion}\``
  );
}

function readVersions() {
  const file = path.join(REPO, 'docs', 'versions.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}

/** @param {string[]} cmd @param {string} [cwd] */
function run(cmd, cwd = REPO) {
  console.log(`$ ${cmd.join(' ')}`);
  execFileSync(cmd[0], cmd.slice(1), { cwd, stdio: 'inherit' });
}

/**
 * @param {DocsVersionPlan} plan
 * @param {{ dryRun: boolean, root?: string, exec?: (cmd: string[]) => void }} opts
 */
export async function runDocsVersion(plan, opts) {
  const root = opts.root ?? REPO;
  const exec = opts.exec ?? (cmd => run(cmd, root));
  const docs = path.join(root, 'docs');
  const { minor } = plan;

  console.log(
    `${plan.mode === 'cut' ? 'Cutting' : 'Re-syncing'} docs version ${minor} for ${plan.version}` +
      `${plan.isLatest ? ' (latest)' : ''}`,
  );
  for (const w of plan.writes) console.log(`  writes ${w}`);
  if (opts.dryRun) return;

  // 1-2. Regenerate both spec files, then freeze the YAML for this minor.
  exec(['yarn', 'workspace', '@couchbase-traces/api', 'docgen']);
  const next = fs.readFileSync(
    path.join(docs, 'openapi/next/openapi.yaml'),
    'utf8',
  );
  const frozenDir = path.join(docs, 'openapi', minor);
  fs.mkdirSync(frozenDir, { recursive: true });
  fs.writeFileSync(
    path.join(frozenDir, 'openapi.yaml'),
    freezeSpec(next, plan.version),
  );

  // 3. Make the generated pages match the spec and the changelog.
  exec(['yarn', '--cwd', 'docs', 'release-notes']);
  exec(['yarn', '--cwd', 'docs', 'gen-api-docs']);

  // 4. A re-sync replaces the snapshot, so remove the old one first.
  const versionsFile = path.join(docs, 'versions.json');
  const current = fs.existsSync(versionsFile)
    ? JSON.parse(fs.readFileSync(versionsFile, 'utf8'))
    : [];
  if (plan.mode === 'resync') {
    fs.rmSync(path.join(docs, 'versioned_docs', `version-${minor}`), {
      recursive: true,
      force: true,
    });
    fs.rmSync(
      path.join(docs, 'versioned_sidebars', `version-${minor}-sidebars.json`),
      {
        force: true,
      },
    );
    fs.writeFileSync(
      versionsFile,
      `${JSON.stringify(
        current.filter(v => v !== minor),
        null,
        2,
      )}\n`,
    );
  }

  // 5. Snapshot content/ and its sidebar.
  exec(['yarn', '--cwd', 'docs', 'docusaurus', 'docs:version', minor]);

  // `docs:version` always prepends; restore the planned order.
  fs.writeFileSync(
    versionsFile,
    `${JSON.stringify(plan.versionsAfter, null, 2)}\n`,
  );

  // 6. The snapshot's API pages link the frozen spec.
  repointApiPages(
    path.join(docs, 'versioned_docs', `version-${minor}`, 'api'),
    minor,
  );

  // 7. /docs/<latest>/... redirects.
  exec(['node', 'docs/scripts/versions-redirects.mjs']);
}

function main(argv) {
  const args = argv.slice(2);
  const flags = new Set(args.filter(a => a.startsWith('--')));
  const [version] = args.filter(a => !a.startsWith('--'));
  const versions = readVersions();

  if (flags.has('--check')) {
    const rootVersion =
      version ??
      JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'))
        .version;
    const failure = checkDocsVersion(rootVersion, versions);
    if (failure) console.error(failure);
    return failure ? 1 : 0;
  }
  if (!version) {
    console.error(
      'usage: docs-version.mjs <X.Y.Z> [--dry-run] [--force] | --check [X.Y.Z]',
    );
    return 2;
  }
  try {
    const plan = planDocsVersion(version, versions, {
      force: flags.has('--force'),
    });
    return runDocsVersion(plan, { dryRun: flags.has('--dry-run') }).then(
      () => 0,
      err => {
        console.error(err.message);
        return 1;
      },
    );
  } catch (err) {
    if (err instanceof VersionInputError) {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  Promise.resolve(main(process.argv)).then(code => process.exit(code));
}
