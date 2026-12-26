#!/usr/bin/env bash
# Use a clean, dedicated fixture checkout. No production credentials are needed.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
dest="${1:?Provide a new destination directory outside the source tree}"
mkdir "$dest"
dest="$(cd "$dest" && pwd)"
export DOTENV_CONFIG_PATH=/dev/null
unset LOADPARTY_API_KEY LOADPARTY_API_URL LOADPARTY_BILLING STRIPE_TEST_KEY STRIPE_TEST_WEBHOOK_SECRET LOADPARTY_ISOLATION_ATTESTED PUBLIC_URL DATABASE_PATH OWNER_EMAIL PRIVATE_MODE
record() {
  local section="$1" name="$2" rc=0
  shift 2
  "$@" >"$dest/$name.log" 2>&1 || rc=$?
  printf '%s %s\n' "$name" "$rc" | tee -a "$dest/$section.log"
}
record verify types node node_modules/typescript/bin/tsc --noEmit
record verify webbuild node node_modules/vite/bin/vite.js build
record verify nodebuild node node_modules/tsup/dist/cli-default.js
record verify ops node --import tsx --test tests/ops/delivery.test.mjs
record verify cmd node dist/cli.js --help
record verify suite node node_modules/vitest/vitest.mjs run --reporter=default --reporter=json "--outputFile.json=$dest/all.json"
record e2e compose docker compose config --quiet
record e2e docker docker info --format '{{.ServerVersion}}'
record e2e listen node --require ./tests/ops/serve-check.cjs dist/cli.js serve
record e2e e2e-web node tests/e2e/run-e2e.mjs
record e2e e2e-load node tests/e2e/load-40.mjs
record e2e e2e-action node tests/e2e/action-cli.mjs
record e2e syntax bash -c 'set -e; find deploy scripts -name "*.sh" -print0 | xargs -0 -n 1 bash -n; find scripts deploy action infra tests -name "*.mjs" -print0 | xargs -0 -n 1 node --check'
record e2e pack npm pack --ignore-scripts --offline --cache "$dest/npm-cache" --pack-destination "$dest"
if [ -f "$dest/loadparty-0.2.0.tgz" ]; then mv "$dest/loadparty-0.2.0.tgz" "$dest/candidate.tgz"; fi
node scripts/release-check.mjs "$dest" | tee "$dest/gates.json"
