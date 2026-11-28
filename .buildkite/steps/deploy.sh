#!/usr/bin/env bash
# Puts the commit that was just checked into production.
set -euo pipefail

for name in DATABASE_MIGRATE_URL CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APP_BASE_URL; do
  if [ -z "${!name:-}" ]; then
    echo "^^^ +++"
    echo "$name is not set. The README, \"Buildkite and GitHub\", says where each value goes."
    exit 1
  fi
done

# Take the secrets out of the environment, so that installing and building, which run
# other people's code, cannot read them. Each goes only to the command that needs it.
migrate_url="$DATABASE_MIGRATE_URL"
cloudflare_token="$CLOUDFLARE_API_TOKEN"
cloudflare_account="$CLOUDFLARE_ACCOUNT_ID"
unset DATABASE_MIGRATE_URL CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID

source .buildkite/steps/node-setup.sh

# Schema first, code second. Every migration must therefore work with the code that is
# already live (add first, remove in a later release).
echo "+++ Apply database migrations"
DATABASE_URL="$migrate_url" pnpm db:migrate

echo "+++ Build"
pnpm build

echo "+++ Deploy the Worker"
CLOUDFLARE_API_TOKEN="$cloudflare_token" CLOUDFLARE_ACCOUNT_ID="$cloudflare_account" \
  pnpm --filter @kindred/app exec wrangler deploy

echo "+++ Check the live site and its database answer"
curl --fail --silent --show-error --retry 5 --retry-delay 3 "$APP_BASE_URL/api/health/db"
echo
