// Publishes the spec files under docs/openapi/<version>/ at /openapi/<version>/
// so each release's spec can be downloaded as raw YAML.
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const docsRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

export function syncOpenapi(root = docsRoot) {
  const source = join(root, 'openapi');
  const target = join(root, 'static', 'openapi');
  if (!existsSync(source)) return [];
  const copied = [];
  for (const version of readdirSync(source)) {
    const spec = join(source, version, 'openapi.yaml');
    if (!statSync(join(source, version)).isDirectory() || !existsSync(spec))
      continue;
    mkdirSync(join(target, version), { recursive: true });
    cpSync(spec, join(target, version, 'openapi.yaml'));
    copied.push(version);
  }
  return copied;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncOpenapi();
}
