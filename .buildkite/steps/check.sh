#!/usr/bin/env bash
# Everything a change must pass before it can be merged or deployed.
set -euo pipefail

source .buildkite/steps/node-setup.sh

echo "+++ Lint and format"
pnpm check

echo "+++ Types"
pnpm typecheck

echo "+++ Tests"
pnpm test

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
