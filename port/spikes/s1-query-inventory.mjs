#!/usr/bin/env node
/**
 * Spike S1: Reproducible inventory of SQL++ query paths across packages/app,
 * packages/api, packages/cli, and packages/common-utils.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');

const PATTERNS = [
  { label: 'Client SQL++ endpoint callers', regex: '/datasources/.*/query' },
  { label: 'Client renderChartConfig callers', regex: 'renderChartConfig\\(' },
  { label: 'CouchbaseClient query callers', regex: 'couchbaseClient\\.(query|queryChartConfig)\\(' },
  { label: 'Metadata queryMeta callers', regex: 'queryMeta\\(' },
];

function listTrackedTsFiles() {
  const out = execFileSync(
    'git',
    ['ls-files', 'packages/app/src', 'packages/api/src', 'packages/cli/src', 'packages/common-utils/src'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  return out
    .split('\n')
    .filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('__tests__') && !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'));
}

const files = listTrackedTsFiles();
const summary = {};

for (const { label, regex } of PATTERNS) {
  const re = new RegExp(regex);
  const matches = [];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = content.split('\n');
    lines.forEach((line, idx) => {
      if (re.test(line)) {
        matches.push(`${rel}:${idx + 1}`);
      }
    });
  }
  summary[label] = { count: matches.length, matches };
}

console.log(JSON.stringify(summary, null, 2));
