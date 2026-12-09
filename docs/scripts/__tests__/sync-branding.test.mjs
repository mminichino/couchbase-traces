import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderTokensCss } from '../sync-branding.mjs';

test('renders one custom property per token', () => {
  const css = renderTokensCss({ brand: { 500: '#ec1218', base: '#ec1218' } });
  assert.match(css, /--cbt-brand-500: #ec1218;/);
  assert.match(css, /--cbt-brand-base: #ec1218;/);
});

test('rejects values that are not hex colors', () => {
  assert.throws(
    () => renderTokensCss({ brand: { 500: 'red; } body { display: none' } }),
    /not a hex color/,
  );
});
