#!/usr/bin/env bash
# Deploys an existing commit of this repository to production. Used by the
# CircleCI deploy pipeline (.circleci/deploy.yml, promote a version) and the
# rollback pipeline (.circleci/rollback.yml, return to a version).
#
# TARGET_VERSION names the commit (the short git SHA that deploy markers use).
# With --with-migrations the commit's migrations are applied first (promote);
# without it the database is left alone (rollback: roll back code, never
# migrations — a migration that cannot serve the older code needs a forward
# fix, not a rollback).
#
# The build/deploy/health-check logic mirrors .buildkite/steps/deploy.sh. If
# that script changes, change this one to match.
set -euo pipefail

with_migrations="false"
if [ "${1:-}" = "--with-migrations" ]; then
  with_migrations="true"
fi

required="TARGET_VERSION CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APP_BASE_URL"
if [ "$with_migrations" = "true" ]; then
  required="$required DATABASE_MIGRATE_URL"
fi
for name in $required; do
  if [ -z "${!name:-}" ]; then
    echo "$name is not set."
    exit 1
  fi
done

# Take the secrets out of the environment, so that installing and building,
# which run other people's code, cannot read them.
migrate_url="${DATABASE_MIGRATE_URL:-}"
cloudflare_token="$CLOUDFLARE_API_TOKEN"
cloudflare_account="$CLOUDFLARE_ACCOUNT_ID"
unset DATABASE_MIGRATE_URL CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID

echo "+++ Check out $TARGET_VERSION into a worktree"
# The scripts run from the pipeline's own revision (this file), but the code
# that is built and deployed is the target commit's. A worktree keeps the two
# apart. Fetch in case the target is not reachable from the branch checkout.
if ! git rev-parse --verify --quiet "$TARGET_VERSION^{commit}" > /dev/null; then
  git fetch --prune origin '+refs/heads/*:refs/remotes/origin/*' '+refs/tags/*:refs/tags/*'
fi
git rev-parse --verify "$TARGET_VERSION^{commit}" > /dev/null
repo_dir="$(pwd)"
workdir="$(mktemp -d)"
trap 'cd /; git -C "$repo_dir" worktree remove --force "$workdir" 2>/dev/null || rm -rf "$workdir"' EXIT
git worktree add "$workdir" "$TARGET_VERSION"
cd "$workdir"

source .buildkite/steps/node-setup.sh

if [ "$with_migrations" = "true" ]; then
  # Schema first, code second: same order as the push deploy.
  echo "+++ Apply database migrations"
  DATABASE_URL="$migrate_url" pnpm db:migrate
else
  echo "--- Skipping migrations (rollback rolls back code, not schema)"
fi

echo "+++ Build"
pnpm build

echo "+++ Deploy the Worker"
deploy_output="$(mktemp)"
CLOUDFLARE_API_TOKEN="$cloudflare_token" CLOUDFLARE_ACCOUNT_ID="$cloudflare_account" \
  WRANGLER_OUTPUT_FILE_PATH="$deploy_output" \
  pnpm --filter @kindred/app exec wrangler deploy
version="$(node -e '
  const lines = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
  const deploy = lines.map((line) => JSON.parse(line)).find((entry) => entry.type === "deploy");
  process.stdout.write(deploy?.version_id ?? "");
' "$deploy_output")"
rm -f "$deploy_output"
if [ -z "$version" ]; then
  echo "wrangler deploy did not say which version it deployed."
  exit 1
fi
echo "Deployed version $version (commit $TARGET_VERSION)"

echo "+++ Check the new version answers, and its database with it"
deadline=$((SECONDS + 180))
while :; do
  answer="$(curl --fail --silent --show-error --max-time 15 "$APP_BASE_URL/api/health/db" || true)"
  answered_by="$(printf '%s' "$answer" | node -e '
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => {
      try {
        const body = JSON.parse(text);
        process.stdout.write(body.ok === true && typeof body.version === "string" ? body.version : "");
      } catch {}
    });
  ')"
  if [ "$answered_by" = "$version" ]; then
    echo "Version $version answers, and so does its database."
    break
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "Version $version did not answer the health check within three minutes."
    echo "The last answer came from: ${answered_by:-no healthy version}"
    exit 1
  fi
  sleep 10
done
