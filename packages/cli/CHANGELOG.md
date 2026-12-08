# @couchbase-traces/cli

## 1.3.0

### Minor Changes

- Read SQL++ column types and hints from query responses.

## 1.2.2

### Patch Changes

- Version bump with the lock-stepped release.

## 1.2.1

### Patch Changes

- Version bump with the lock-stepped release.

## 1.2.0

### Minor Changes

- Lock-stepped with the product at 1.2.0.

## 1.1.4

### Patch Changes

- Rename the team header to `x-cbt-team`, move config paths to
  `~/.config/couchbase-traces`, and rename former-product expression helpers;
  fold duplicate-code clones across CLI commands and TUI views.

## 1.1.3

### Patch Changes

- Enforce zero-warning ESLint cap via `scripts/ci/lint-cap.mjs`; lock-stepped
  with the product at 1.1.3.

## 1.1.2

### Patch Changes

- Propagate `source.from.scopeName` in `resolveTileConfig` and CLI
  metadata/query requests for sources in non-default Couchbase scopes.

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

- Compiled `cbt` binaries inline the version at build time instead of reading
  `package.json`, which they do not contain; every command failed in 1.0.0.

## 1.0.0

### Major Changes

- First Couchbase Traces release, lock-stepped with the product at 1.0.0. See
  the root `CHANGELOG.md` for release notes.
