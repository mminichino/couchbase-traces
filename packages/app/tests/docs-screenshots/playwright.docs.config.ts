import path from 'path';
import { defineConfig, devices } from '@playwright/test';

import baseConfig from '../../playwright.config';
import { DEVICE_SCALE_FACTOR, DOCS_SEED_REF_MS, VIEWPORT } from './constants';

// The e2e global setup seeds Couchbase in this process, before any worker
// starts. Pinning the reference here makes the seeded timestamps repeatable.
process.env.E2E_SEED_REF_MS = String(DOCS_SEED_REF_MS);

const AUTH_FILE = path.join(__dirname, '../e2e/.auth/user.json');
const APP_DIR = path.join(__dirname, '../..');

// Playwright starts web servers in the config file's directory, and the base
// commands are relative to packages/app.
const webServer = [baseConfig.webServer ?? []]
  .flat()
  .map(server => ({ ...server, cwd: APP_DIR }));

/**
 * Screenshot runner for the documentation site. It reuses the e2e stack
 * (Couchbase, API, Next.js, seeded data and login) but is not part of
 * `make e2e`: `make docs-screenshots [AREA=search]`.
 */
export default defineConfig({
  ...baseConfig,
  testDir: __dirname,
  testMatch: '**/*.shots.ts',
  outputDir: path.join(__dirname, '../../test-results-docs'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: false,
  reporter: [['list']],
  timeout: 120_000,
  webServer,
  use: {
    ...baseConfig.use,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    timezoneId: 'Etc/UTC',
  },
  projects: [
    {
      name: 'docs',
      use: {
        ...devices['Desktop Chrome'],
        viewport: VIEWPORT,
        deviceScaleFactor: DEVICE_SCALE_FACTOR,
        colorScheme: 'light',
        storageState: AUTH_FILE,
      },
    },
  ],
});
