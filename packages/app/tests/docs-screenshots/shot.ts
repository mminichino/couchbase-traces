import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../e2e/utils/base-test';

import {
  DOCS_BROWSER_NOW_MS,
  MAX_SCREENSHOT_BYTES,
  screenshotPath,
} from './constants';

export interface Shot {
  /** Docs section the image belongs to; the directory under `screenshots/`. */
  area: string;
  /** Kebab-case file name, without the extension. */
  name: string;
  /** App route to open. */
  path: string;
  /** Steps after navigation: open a panel, pick a source, type a query. */
  setup?(page: Page): Promise<void>;
  /**
   * A data element that must be visible before capturing. A shot against an
   * empty or stale stack fails here instead of writing a blank image.
   */
  ready(page: Page): Locator;
  /** Capture this element instead of the viewport. */
  target?(page: Page): Locator;
  /** Selectors painted over in the image (secrets, personal data). */
  mask?: string[];
}

// Preferences the capture runs with. A shared look keeps image diffs about the
// product, not about whoever ran the script.
const PREFERENCES = {
  timeZone: 'Etc/UTC',
  timeFormat: '24h',
  colorMode: 'light',
  font: 'IBM Plex Mono',
};

/**
 * Registers a test named `<area>/<name>` that writes
 * `docs/static/img/screenshots/<area>/<name>.png`.
 */
async function capture(page: Page, def: Shot): Promise<Buffer> {
  const options = {
    animations: 'disabled' as const,
    caret: 'hide' as const,
    mask: (def.mask ?? []).map(selector => page.locator(selector)),
    maskColor: '#868e96',
  };
  const raw = def.target
    ? await def.target(page).screenshot(options)
    : await page.screenshot(options);
  // A UI has few colors, so a 256-color palette is visually identical and
  // several times smaller than the 24-bit PNG Chromium writes.
  const image = await sharp(raw)
    .png({ palette: true, quality: 95, effort: 10, compressionLevel: 9 })
    .toBuffer();

  if (image.length > MAX_SCREENSHOT_BYTES) {
    throw new Error(
      `${def.area}/${def.name} is ${Math.round(image.length / 1024)} KB, over the ` +
        `${MAX_SCREENSHOT_BYTES / 1024} KB limit. Capture a smaller element with \`target\`.`,
    );
  }
  return image;
}

export function shot(def: Shot): void {
  const file = screenshotPath(def.area, def.name);

  test(`${def.area}/${def.name}`, async ({ page }) => {
    await page.addInitScript(prefs => {
      window.localStorage.setItem(
        'cbt-user-preferences',
        JSON.stringify(prefs),
      );
    }, PREFERENCES);
    await page.clock.setFixedTime(new Date(DOCS_BROWSER_NOW_MS));

    await page.goto(def.path);
    await def.setup?.(page);
    await expect(def.ready(page).first()).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    // Web fonts and chart animations settle after the data is on screen.
    await page.evaluate(() => document.fonts.ready);

    const image = await capture(page, def);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, image);
  });
}
