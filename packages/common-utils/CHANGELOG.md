# @couchbase-traces/common-utils

## 1.1.4

### Patch Changes

- Rename ClickHouse-prefixed key expression helpers (`toQuotedKeyExpression`,
  `toKeyExpression`, `cleanKeyExpression`) and internal `__hdx_*` prefixes to
  `__cbt_*`, drop legacy ClickHouse connection schema fields, fold
  duplicate-code clones, and lower ESLint `--max-warnings` cap to `79`.

## 1.1.3

### Patch Changes

- Lower ESLint `--max-warnings` cap to the measured warning count (`80`) via
  `scripts/ci/lint-cap.mjs` and raise Jest coverage floors to
  `82 / 73 / 78 / 83`.

## 1.1.2

### Patch Changes

- Include optional `scopeName` on `SelectSQLStatement['from']` so non-default
  Couchbase scopes type-check cleanly across shared SQL helpers.

## 1.1.1

### Patch Changes

- Lock-stepped with the product at 1.1.1; no changes in this package.

## 1.1.0

### Minor Changes

- Lock-stepped with the product at 1.1.0; no changes in this package.

## 1.0.2

### Patch Changes

- Lock-stepped with the product at 1.0.2; no changes in this package.

## 1.0.1

### Patch Changes

- Lock-stepped with the product at 1.0.1; no changes in this package.

## 1.0.0

### Major Changes

- First Couchbase Traces release, lock-stepped with the product at 1.0.0. See
  the root `CHANGELOG.md` for release notes.
