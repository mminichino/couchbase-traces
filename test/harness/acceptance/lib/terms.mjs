// Names that must not appear in the running product. Stored base64-encoded so
// this harness names nothing directly (same convention as
// scripts/ci/check-reference-product-text.mjs).
const dec = b64 => Buffer.from(b64, 'base64').toString('utf8');

export const BRAND_TERMS = Object.freeze(
  ['aHlwZXJkeA==', 'Y2xpY2tzdGFjaw==', 'Y2xpY2tob3VzZQ==', 'aGR4'].map(dec),
);

export const BLOCKED_HOSTS = Object.freeze(
  ['aHlwZXJkeC5pbw==', 'Y2xpY2tob3VzZS5jb20=', 'Y2xpY2tob3VzZS5jbG91ZA=='].map(dec),
);

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches any brand term; short terms only as a whole token. */
export const BRAND_PATTERN = new RegExp(
  BRAND_TERMS.map(t => (t.length <= 3 ? `(?:^|[^a-z])${escape(t)}(?:[^a-z]|$)` : escape(t))).join('|'),
  'i',
);
