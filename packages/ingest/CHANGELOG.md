# @couchbase-traces/ingest

## 1.3.0

### Minor Changes

- Couchbase Node SDK 4.8.0.

## 1.2.2

### Patch Changes

- Version bump with the lock-stepped release.

## 1.2.1

### Patch Changes

- Version bump with the lock-stepped release.

## 1.2.0

### Minor Changes

- Share deterministic document key and source TTL utilities with
  `@couchbase-traces/common-utils/ingest`; lock-stepped with the product at
  1.2.0.

## 1.1.4

### Patch Changes

- Fold duplicate-code clones in setup and OTLP normalization modules;
  lock-stepped with the product at 1.1.4.

## 1.1.3

### Patch Changes

- Enforce zero-warning ESLint cap via `scripts/ci/lint-cap.mjs`; lock-stepped
  with the product at 1.1.3.

## 1.1.2

### Patch Changes

- Lock-stepped with the product at 1.1.2; no changes in this package.

## 1.1.1

### Patch Changes

- Lock-stepped with the product at 1.1.1; the image build copies the new
  `otel-node` workspace manifest.

## 1.1.0

### Minor Changes

- `setup` can apply the cluster-wide completed-requests settings from
  `CBT_COUCHBASE_COMPLETED_THRESHOLD_MS` and `CBT_COUCHBASE_COMPLETED_LIMIT`
  (opt-in; skipped on Capella).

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
