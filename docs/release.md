# Releasing Couchbase Traces

This runbook covers a product release: version bump, changelog, Git tag, images,
and GitHub release. Decisions behind it are Q1–Q10 in
[v1-release-plan.md](history/v1-release-plan.md).

Tags, image pushes, and GitHub releases are made only on the maintainer's
explicit instruction. No workflow publishes anything: `docker-build.yml` builds
images on pull requests without pushing, and every publishing step below is a
local command.

## What a release publishes

| Artifact                | Where                                                        | Tags                                               |
| ----------------------- | ------------------------------------------------------------ | -------------------------------------------------- |
| UI and API image        | `ghcr.io/mminichino/couchbase-traces`                        | `X.Y.Z`, `X.Y`, `X`, and `latest` (newest release) |
| Ingest image            | `ghcr.io/mminichino/couchbase-traces-ingest`                 | Same                                               |
| Reporter image          | `ghcr.io/mminichino/couchbase-traces-reporter`               | Same                                               |
| OpenTelemetry collector | `ghcr.io/mminichino/couchbase-traces-otel-collector`         | Same                                               |
| Helm chart              | `https://mminichino.github.io/couchbase-traces` (`gh-pages`) | `couchbase-traces-X.Y.Z.tgz` + `index.yaml`        |
| Git tag                 | `vX.Y.Z` (annotated, on `main`)                              |                                                    |
| GitHub release          | `vX.Y.Z`, notes from `CHANGELOG.md`                          | CLI binaries attached                              |

Not published: the all-in-one image (it bundles Couchbase Server Enterprise;
Q1), the `@couchbase-traces/cli` npm package (Q6), and `cbt-eval`. A prerelease
version such as `1.1.0-rc.1` gets only its exact image tag.

## Version locations

`scripts/release/set-version.mjs` owns every place the product version is
written: the root and package `package.json` files (except `cbt-eval`),
`charts/couchbase-traces/Chart.yaml` (`version` and `appVersion`),
`CODE_VERSION` and `IMAGE_VERSION` in `.env` and `.env.example`, and the image
and Helm chart versions in the deployment pages under `docs/content/deploy/`,
`LOCAL.md`, and `docs/development.md`. The list is in
`scripts/release/version-locations.mjs`; add a location there, not by hand.

```bash
make version VERSION=1.0.0           # write every location
node scripts/release/set-version.mjs 1.0.0 --dry-run   # show what would change
make version-check                   # every location equals the root version
```

The script fails without writing anything if a location's pattern does not match
exactly once. `changeset version` is not used for the product version: it cannot
move versions down (2.44.0 to 1.0.0) and does not know the non-JSON locations.
Changesets still write package changelogs (Q9).

## Steps

On a branch named `mm--release-vX-Y-Z`:

1. Run `make version VERSION=X.Y.Z`, then `yarn install` to refresh the
   lockfile.
2. Add a `## vX.Y.Z — <date>` section to `CHANGELOG.md`: highlights, breaking
   changes, supported Couchbase versions, and image names. Add `## X.Y.Z` to
   each lock-stepped package changelog.
3. Cut the documentation version: `make docs-version VERSION=X.Y.Z`. An `X.Y.0`
   release adds a new `X.Y` snapshot under `docs/versioned_docs/`. A patch
   release (`X.Y.Z`, `Z > 0`) re-syncs the `X.Y` snapshot from the current docs.
   The command also writes `docs/openapi/X.Y/openapi.yaml`, updates
   `docs/versions.json`, and regenerates the `/docs/X.Y/` redirects in
   `docs/vercel.json`. Prereleases are skipped: cut the docs at the final
   release. Run it after the `CHANGELOG.md` section from step 2 exists, because
   the release notes page is rendered from it, and commit the result.
4. Run the gates: `make ci-lint`, `make ci-unit`, `make ci-int`,
   `make docs-build`, `make version-check`, and `make e2e`.
5. Commit `Release vX.Y.Z`, push the branch, open the PR, and merge with
   `gh pr merge` once every required check passes and the maintainer approves.
6. Tag the merge commit (maintainer instruction only):

   ```bash
   git tag -a vX.Y.Z -m "Couchbase Traces vX.Y.Z" <merge sha>
   git push origin vX.Y.Z
   ```

