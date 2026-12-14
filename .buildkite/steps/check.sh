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
# Generating again must change nothing: if it does, the schema was edited without its
# migration being committed.
before="$(mktemp -d)"
cp -R packages/db/migrations/. "$before"
pnpm db:generate
if ! diff -r "$before" packages/db/migrations; then
  echo "The schema has changes with no migration. Run pnpm db:generate and commit the result."
  exit 1
fi
