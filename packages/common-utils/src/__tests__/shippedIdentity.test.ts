// Guard for scope item 19 (v1.2.1): the shipped surface carries no ClickHouse,
// ClickStack or HyperDX identity. It covers what a user can see or configure:
// generated Terraform, UI and API strings, MCP tool text, the README and the
// renamed storage/env keys. Code comments, dead dialect code, `@hyperdx/lucene`
// and the NOTICE / licenses/ attribution (decision V3) are out of scope
// (v1.3 backlog) and are never read here.
import path from 'node:path';

import ts from 'typescript';

import { buildImportFile, type IacResourceRef } from '@/iac';

const ROOT = path.resolve(__dirname, '../../../..');
const SELF = path.join(__dirname, 'shippedIdentity.test.ts');

// Built from fragments so this file never matches its own patterns.
const NAMES = ['click' + 'house', 'click' + 'stack', 'hyper' + 'dx'];
const HDX_TOKEN = /(?:^|[^a-z])hdx(?:[^a-z]|$)/i;
const hasForbiddenName = (text: string) => {
  const lower = text.toLowerCase();
  return NAMES.some(name => lower.includes(name)) || HDX_TOKEN.test(text);
};

// `ts.sys` reads files without taking caller-controlled fs paths.
const sys = ts.sys;
const LEGACY_KEYS = [
  'click' + 'stack-banner-state',
  '__hdx' + '_id',
  'NEXT_PUBLIC_' + 'CLICK' + 'HOUSE_BUILD',
  'CLICK' + 'STACK_API_KEY',
];

// Exact string values that are internal identifiers rather than user text: the
// legacy dialect discriminator, still passed around by dead dialect code.
const ALLOWED_LITERALS = new Set(['click' + 'house']);

// Developer-only mapping catalog (feeds docs/sqlpp-mapping.md, never served to
// users). Dead dialect code; tracked in the v1.3 internal identity cleanup.
const EXEMPT_FILES = new Set([
  'packages/common-utils/src/couchbase/functions.ts',
]);

// Attribution headers and dependency names are exempt (decision V3).
const ALLOWED_LINE = /Apache-2\.0|see NOTICE|@hyperdx\/lucene/;

const isTestPath = (p: string) =>
  /(__tests__|\/tests\/|\.test\.|\.stories\.|\.spec\.|\/dist\/|\/\.next\/|node_modules)/.test(
    p,
  );

function walk(dir: string, accept: (file: string) => boolean): string[] {
  if (!sys.directoryExists(dir)) return [];
  const out: string[] = [];
  for (const name of sys.getDirectories(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    out.push(...walk(path.join(dir, name), accept));
  }
  for (const full of sys.readDirectory(
    dir,
    undefined,
    undefined,
    undefined,
    1,
  )) {
    if (accept(full)) out.push(full);
  }
  return out;
}

const sourceFiles = (dir: string) =>
  walk(
    path.join(ROOT, dir),
    f => /\.(ts|tsx)$/.test(f) && !isTestPath(f) && f !== SELF,
  );

/** String, template and JSX text a user could see; comments are never read. */
function userText(file: string): string[] {
  const text = sys.readFile(file) ?? '';
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      const value = 'text' in node ? (node as { text: string }).text : '';
      if (value && !ALLOWED_LITERALS.has(value)) found.push(value);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found.filter(t => hasForbiddenName(t) && !ALLOWED_LINE.test(t));
}

function offenders(dirs: string[]): string[] {
  return dirs
    .flatMap(sourceFiles)
    .filter(file => !EXEMPT_FILES.has(path.relative(ROOT, file)))
    .flatMap(file =>
      userText(file).map(
        t => `${path.relative(ROOT, file)}: ${t.slice(0, 80)}`,
      ),
    );
}

describe('shipped identity', () => {
  it('has no forbidden names in app, API or MCP user-visible strings', () => {
    expect(
      offenders([
        'packages/app/src',
        'packages/api/src',
        'packages/common-utils/src',
        'packages/cli/src',
      ]),
    ).toEqual([]);
  });

  it('generates Terraform that targets only the cbt provider', () => {
    const id = (n: number) => String(n).repeat(24);
    const resources: IacResourceRef[] = [
      { type: 'dashboard', id: id(1), name: 'Usage' },
      { type: 'alert', id: id(2), name: 'Tile alert', tileAlert: true },
      { type: 'saved_search', id: id(3) },
      { type: 'source', id: id(4) },
      { type: 'webhook', id: id(5) },
      { type: 'connection', id: id(6) },
    ];
    const file = buildImportFile({
      endpoint: 'https://cbt.example.com/api',
      teamId: id(7),
      resources,
      connectionLocals: [{ id: id(8), name: 'Local cluster' }],
      truncatedTypes: ['dashboards'],
      skipNotices: ['1 source: unsupported kind'],
    });

    expect(hasForbiddenName(file)).toBe(false);
    expect(file).toContain('source  = "mminichino/cbt"');
    expect(file).toContain('provider "cbt"');
    expect(file).toContain('CBT_API_KEY');
    expect(file).toContain('to = cbt_dashboard.dashboard_');
  });

  it('keeps the README and DEPLOY guide free of forbidden names', () => {
    for (const doc of ['README.md', 'DEPLOY.md']) {
      const hits = (sys.readFile(path.join(ROOT, doc)) ?? '')
        .split('\n')
        .filter(line => hasForbiddenName(line) && !ALLOWED_LINE.test(line));
      expect({ doc, hits }).toEqual({ doc, hits: [] });
    }
  });

  it('no longer reads or writes the legacy storage and env keys', () => {
    const files = [
      ...[
        'packages/app/src',
        'packages/api/src',
        'packages/common-utils/src',
        'packages/cli/src',
        'docker',
        'charts',
      ].flatMap(dir =>
        walk(path.join(ROOT, dir), f => !isTestPath(f) && f !== SELF),
      ),
      path.join(ROOT, 'packages/app/next.config.mjs'),
      path.join(ROOT, 'docker-compose.yml'),
      path.join(ROOT, '.env.example'),
    ].filter(f => sys.fileExists(f));
    const hits = files.flatMap(f => {
      const text = sys.readFile(f) ?? '';
      return LEGACY_KEYS.filter(k => text.includes(k)).map(
        k => `${path.relative(ROOT, f)}: ${k}`,
      );
    });
    expect(hits).toEqual([]);
  });
});