7. Publish the images from a clean checkout of the tag (maintainer instruction
   only). Log in to ghcr.io first
   (`gh auth token | docker login ghcr.io -u <user> --password-stdin`);
   `docker buildx` must support `linux/amd64` and `linux/arm64`.

   ```bash
   make release-images VERSION=X.Y.Z DRY_RUN=1   # print the tags; builds nothing
   make release-images VERSION=X.Y.Z LATEST=1    # build all, then push all
   ```

   Every image is built for every platform before anything is pushed, so a
   failed architecture leaves nothing partial on ghcr.io. A re-run with the same
   inputs pushes the same tags. Each image carries
   `org.opencontainers.image.version` and `org.opencontainers.image.revision`;
   `scripts/ci/check-image-labels.sh <image> X.Y.Z <sha>` checks them.

8. Package and publish the Helm chart to `gh-pages` from the same clean checkout
   of the `vX.Y.Z` tag (maintainer instruction only; requires `helm` on `PATH`):

   ```bash
   make release-helm VERSION=X.Y.Z DRY_RUN=1   # lint, package, merge index; pushes nothing
   make release-helm VERSION=X.Y.Z             # commit and push chart + merged index.yaml to gh-pages
   ```

   `scripts/release/release-helm.sh` packages `charts/couchbase-traces` into
   `couchbase-traces-X.Y.Z.tgz`, merges it into the existing `index.yaml` on
   `gh-pages` so all previously published chart versions remain installable, and
   pushes `gh-pages`. Refuses to overwrite an already-published `X.Y.Z` archive
   unless `--force` is given.

9. Create the GitHub release (maintainer instruction only), attaching the CLI
   binaries built with `yarn workspace @couchbase-traces/cli compile:linux`,
   `compile:macos`, and `compile:macos-x64`. These need Bun at the version in
   `packages/cli/package.json` `engines.bun` on `PATH`, and
   `yarn workspace @couchbase-traces/common-utils build` first (the CLI imports
   its `dist`). Check that `packages/cli/dist/cbt-darwin-arm64 --version` prints
   `X.Y.Z` before uploading:

   ```bash
   gh release create vX.Y.Z --title "Couchbase Traces vX.Y.Z" --verify-tag \
     --notes-file <(node .github/scripts/release-notes.mjs extract --changelog CHANGELOG.md --version X.Y.Z) \
     packages/cli/dist/cbt-linux-x64 packages/cli/dist/cbt-darwin-arm64 packages/cli/dist/cbt-darwin-x64
   ```

10. Smoke the published images and Helm repo from a clean directory:

- Compose: copy `.env.example` to `.env`, fill in the secrets, run
  `docker compose pull && docker compose up -d`, and check that
  `curl localhost:8080/api/health` reports `"version": "X.Y.Z"`.
- Helm: run `helm repo update couchbase-traces` and
  `helm pull couchbase-traces/couchbase-traces --version X.Y.Z`.
- Docs: after the merge, Vercel deploys `main`. Check that
  `https://www.couchbase-traces.com/docs/` lists `X.Y` in the version menu and
  that `curl -fsS https://www.couchbase-traces.com/openapi/X.Y/openapi.yaml`
  succeeds.

## Recovering from a failed release

| Failure                                      | Recovery                                                                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make version` reports a location mismatch   | Nothing was written. Fix the pattern in `version-locations.mjs` or the file, then re-run                                                                       |
| An image build fails                         | Nothing was pushed. Fix and re-run `make release-images`                                                                                                       |
| A push fails partway                         | The script names the images already pushed. Re-run; it pushes the same tags again                                                                              |
| `make release-helm` fails before push        | `gh-pages` is untouched (work happens in a temp worktree). Fix and re-run `make release-helm VERSION=X.Y.Z`                                                    |
| A bad image or chart was pushed              | Do not move `X.Y.Z`. Release `X.Y.(Z+1)` with the fix; `X.Y`, `X`, `latest`, and the newest chart move to it                                                   |
| `make docs-version` fails                    | Docs files may be partly written. Run `git checkout docs && git clean -fd docs/openapi docs/versioned_docs docs/versioned_sidebars`, fix the cause, and re-run |
| A docs page is wrong after release           | Edit it in `docs/versioned_docs/version-X.Y/` (errata) and in `docs/content/` if it still applies; Vercel redeploys on merge                                   |
| The tag points at the wrong commit, unpushed | `git tag -d vX.Y.Z` and tag again                                                                                                                              |
