#!/usr/bin/env bash
# Packages charts/couchbase-traces and publishes couchbase-traces-<version>.tgz
# plus a merged index.yaml to the gh-pages branch, preserving all previously
# published chart versions. Run only on explicit maintainer instruction.
#
#   scripts/release/release-helm.sh <version> \
#     [--repo-url https://mminichino.github.io/couchbase-traces] \
#     [--remote origin] [--branch gh-pages] [--chart-dir charts/couchbase-traces] \
#     [--seed] [--force] [--dry-run]
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$REPO_ROOT"

REPO_URL="https://mminichino.github.io/couchbase-traces"
REMOTE="origin"
BRANCH="gh-pages"
CHART_DIR="charts/couchbase-traces"
VERSION=""
SEED=0
FORCE=0
DRY_RUN=0

usage() {
  sed -n '6,9p' "$0" >&2
  exit 2
}

fail() {
  echo "release-helm: $*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case $1 in
    --repo-url) REPO_URL=${2:?}; shift ;;
    --remote) REMOTE=${2:?}; shift ;;
    --branch) BRANCH=${2:?}; shift ;;
    --chart-dir) CHART_DIR=${2:?}; shift ;;
    --seed) SEED=1 ;;
    --force) FORCE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -*) usage ;;
    *) [[ -z $VERSION ]] || usage; VERSION=$1 ;;
  esac
  shift
done
[[ -n $VERSION ]] || usage

REPO_URL="${REPO_URL%/}"

node --input-type=module -e "
  import { parseSemver, VersionInputError } from './scripts/release/semver.mjs';
  try {
    parseSemver(process.argv[1]);
  } catch (e) {
    console.error(e.message);
    process.exit(e instanceof VersionInputError ? 2 : 1);
  }
" "$VERSION"

command -v helm >/dev/null 2>&1 || fail "helm CLI is not on PATH"
[[ -f "${CHART_DIR}/Chart.yaml" ]] || fail "missing ${CHART_DIR}/Chart.yaml"

node scripts/release/set-version.mjs "$VERSION" --check >/dev/null ||
  fail "version locations are not all ${VERSION}; run make version VERSION=${VERSION}"

if [[ $DRY_RUN == 0 ]]; then
  [[ -z $(git status --porcelain) ]] || fail "working tree is not clean"
  git fetch -q "$REMOTE" main
  if [[ $SEED == 0 ]]; then
    tag_sha=$(git rev-parse -q --verify "refs/tags/v${VERSION}^{commit}") ||
      fail "tag v${VERSION} does not exist (pass --seed only when seeding an already-released version)"
    [[ $(git rev-parse HEAD) == "$tag_sha" ]] || fail "HEAD is not v${VERSION}"
  fi
  git merge-base --is-ancestor HEAD "${REMOTE}/main" ||
    fail "HEAD is not an ancestor of ${REMOTE}/main"
fi

TMP_DIR=$(mktemp -d)
PKG_DIR="${TMP_DIR}/pkg"
WT_DIR="${TMP_DIR}/gh-pages"
mkdir -p "$PKG_DIR"

cleanup() {
  if [[ -d "$WT_DIR" ]]; then
    git worktree remove --force "$WT_DIR" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

# The reporter is on by default and requires a token (or an existing Secret).
helm lint --strict "$CHART_DIR" --set auth.reporterToken="$(printf '%032d' 0)" >/dev/null
helm package "$CHART_DIR" --destination "$PKG_DIR" >/dev/null

ARCHIVE_NAME="couchbase-traces-${VERSION}.tgz"
ARCHIVE_PATH="${PKG_DIR}/${ARCHIVE_NAME}"
[[ -f "$ARCHIVE_PATH" ]] || fail "expected packaged archive ${ARCHIVE_PATH}"

REMOTE_BRANCH_EXISTS=0
if git ls-remote --exit-code --heads "$REMOTE" "$BRANCH" >/dev/null 2>&1; then
  REMOTE_BRANCH_EXISTS=1
  git fetch -q "$REMOTE" "refs/heads/${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}"
fi

if [[ $REMOTE_BRANCH_EXISTS == 1 ]]; then
  git worktree add -q --detach "$WT_DIR" "refs/remotes/${REMOTE}/${BRANCH}"
  if [[ -f "${WT_DIR}/${ARCHIVE_NAME}" && $FORCE == 0 ]]; then
    fail "${ARCHIVE_NAME} already exists on ${REMOTE}/${BRANCH}; refusing to overwrite without --force"
  fi
  if [[ -f "${WT_DIR}/index.yaml" ]]; then
    helm repo index "$PKG_DIR" --url "$REPO_URL" --merge "${WT_DIR}/index.yaml"
  else
    helm repo index "$PKG_DIR" --url "$REPO_URL"
  fi
else
  helm repo index "$PKG_DIR" --url "$REPO_URL"
fi

grep -Fq "${REPO_URL}/${ARCHIVE_NAME}" "${PKG_DIR}/index.yaml" ||
  fail "generated index.yaml does not contain ${REPO_URL}/${ARCHIVE_NAME}"

if [[ $DRY_RUN == 1 ]]; then
  echo "would publish ${ARCHIVE_NAME} and index.yaml to ${REMOTE}/${BRANCH} (${REPO_URL})"
  exit 0
fi

if [[ $REMOTE_BRANCH_EXISTS == 0 ]]; then
  git worktree add -q --detach "$WT_DIR"
  git -C "$WT_DIR" checkout -q --orphan "$BRANCH"
  git -C "$WT_DIR" rm -rf --quiet --ignore-unmatch .
  git -C "$WT_DIR" clean -fdxq
fi

cp "$ARCHIVE_PATH" "${WT_DIR}/${ARCHIVE_NAME}"
cp "${PKG_DIR}/index.yaml" "${WT_DIR}/index.yaml"
: > "${WT_DIR}/.nojekyll"

if [[ ! -f "${WT_DIR}/README.md" ]]; then
  cat > "${WT_DIR}/README.md" <<EOF
# Couchbase Traces Helm Chart Repository

This branch backs the GitHub Pages Helm repository for Couchbase Traces.

\`\`\`bash
helm repo add couchbase-traces ${REPO_URL}
helm repo update
helm search repo couchbase-traces/couchbase-traces --versions
\`\`\`
EOF
fi

git -C "$WT_DIR" add -f .nojekyll README.md index.yaml "$ARCHIVE_NAME"
if git -C "$WT_DIR" diff --cached --quiet; then
  echo "release-helm: ${REMOTE}/${BRANCH} already up to date for ${VERSION}"
  exit 0
fi

GIT_AUTHOR_NAME_FALLBACK=$(git config user.name || echo "Couchbase Traces Release")
GIT_AUTHOR_EMAIL_FALLBACK=$(git config user.email || echo "noreply@github.com")
git -C "$WT_DIR" \
  -c "user.name=${GIT_AUTHOR_NAME_FALLBACK}" \
  -c "user.email=${GIT_AUTHOR_EMAIL_FALLBACK}" \
  commit -q -m "Publish couchbase-traces Helm chart ${VERSION}"

git -C "$WT_DIR" push -q "$REMOTE" "HEAD:refs/heads/${BRANCH}"
echo "published ${ARCHIVE_NAME} and index.yaml to ${REMOTE}/${BRANCH} (${REPO_URL})"
