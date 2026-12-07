#!/usr/bin/env bash
# Validates charts/couchbase-traces: lock-step Chart.yaml version/appVersion,
# strict `helm lint` across value profiles, `helm template` default image tags
# and configuration modes, and `helm package` + `helm repo index`.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

CHART_DIR="charts/couchbase-traces"

fail() {
  echo "check-helm-chart: $*" >&2
  exit 1
}

command -v helm >/dev/null 2>&1 || fail "helm CLI is not on PATH"

# The reporter is enabled by default and needs a shared token, so every render
# below that does not set auth.existingSecret passes one inline.
REPORTER_TOKEN="0123456789abcdef0123456789abcdef0123456789abcdef"

ROOT_VERSION=$(node -p "require('./package.json').version")
CHART_VERSION=$(awk -F': ' '/^version:/ {print $2; exit}' "${CHART_DIR}/Chart.yaml")
CHART_APP_VERSION=$(sed -n "s/^appVersion:[[:space:]]*['\"]\\([^'\"]*\\)['\"].*/\\1/p" "${CHART_DIR}/Chart.yaml" | head -n 1)

[[ "$CHART_VERSION" == "$ROOT_VERSION" ]] ||
  fail "Chart.yaml version (${CHART_VERSION}) != package.json version (${ROOT_VERSION})"
[[ "$CHART_APP_VERSION" == "$ROOT_VERSION" ]] ||
  fail "Chart.yaml appVersion (${CHART_APP_VERSION}) != package.json version (${ROOT_VERSION})"

echo "check-helm-chart: helm lint --strict (default values)"
helm lint --strict "$CHART_DIR" --set auth.reporterToken="$REPORTER_TOKEN" >/dev/null

echo "check-helm-chart: helm lint --strict (self-managed + setup + ingress + TLS CA)"
helm lint --strict "$CHART_DIR" \
  --set couchbase.connectionString="couchbases://cb-cluster.couchbase.svc" \
  --set couchbase.tls.caSecretName="cb-ca-cert" \
  --set auth.existingSecret="cbt-secrets" \
  --set auth.monitorUser="cbt_monitor" \
  --set setup.enabled=true \
  --set setup.createBucket=true \
  --set setup.createUsers=true \
  --set ingress.enabled=true >/dev/null

echo "check-helm-chart: helm lint --strict (Capella + standalone collector)"
helm lint --strict "$CHART_DIR" \
  --set couchbase.connectionString="couchbases://cb.example.cloud.couchbase.com" \
  --set auth.existingSecret="cbt-capella-secrets" \
  --set otelCollector.mode="standalone" \
  --set setup.enabled=true >/dev/null

echo "check-helm-chart: verifying default image tags equal ${ROOT_VERSION}"
RENDERED=$(helm template cbt "$CHART_DIR" --set auth.reporterToken="$REPORTER_TOKEN")
for repo in \
  "ghcr.io/mminichino/couchbase-traces" \
  "ghcr.io/mminichino/couchbase-traces-ingest" \
  "ghcr.io/mminichino/couchbase-traces-reporter" \
  "ghcr.io/mminichino/couchbase-traces-otel-collector"; do
  grep -Fq "image: \"${repo}:${ROOT_VERSION}\"" <<<"$RENDERED" ||
    fail "missing expected image ${repo}:${ROOT_VERSION} in rendered manifests"
done

RENDERED_SETUP=$(helm template cbt "$CHART_DIR" --set setup.enabled=true --set auth.existingSecret=cbt-secrets)
grep -Fq "kind: Job" <<<"$RENDERED_SETUP" ||
  fail "setup.enabled=true did not render a Job"
if grep -Fq "kind: Secret" <<<"$RENDERED_SETUP"; then
  fail "auth.existingSecret should suppress chart-managed Secret creation"
fi

echo "check-helm-chart: reporter token validation (M7)"
# Failing case: reporter enabled (default), no token, no existing Secret.
if ERR=$(helm template cbt "$CHART_DIR" 2>&1 >/dev/null); then
  fail "helm template succeeded with reporter.enabled=true and no reporter token or existing Secret"
fi
grep -Fq "auth.reporterToken" <<<"$ERR" ||
  fail "reporter token failure did not mention auth.reporterToken: ${ERR}"
# Passing cases: inline token, existing Secret, reporter disabled.
helm template cbt "$CHART_DIR" --set auth.reporterToken="$REPORTER_TOKEN" >/dev/null ||
  fail "helm template failed with an inline reporter token"
helm template cbt "$CHART_DIR" --set auth.existingSecret=cbt-secrets >/dev/null ||
  fail "helm template failed with auth.existingSecret"
helm template cbt "$CHART_DIR" --set reporter.enabled=false >/dev/null ||
  fail "helm template failed with reporter.enabled=false"
# A too-short inline token must still be rejected.
if helm template cbt "$CHART_DIR" --set auth.reporterToken=short >/dev/null 2>&1; then
  fail "helm template accepted a reporter token shorter than 32 characters"
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
helm package "$CHART_DIR" --destination "$TMP_DIR" >/dev/null
[[ -f "${TMP_DIR}/couchbase-traces-${ROOT_VERSION}.tgz" ]] ||
  fail "helm package did not produce couchbase-traces-${ROOT_VERSION}.tgz"
helm repo index "$TMP_DIR" --url "https://mminichino.github.io/couchbase-traces"
grep -Fq "https://mminichino.github.io/couchbase-traces/couchbase-traces-${ROOT_VERSION}.tgz" "${TMP_DIR}/index.yaml" ||
  fail "index.yaml missing expected chart URL"

echo "check-helm-chart: ok (version ${ROOT_VERSION})"
