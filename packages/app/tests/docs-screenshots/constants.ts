import path from 'path';

// Seeded data is anchored to this instant (E2E_SEED_REF_MS) and the browser
// clock is fixed shortly after it, so "last 15 minutes" always lands on the same
// rows and every timestamp in a capture is identical from run to run.
export const DOCS_SEED_REF_MS = Date.UTC(2026, 5, 15, 14, 0, 0);
export const DOCS_BROWSER_NOW_MS = DOCS_SEED_REF_MS + 10 * 60 * 1000;

export const VIEWPORT = { width: 1440, height: 900 } as const;
export const DEVICE_SCALE_FACTOR = 2;

// Keeps the site and the repository small; see docs/plans/docs-site-plan.md.
export const MAX_SCREENSHOT_BYTES = 400 * 1024;

export const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const SCREENSHOT_ROOT = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'docs',
  'static',
  'img',
  'screenshots',
);

/** The PNG a shot writes. Throws on a name the docs site cannot reference. */
export function screenshotPath(area: string, name: string): string {
  for (const part of [area, name]) {
    if (!KEBAB_RE.test(part)) {
      throw new Error(
        `Screenshot area and name must be kebab-case, got ${JSON.stringify(part)}`,
      );
    }
  }
  return path.join(SCREENSHOT_ROOT, area, `${name}.png`);
}
