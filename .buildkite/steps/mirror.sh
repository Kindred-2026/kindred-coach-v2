#!/usr/bin/env bash
# Copies every branch and tag to GitLab.
#
# GitHub is the source of truth. GitLab receives an exact copy and should be treated as
# read-only: anything pushed there directly is overwritten, and a branch or tag deleted
# on GitHub is deleted on GitLab by the next run. Runs happen only for builds of main
# (see .buildkite/pipeline.yml for why), so other branches follow when main next moves.
set -euo pipefail

if [ -z "${GITLAB_MIRROR_URL:-}" ]; then
  echo "GITLAB_MIRROR_URL is not set, so the mirror is switched off. Nothing to do."
  exit 0
fi

if [ -z "${GITLAB_KNOWN_HOSTS:-}" ]; then
  echo "^^^ +++"
  echo "GITLAB_KNOWN_HOSTS is not set (see the README, \"GitLab mirror\")."
  exit 1
fi

if ! command -v ssh > /dev/null; then
  echo "^^^ +++"
  echo "This build machine has no ssh, which the push to GitLab needs."
  exit 1
fi

# The key comes from Buildkite's secret store there, and from the kindred-mirror
# context's environment on CircleCI.
if command -v buildkite-agent > /dev/null; then
  if ! key="$(buildkite-agent secret get GITLAB_MIRROR_SSH_KEY)"; then
    echo "^^^ +++"
    echo "Could not read the Buildkite secret GITLAB_MIRROR_SSH_KEY (see the README, \"GitLab mirror\")."
    exit 1
  fi
else
  key="${GITLAB_MIRROR_SSH_KEY:-}"
  if [ -z "$key" ]; then
    echo "GITLAB_MIRROR_SSH_KEY is not set (see the README, \"GitLab mirror\")."
    exit 1
  fi
fi

# The key lives in a folder only this run can read, and is removed when the run ends.
ssh_dir="$(mktemp -d)"
trap 'rm -rf "$ssh_dir"' EXIT
chmod 700 "$ssh_dir"
(
  umask 077
  # Without any carriage returns a paste may have added: ssh refuses a key with them.
  printf '%s\n' "${key//$'\r'/}" > "$ssh_dir/key"
  printf '%s\n' "$GITLAB_KNOWN_HOSTS" > "$ssh_dir/known_hosts"
)
unset key
# BatchMode: fail at once instead of waiting at a prompt nobody can answer.
gitlab_ssh="ssh -i $ssh_dir/key -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ssh_dir/known_hosts"

echo "--- Read every branch and tag from GitHub"
# Buildkite only fetches the commit it is building. Fetch the rest, and forget any
# branch or tag that GitHub no longer has.
git fetch --prune origin '+refs/heads/*:refs/remotes/origin/*' '+refs/tags/*:refs/tags/*'
# origin/HEAD is a pointer, not a branch; it must not be copied.
git remote set-head origin --delete || true

echo "+++ Push to GitLab"
# Explicit branch and tag lists only: no pull-request refs. The GitLab key is given to
# this one command, so it is never offered to GitHub by the fetch above.
GIT_SSH_COMMAND="$gitlab_ssh" git push --prune "$GITLAB_MIRROR_URL" \
  '+refs/remotes/origin/*:refs/heads/*' \
  '+refs/tags/*:refs/tags/*'
