# @couchbase-traces/common-utils

## 1.3.0

### Minor Changes

- Add `ColumnType` and `ColumnMeta` (`type`, `hint`, `items`) in place of
  string-matched type names.
- Replace the third-party Lucene parser with a first-party one that returns the
  same AST.
- Add `FindSpec` `range` and `keyset` paging.
- Couchbase Node SDK 4.8.0.

## 1.2.2

### Patch Changes

- Version bump with the lock-stepped release.

## 1.2.1

### Patch Changes

- Add the structural SQL++ fragment parser, linear NDJSON and boundary-safe CSV
  parsing, large-integer inference, and `cbt` IaC targets.

## 1.2.0

### Minor Changes

- Add RBAC privilege evaluation, row-level security predicate compiler, and
  field-level projection/masking (`allow`, `deny`, `sha256`, `redact`) in the
  SQL++ renderer, plus `EXPLAIN` keyspace extraction and `queryConfig` browser
  client transport.
- Add shared Data API Query DSL compiler, restricted script evaluator, NDJSON
  bulk parser, CSV/NDJSON/log file format analyzer, and shared ingest key/TTL
  utilities.

## 1.1.4

### Patch Changes

- Rename key expression helpers (`toQuotedKeyExpression`, `toKeyExpression`,
  `cleanKeyExpression`) and internal key prefixes to `__cbt_*`, drop legacy
  connection schema fields, fold duplicate-code clones, and lower ESLint
  `--max-warnings` cap to `79`.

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
