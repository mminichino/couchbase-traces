#!/usr/bin/env bash
# Starts the reporter image under the restricted container profile that
# the deployment guide recommends, waits for /ready, then renders a PDF in the same
# container. Fails if Chromium cannot start its own sandbox under the profile.
#
#   scripts/ci/check-reporter-sandbox.sh [<image>]
#
# Environment:
#   CBT_REPORTER_SANDBOX_APPARMOR  1 forces and 0 skips the AppArmor profile.
#                                  Unset: used when the host has AppArmor.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
IMAGE=${1:-couchbase-traces-reporter-check:pr}
SECCOMP="$ROOT/packages/reporter/security/seccomp.json"
APPARMOR_FILE="$ROOT/packages/reporter/security/apparmor-cbt-reporter"
APPARMOR_NAME=cbt-reporter
SUFFIX=$$
NET=cbt-sandbox-net-$SUFFIX
API=cbt-sandbox-api-$SUFFIX
REPORTER=cbt-sandbox-reporter-$SUFFIX
READY_TIMEOUT_S=60

log() { printf '[reporter-sandbox] %s\n' "$*"; }

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    docker logs "$REPORTER" >&2 2>&1 || true
  fi
  docker rm -f "$REPORTER" "$API" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  log "building $IMAGE"
  docker build -f "$ROOT/packages/reporter/Dockerfile" --target prod -t "$IMAGE" "$ROOT"
fi

use_apparmor=0
case "${CBT_REPORTER_SANDBOX_APPARMOR:-auto}" in
  1) use_apparmor=1 ;;
  0) use_apparmor=0 ;;
  *)
    if [ "$(uname -s)" = Linux ] && command -v apparmor_parser >/dev/null 2>&1 &&
      [ -d /sys/kernel/security/apparmor ]; then
      use_apparmor=1
    fi
    ;;
esac

security_opts=(
  --security-opt "seccomp=$SECCOMP"
  --security-opt no-new-privileges
)
if [ "$use_apparmor" = 1 ]; then
  log "loading AppArmor profile $APPARMOR_NAME"
  sudo apparmor_parser -r -W "$APPARMOR_FILE"
  security_opts+=(--security-opt "apparmor=$APPARMOR_NAME")
else
  log "AppArmor not available here; running with seccomp only"
fi

docker network create "$NET" >/dev/null

# The reporter's /ready also asks the API for /health, so a stub plays the API.
# The reporter image already has Node, so it doubles as the stub.
docker run -d --name "$API" --network "$NET" --entrypoint node "$IMAGE" -e "
  require('node:http').createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200); res.end('OK'); return; }
    res.writeHead(204); res.end();
  }).listen(8000);
" >/dev/null

log "starting the reporter under seccomp, no-new-privileges, cap-drop ALL, read-only root"
docker run -d --name "$REPORTER" --network "$NET" \
  "${security_opts[@]}" \
  --cap-drop ALL \
  --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m \
  --shm-size 256m \
  -e HOME=/tmp \
  -e CBT_REPORTER_TOKEN=0123456789abcdef0123456789abcdef \
  -e "CBT_REPORTER_API_URL=http://$API:8000" \
  "$IMAGE" >/dev/null

probe='fetch("http://127.0.0.1:4340/ready").then(async r => { const b = await r.json(); console.log(JSON.stringify(b)); process.exit(r.ok && b.browser === true ? 0 : 1); }).catch(() => process.exit(1))'

log "waiting up to ${READY_TIMEOUT_S}s for /ready"
ready=0
deadline=$((SECONDS + READY_TIMEOUT_S))
while [ "$SECONDS" -lt "$deadline" ]; do
  if [ "$(docker inspect -f '{{ .State.Running }}' "$REPORTER")" != true ]; then
    break
  fi
  if docker exec "$REPORTER" node -e "$probe" 2>/dev/null; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" != 1 ]; then
  echo "reporter did not report /ready under the sandbox profile" >&2
  exit 1
fi

log "rendering a PDF in the same container"
docker exec "$REPORTER" node -e '
  const { chromium } = require("playwright-core");
  const { buildChromiumLaunchArgs } = require("./packages/reporter/dist/browserPool");
  (async () => {
    const browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      args: buildChromiumLaunchArgs(),
    });
    const page = await browser.newPage();
    await page.setContent("<h1>sandbox fixture</h1><p>rendered under seccomp</p>");
    const pdf = await page.pdf({ format: "A4" });
    await browser.close();
    if (pdf.subarray(0, 5).toString() !== "%PDF-" || pdf.length < 1000) {
      throw new Error("unexpected PDF output, " + pdf.length + " bytes");
    }
    console.log("pdf ok, " + pdf.length + " bytes");
  })().catch(e => { console.error(e); process.exit(1); });
'

log "ok"
