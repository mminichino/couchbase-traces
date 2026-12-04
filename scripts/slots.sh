#!/bin/sh
# ---------------------------------------------------------------------------
# Slot and port allocation for worktree-isolated stacks
# ---------------------------------------------------------------------------
# The only place that turns a worktree into port numbers. dev-env.sh,
# test-e2e.sh, the Makefile, and tools run through with-slots.sh all use it,
# so they always agree.
#
# Sourcing this file only defines functions, and the functions only set and
# export variables. Nothing is written, deleted, started, or printed (apart
# from a warning on stderr for a bad CBT_SLOT_FROM), so it is safe to use while
# a dev stack is running.
#
#   . scripts/slots.sh && cbt_dev_ports    # dev stack (yarn dev)
#   . scripts/slots.sh && cbt_ci_ports     # integration tests (make dev-int)
#   . scripts/slots.sh && cbt_e2e_ports    # E2E tests (make e2e)
#
# Each function takes an optional directory inside the worktree (default: the
# current directory).
#
# The slot (0-99) is the cksum of the worktree's folder name, mod 100, and each
# service's port is its base plus the slot. Override the slot per stack with
# CBT_DEV_SLOT, CBT_CI_SLOT, or CBT_E2E_SLOT, e.g. `CBT_DEV_SLOT=5 yarn dev`.
#
# If your worktrees share a folder name (a/couchbase-traces, b/couchbase-traces), set
# CBT_SLOT_FROM=path, e.g. in your shell profile, to hash the worktree's full
# path instead. The default, CBT_SLOT_FROM=name, keeps existing slots and the
# .volumes/*_<slot> data folders that go with them.
#
# The ranges stay clear of each other, of the default dev ports (4317-4320,
# 8000, 8080, 8123, 8888, 9000, 13133, 14318, 27017), and of the OS ephemeral
# range (32768+ on Linux, 49152+ on macOS).
# ---------------------------------------------------------------------------

# Slot of the worktree containing $1 (default: the current directory).
_cbt_default_slot() {
  _cbt_dir="${1:-.}"
  _cbt_root="$(git -C "$_cbt_dir" rev-parse --show-toplevel 2>/dev/null ||
    (cd "$_cbt_dir" && pwd))"
  case "${CBT_SLOT_FROM:-name}" in
    path) _cbt_key="$(cd "$_cbt_root" && pwd -P)" ;;
    name) _cbt_key="$(basename "$_cbt_root")" ;;
    *)
      echo "slots.sh: CBT_SLOT_FROM must be 'name' or 'path', got '$CBT_SLOT_FROM'; using 'name'" >&2
      _cbt_key="$(basename "$_cbt_root")"
      ;;
  esac
  printf '%s' "$_cbt_key" | cksum | awk '{print $1 % 100}'
}

# Dev stack (yarn dev): 30100-31199, plus Couchbase/ingest above that.
cbt_dev_ports() {
  CBT_DEV_SLOT="${CBT_DEV_SLOT:-$(_cbt_default_slot "$1")}"
  CBT_API_PORT=$((30100 + CBT_DEV_SLOT))
  CBT_APP_PORT=$((30200 + CBT_DEV_SLOT))
  CBT_OPAMP_PORT=$((30300 + CBT_DEV_SLOT))
  # cbt-eval's eval store (packages/cbt-eval); nothing else uses them.
  CBT_DEV_CH_HTTP_PORT=$((30500 + CBT_DEV_SLOT))
  CBT_DEV_CH_NATIVE_PORT=$((30600 + CBT_DEV_SLOT))
  CBT_DEV_OTEL_HEALTH_PORT=$((30700 + CBT_DEV_SLOT))
  CBT_DEV_OTEL_GRPC_PORT=$((30800 + CBT_DEV_SLOT))
  CBT_DEV_OTEL_HTTP_PORT=$((30900 + CBT_DEV_SLOT))
  CBT_DEV_OTEL_METRICS_PORT=$((31000 + CBT_DEV_SLOT))
  CBT_DEV_OTEL_JSON_HTTP_PORT=$((31100 + CBT_DEV_SLOT))
  CBT_DEV_INGEST_PORT=$((31200 + CBT_DEV_SLOT))
  # Host ports for the compose Couchbase (avoid bare 8091/11210 collisions).
  CBT_DEV_CB_MGMT_PORT=$((18091 + CBT_DEV_SLOT))
  CBT_DEV_CB_PORT_8092=$((18092 + CBT_DEV_SLOT))
  CBT_DEV_CB_PORT_8093=$((18093 + CBT_DEV_SLOT))
  CBT_DEV_CB_PORT_8094=$((18094 + CBT_DEV_SLOT))
  CBT_DEV_CB_PORT_8095=$((18095 + CBT_DEV_SLOT))
  CBT_DEV_CB_PORT_8096=$((18096 + CBT_DEV_SLOT))
  CBT_DEV_CB_PORT_8097=$((18097 + CBT_DEV_SLOT))
  CBT_DEV_CB_KV_PORT=$((19010 + CBT_DEV_SLOT))
  CBT_DEV_PROJECT="cbt-dev-${CBT_DEV_SLOT}"
  export CBT_DEV_SLOT CBT_API_PORT CBT_APP_PORT CBT_OPAMP_PORT \
    CBT_DEV_CH_HTTP_PORT CBT_DEV_CH_NATIVE_PORT \
    CBT_DEV_OTEL_HEALTH_PORT CBT_DEV_OTEL_GRPC_PORT CBT_DEV_OTEL_HTTP_PORT \
    CBT_DEV_OTEL_METRICS_PORT CBT_DEV_OTEL_JSON_HTTP_PORT \
    CBT_DEV_INGEST_PORT CBT_DEV_CB_MGMT_PORT CBT_DEV_CB_PORT_8092 \
    CBT_DEV_CB_PORT_8093 CBT_DEV_CB_PORT_8094 CBT_DEV_CB_PORT_8095 \
    CBT_DEV_CB_PORT_8096 CBT_DEV_CB_PORT_8097 CBT_DEV_CB_KV_PORT \
    CBT_DEV_PROJECT
}

