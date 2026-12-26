#!/usr/bin/env bash
# Everything a change must pass before it can be merged or deployed.
set -euo pipefail

source .buildkite/steps/node-setup.sh

echo "+++ Lint and format"
pnpm check

echo "+++ Types"
pnpm typecheck

echo "+++ Tests"
# The CircleCI `test` job runs the suite through Smarter Testing and sets
# SKIP_TESTS=1, so the shared gate does not run them a second time. Buildkite
# leaves it unset and still runs them.
if [ "${SKIP_TESTS:-0}" = "1" ]; then
  echo "SKIP_TESTS=1: tests run in the CircleCI test job"
else
  pnpm test
fi

echo "+++ Build"
pnpm build

echo "+++ Migration files match the schema"
# Shared with the Nx target of the same name, so the check cannot drift between them.
bash packages/db/check-migrations.sh
