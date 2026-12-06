const { createJsWithTsPreset } = require('ts-jest');

const base = require('./jest.config.js');

// http-proxy-middleware v4 and its deps ship ESM-only builds Jest's CJS
// loader can't parse. jest.setup.ts blanket-mocks the package; the
// evalstore-proxy int tests need the real thing, so transpile it here
// (`allowJs` for the plain-JS sources, `.mjs` for httpxy's entry).
const esmDepsTransformCfg = createJsWithTsPreset({
  tsconfig: {
    rootDir: './src',
    allowJs: true,
  },
});

// rootDir is `./src` (from jest.config.js). Paths below are relative to that.

/** @type {import("jest").Config} **/
module.exports = {
  ...base,
  transform: {
    ...esmDepsTransformCfg.transform,
    '^.+\\.mjs$': esmDepsTransformCfg.transform['^.+\\.[tj]sx?$'],
  },
  moduleFileExtensions: ['js', 'mjs', 'json', 'ts', 'tsx', 'node'],
  // Superset of the unit config's list (AI SDK packages) plus the proxy deps.
  transformIgnorePatterns: [
    '/node_modules/(?!(ai|@ai-sdk|@workflow/serde|openid-client|oauth4webapi|jose|http-proxy-middleware|httpxy|is-plain-obj)/)',
  ],
  // Hang watchdog: a stalled suite fails fast and names itself instead of
  // running silently into the CI job timeout.
  setupFilesAfterEnv: [
    ...base.setupFilesAfterEnv,
    '<rootDir>/../jest.int.setup.ts',
  ],
  testMatch: ['**/__tests__/**/*.int.test.ts?(x)'],
  // Override the unit config's ignore list: it excludes `.int.test.ts`, which
  // would otherwise hide every integration test from this suite.
  testPathIgnorePatterns: ['<rootDir>/node_modules/'],
};
