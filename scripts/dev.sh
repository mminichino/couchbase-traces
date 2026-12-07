#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# `yarn dev` / `make dev`: build common-utils, start the compose dev stack
# (Couchbase, couchbase-init, ingest, collector), then run the API and UI on
# the host. Tears the compose stack down on exit.
#
# Fails fast, with a non-zero exit, when the stack cannot start. In particular
# when the one-shot `couchbase-init` container fails: ingest depends on it with
# `service_completed_successfully`, so `compose up` returns non-zero, and its
# exit code is checked explicitly as well. Ctrl-C of the running app is a normal
# stop and exits 0 unless teardown itself fails.
# ---------------------------------------------------------------------------
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# shellcheck source=./dev-env.sh
. ./scripts/dev-env.sh

compose() {
  dotenvx run --convention=nextjs -- \
    docker compose -p "$CBT_DEV_PROJECT" -f docker-compose.dev.yml "$@"
}

teardown() {
  compose down
}

yarn build:common-utils || exit $?

if ! compose up -d --build; then
  echo "dev: docker compose up failed; see the logs above" >&2
  compose logs --no-color couchbase-init >&2 || true
  teardown || true
  exit 1
fi

# Belt and braces: a compose version that lets dependents start anyway must not
# hide a failed init.
# Query the engine directly: `compose ps` goes through dotenvx, which prints an
# "injecting env" banner on stdout.
init_id=$(docker ps -aq \
  --filter "label=com.docker.compose.project=${CBT_DEV_PROJECT}" \
  --filter "label=com.docker.compose.service=couchbase-init" | head -n 1)
if [ -z "$init_id" ]; then
  echo "dev: couchbase-init container not found" >&2
  teardown || true
  exit 1
fi
init_exit=$(docker inspect -f '{{.State.ExitCode}}' "$init_id" 2>/dev/null)
if [ "$init_exit" != "0" ]; then
  echo "dev: couchbase-init exited with code ${init_exit:-unknown}" >&2
  compose logs --no-color couchbase-init >&2 || true
  teardown || true
  exit 1
fi

yarn app:dev
teardown
