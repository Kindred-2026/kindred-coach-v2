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
# Wrangler writes what it did, including the id of the version it deployed, to this file
# as one JSON object per line.
deploy_output="$(mktemp)"
trap 'rm -f "$deploy_output"' EXIT
CLOUDFLARE_API_TOKEN="$cloudflare_token" CLOUDFLARE_ACCOUNT_ID="$cloudflare_account" \
  WRANGLER_OUTPUT_FILE_PATH="$deploy_output" \
  pnpm --filter @kindred/app exec wrangler deploy
version="$(node -e '
  const lines = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
  const deploy = lines.map((line) => JSON.parse(line)).find((entry) => entry.type === "deploy");
  process.stdout.write(deploy?.version_id ?? "");
' "$deploy_output")"
if [ -z "$version" ]; then
  echo "^^^ +++"
  echo "wrangler deploy did not say which version it deployed."
  exit 1
fi
echo "Deployed version $version"

echo "+++ Check the new version answers, and its database with it"
# For up to about a minute after `wrangler deploy`, Cloudflare can still send requests to
# the version that was live before, and that one answering proves nothing about this
# release. /api/health/db names the version that answered, so keep asking, every 10
# seconds and for up to three minutes, until this release is the one that does. A
# version that answers with an error never passes.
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
    echo "^^^ +++"
    echo "Version $version did not answer the health check within three minutes."
    echo "The last answer came from: ${answered_by:-no healthy version}"
    exit 1
  fi
  sleep 10
done