# Integration tests (make dev-int): API 19000+, OpAMP 14320+. CBT_CI_CH_PORT
# (18123+) is a legacy port variable that only the Makefile banner prints.
cbt_ci_ports() {
  CBT_CI_SLOT="${CBT_CI_SLOT:-$(_cbt_default_slot "$1")}"
  CBT_CI_CH_PORT=$((18123 + CBT_CI_SLOT))
  CBT_CI_API_PORT=$((19000 + CBT_CI_SLOT))
  CBT_CI_OPAMP_PORT=$((14320 + CBT_CI_SLOT))
  CBT_CI_PROJECT="int-${CBT_CI_SLOT}"
  export CBT_CI_SLOT CBT_CI_CH_PORT CBT_CI_API_PORT \
    CBT_CI_OPAMP_PORT CBT_CI_PROJECT
}

# E2E tests (make e2e): 20320-21399, plus the Playwright report server at
# 9323+. Ports that are already set are kept, because CI pins them in
# .github/actions/e2e-setup.
cbt_e2e_ports() {
  CBT_E2E_SLOT="${CBT_E2E_SLOT:-$(_cbt_default_slot "$1")}"
  CBT_E2E_OPAMP_PORT="${CBT_E2E_OPAMP_PORT:-$((20320 + CBT_E2E_SLOT))}"
  CBT_E2E_CH_PORT="${CBT_E2E_CH_PORT:-$((20500 + CBT_E2E_SLOT))}"
  CBT_E2E_CH_NATIVE_PORT="${CBT_E2E_CH_NATIVE_PORT:-$((20600 + CBT_E2E_SLOT))}"
  CBT_E2E_API_PORT="${CBT_E2E_API_PORT:-$((21000 + CBT_E2E_SLOT))}"
  CBT_E2E_APP_LOCAL_PORT="${CBT_E2E_APP_LOCAL_PORT:-$((21200 + CBT_E2E_SLOT))}"
  CBT_E2E_APP_PORT="${CBT_E2E_APP_PORT:-$((21300 + CBT_E2E_SLOT))}"
  CBT_E2E_REPORT_PORT=$((9323 + CBT_E2E_SLOT))
  # Couchbase host ports (avoid colliding with a local couchbase-dev on 18091).
  CBT_E2E_CB_MGMT_PORT="${CBT_E2E_CB_MGMT_PORT:-$((28091 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_VIEW_PORT="${CBT_E2E_CB_VIEW_PORT:-$((28191 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_QUERY_PORT="${CBT_E2E_CB_QUERY_PORT:-$((28291 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_FTS_PORT="${CBT_E2E_CB_FTS_PORT:-$((28391 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_ANALYTICS_PORT="${CBT_E2E_CB_ANALYTICS_PORT:-$((28491 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_EVENTING_PORT="${CBT_E2E_CB_EVENTING_PORT:-$((28591 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_BACKUP_PORT="${CBT_E2E_CB_BACKUP_PORT:-$((28691 + CBT_E2E_SLOT))}"
  CBT_E2E_CB_KV_PORT="${CBT_E2E_CB_KV_PORT:-$((28791 + CBT_E2E_SLOT))}"
  E2E_PROJECT="e2e-${CBT_E2E_SLOT}"
  export CBT_E2E_SLOT CBT_E2E_OPAMP_PORT CBT_E2E_CH_PORT \
    CBT_E2E_CH_NATIVE_PORT CBT_E2E_API_PORT \
    CBT_E2E_APP_LOCAL_PORT CBT_E2E_APP_PORT CBT_E2E_REPORT_PORT \
    CBT_E2E_CB_MGMT_PORT CBT_E2E_CB_VIEW_PORT CBT_E2E_CB_QUERY_PORT \
    CBT_E2E_CB_FTS_PORT CBT_E2E_CB_ANALYTICS_PORT CBT_E2E_CB_EVENTING_PORT \
    CBT_E2E_CB_BACKUP_PORT CBT_E2E_CB_KV_PORT E2E_PROJECT
}
