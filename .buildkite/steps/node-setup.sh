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
pnpm_version="$(node -p 'require("./package.json").packageManager')"
case "$pnpm_version" in
  pnpm@*) ;;
  *)
    echo "^^^ +++"
    echo "package.json must name the pnpm version in packageManager; it says: $pnpm_version"
    exit 1
    ;;
esac
npm install --global --no-fund --no-audit "$pnpm_version"
pnpm install --frozen-lockfile
