#!/usr/bin/env node
// Fails when code reads a CBT_* environment variable that the deployment guide
// (docs/content/deploy/) does not document. Test files, build output and
// node_modules are ignored. A variable that is internal (test harness, dev slot plumbing) goes in INTERNAL below
// with a reason, not in the guide.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(import.meta.url), '..', '..', '..');
const SCAN_DIRS = ['packages', 'docker', 'docker-compose.yml', 'charts'];
const SKIP_DIR = new Set([
  'node_modules',
  'dist',
  'coverage',
  '__tests__',
  '__mocks__',
  'tests',
  'e2e',
  'stories',
  '.storybook',
  'cbt-eval',
  'build',
]);
const SKIP_FILE = /(\.test\.|\.spec\.|\.stories\.|\.int\.|\.d\.ts$|\.snap$|\.lock$|\.map$)/;
const EXT = /\.(ts|tsx|mjs|cjs|js|sh|go|yaml|yml|tpl|Dockerfile)$|Dockerfile/;
const VAR = /\bCBT_[A-Z][A-Z0-9_]*[A-Z0-9]\b/g;

// Tokens that look like CBT_* variables but are not environment variables.
const NOT_ENV = new Set([
  // Lucene query parser placeholders (common-utils queryParser.ts, queryDslLucene.ts).
  'CBT_BACKSLASH_LITERAL',
  'CBT_COLON',
  // Row-id SQL++ alias and placeholder constants in common-utils core/utils.ts.
  'CBT_META_ID_PLACEHOLDER',
  'CBT_ROW_ID_ALIAS',
  // Constant naming the legacy materialized-view database in app cbtMTViews.ts.
  'CBT_DATABASE',
  // Exported constants in packages/app/src/config.ts. The variables they read
  // are NEXT_PUBLIC_OTEL_* / OTEL_EXPORTER_OTLP_* and NEXT_PUBLIC_OTEL_SERVICE_NAME.
  'CBT_COLLECTOR_URL',
  'CBT_LOGS_COLLECTOR_URL',
  'CBT_METRICS_COLLECTOR_URL',
  'CBT_TRACES_COLLECTOR_URL',
  'CBT_SERVICE_NAME',
]);

// Real environment variables that operators never set: test harness, dev-slot
// plumbing, build flags and values the image entrypoints export themselves.
const INTERNAL = new Map([
  [/^CBT_TEST_/, 'test harness'],
  [/^CBT_CI_/, 'CI plumbing'],
  [/^CBT_DEV_/, 'dev slot plumbing'],
  [/^CBT_E2E_/, 'Playwright harness'],
  [/^CBT_INT_/, 'integration test harness'],
  [/^CBT_COVERAGE$/, 'common-utils build flag: "1" skips minification for coverage runs'],
  [/^CBT_IMAGE$/, 'identity exported by docker/cbt entrypoints (cbt or all-in-one-auth)'],
  [/^CBT_INGEST_ROOT$/, 'exported by the all-in-one entrypoint to locate the ingest install'],
  [/^CBT_QUERY_CAPTURE_FILE$/, 'acceptance-test hook that appends every statement to an NDJSON file'],
  [/^CBT_PREVIEW_INLINE_API$/, 'Vercel preview build flag that inlines the API into Next.js'],
  [/^CBT_INLINE_API_STRIP_PREFIX$/, 'Vercel preview inline-API path prefix'],
  [/^CBT_COUCHBASE_QUERY_PORT$/, 'API integration-test fixture store query port'],
]);

function* walk(path) {
  const st = statSync(path);
  if (st.isFile()) {
    yield path;
    return;
  }
  for (const name of readdirSync(path)) {
    // .next, .next-e2e and any other Next.js build output directory.
    if (SKIP_DIR.has(name) || name.startsWith('.next')) continue;
    yield* walk(join(path, name));
  }
}

const used = new Map();
for (const entry of SCAN_DIRS) {
  let files;
  try {
    files = [...walk(join(root, entry))];
  } catch {
    continue;
  }
  for (const file of files) {
    if (SKIP_FILE.test(file) || !EXT.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(VAR)) {
      if (!used.has(m[0])) used.set(m[0], relative(root, file));
    }
  }
}

// Variables are spread over several deployment pages (connection settings live
// next to the Couchbase setup, the reference table has the rest).
const deployDir = join(root, 'docs', 'content', 'deploy');
const docs = readdirSync(deployDir)
  .filter(name => name.endsWith('.md'))
  .map(name => readFileSync(join(deployDir, name), 'utf8'))
  .join('\n');
const missing = [...used.keys()]
  .filter(v => !NOT_ENV.has(v))
  .filter(v => ![...INTERNAL.keys()].some(re => re.test(v)))
  .filter(v => !new RegExp(`\\b${v}\\b`).test(docs))
  .sort();

if (missing.length > 0) {
  console.error(`check-env-docs: ${missing.length} variable(s) read by code but missing from docs/content/deploy/:`);
  for (const v of missing) console.error(`  ${v}  (first seen in ${used.get(v)})`);
  process.exit(1);
}
console.log(`check-env-docs: ok (${used.size} variables scanned)`);
