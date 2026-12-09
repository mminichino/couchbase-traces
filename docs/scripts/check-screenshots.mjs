// Checks the screenshots the docs reference and the ones in static/img/screenshots:
// every referenced file exists, has alt text, is a kebab-case name, and stays
// under the size budget. The runner (packages/app/tests/docs-screenshots)
// enforces the same budget when it writes a file; this catches hand-added images
// and references to images that were never generated.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_BYTES = 400 * 1024;
const KEBAB_FILE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.png$/;
const IMAGE_RE = /!\[([^\]]*)\]\((\/img\/screenshots\/[^)\s]+)\)/g;

const DOCS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Image references in one markdown file: `{ alt, src, line }`. */
export function findReferences(text) {
  const refs = [];
  text.split('\n').forEach((line, idx) => {
    for (const m of line.matchAll(IMAGE_RE)) {
      refs.push({ alt: m[1], src: m[2], line: idx + 1 });
    }
  });
  return refs;
}

/**
 * @param {{ root?: string, contentDirs?: string[] }} opts
 * @returns {string[]} problems, empty when clean
 */
export function check({
  root = DOCS_ROOT,
  contentDirs = ['content', 'versioned_docs'],
} = {}) {
  const problems = [];
  const shotsDir = path.join(root, 'static', 'img', 'screenshots');

  for (const file of walk(shotsDir)) {
    const rel = path.relative(shotsDir, file);
    if (!KEBAB_FILE_RE.test(path.basename(file))) {
      problems.push(`${rel}: file name must be kebab-case and end in .png`);
    }
    const size = fs.statSync(file).size;
    if (size > MAX_BYTES) {
      problems.push(
        `${rel}: ${Math.round(size / 1024)} KB is over the ${MAX_BYTES / 1024} KB limit`,
      );
    }
  }

  for (const dir of contentDirs) {
    for (const file of walk(path.join(root, dir))) {
      if (!/\.mdx?$/.test(file)) continue;
      const rel = path.relative(root, file);
      for (const ref of findReferences(fs.readFileSync(file, 'utf8'))) {
        if (!ref.alt.trim()) {
          problems.push(`${rel}:${ref.line}: ${ref.src} has no alt text`);
        }
        if (!fs.existsSync(path.join(root, 'static', ref.src))) {
          problems.push(`${rel}:${ref.line}: ${ref.src} does not exist`);
        }
      }
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = check();
  for (const p of problems) console.error(`::error::${p}`);
  if (problems.length) process.exit(1);
  console.log('docs screenshots: clean');
}
