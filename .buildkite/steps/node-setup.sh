# Sourced by the steps that run in a Node container: checks the Node version, installs
# the pnpm version package.json names, then installs exactly what the lockfile says.

wanted="$(cut -d. -f1 .node-version)"
found="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$wanted" != "$found" ]; then
  echo "^^^ +++"
  echo "This container has Node $found, but .node-version asks for $wanted."
  echo "Change the image in .buildkite/compose.yaml to match."
  exit 1
fi

echo "--- Install pnpm and dependencies"
npm install --global --no-fund --no-audit "$(node -p 'require("./package.json").packageManager')"
pnpm install --frozen-lockfile
