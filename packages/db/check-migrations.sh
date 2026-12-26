#!/usr/bin/env bash
# Fails when the database schema has changes that no committed migration describes.
#
# Runs from any directory: it works out the repository root from its own path, so
# Nx (which runs it from packages/db) and the shared CI gate (which runs it from
# the root) get the same behaviour.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

# Generating again must change nothing: if it does, the schema was edited without
# its migration being committed.
before="$(mktemp -d)"
trap 'rm -rf "$before"' EXIT
cp -R packages/db/migrations/. "$before"
pnpm db:generate
if ! diff -r "$before" packages/db/migrations; then
  echo "The schema has changes with no migration. Run pnpm db:generate and commit the result."
  exit 1
fi
