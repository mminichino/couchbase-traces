#!/usr/bin/env bash
# Creates the untracked root `.env` from `.env.example` when it is missing, and
# replaces every CHANGE_ME_* value with a random secret. It never overwrites an
# existing `.env`, so a developer's own values survive.
#
# Called by `make` (through the `.env` rule in the Makefile), by
# scripts/dev-env.sh (`yarn dev`, `make dev`), and by CI jobs that run Docker
# Compose.
#
# Usage: scripts/dev-env-init.sh [--force]
#   --force  replace an existing `.env` (asks nothing; use deliberately)
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
SRC="$ROOT/.env.example"
DEST="$ROOT/.env"

force=0
[ "${1:-}" = "--force" ] && force=1

if [ -f "$DEST" ] && [ "$force" -eq 0 ]; then
  exit 0
fi
if [ ! -f "$SRC" ]; then
  echo "dev-env-init: $SRC is missing" >&2
  exit 1
fi

# Hex of $1 random bytes. openssl first; node covers machines without it.
random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes($1).toString('hex'))"
  else
    echo "dev-env-init: needs openssl or node to generate secrets" >&2
    return 1
  fi
}

tmp=$(mktemp "$ROOT/.env.XXXXXX")
trap 'rm -f "$tmp"' EXIT

while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    '#'*|'') printf '%s\n' "$line" ;;
    *=CHANGE_ME*)
      key=${line%%=*}
      # The master key is a 32-byte key in hex; the rest need only be long
      # enough for the 32-character token minimum.
      case "$key" in
        CBT_MASTER_KEY) value=$(random_hex 32) ;;
        *) value=$(random_hex 24) ;;
      esac
      printf '%s=%s\n' "$key" "$value"
      ;;
    *) printf '%s\n' "$line" ;;
  esac
done <"$SRC" >"$tmp"

chmod 600 "$tmp"
mv "$tmp" "$DEST"
trap - EXIT
echo "dev-env-init: wrote $(basename "$DEST") with generated secrets" >&2
