#!/usr/bin/env bash
# Fails if the committed OpenAPI specs differ from what their sources generate:
# packages/api/openapi.json (in-app) and docs/openapi/next/openapi.yaml (the
# documentation site's "Next" copy). Runs outside nx on purpose: `ci:lint` lists
# both in its `outputs`, so a cache hit restores the specs rather than
# regenerating them, and `nx affected` skips the api on PRs that don't touch it.
set -euo pipefail

cd "$(dirname "$0")/../.."

SPECS=(packages/api/openapi.json docs/openapi/next/openapi.yaml)

# `swaggerOptions.apis` is a cwd-relative glob; from the repo root it matches
# nothing and emits an empty spec.
yarn workspace @couchbase-traces/api docgen

# A spec that was never committed has no diff to compare against.
for spec in "${SPECS[@]}"; do
  if ! git ls-files --error-unmatch -- "$spec" > /dev/null 2>&1; then
    echo "::error::$spec is not tracked. Run \`git add $spec\`."
    exit 1
  fi
done

# Against the index, not HEAD, so staging the regenerated spec counts as fixed.
if git --no-pager diff --quiet -- "${SPECS[@]}"; then
  echo "${SPECS[*]} are in sync with their sources"
  exit 0
fi

diff_output=$(git --no-pager diff -- "${SPECS[@]}")
diff_lines=$(printf '%s\n' "$diff_output" | wc -l | tr -d ' ')
head -n 80 <<< "$diff_output"
if [ "$diff_lines" -gt 80 ]; then
  echo
  echo "  ... diff truncated, $diff_lines lines total"
fi
echo
echo "::error::the OpenAPI specs are out of date with their sources"
echo "They do not match what the JSDoc in"
echo "packages/api/src/routers/external-api/ and \`swaggerOptions\` in"
echo "packages/api/src/utils/swagger.ts generate. They have just been regenerated"
echo "in your working tree, so all that is left is to stage them:"
echo
echo "    git add ${SPECS[*]}"
exit 1
