#!/bin/sh
# Runs the black-box API tests on a throwaway copy of the production stack, then removes it:
#   sh api-tests/run.sh
# Needs only Docker (and Git Bash on Windows). It starts compose.prod.yml under its own project name
# (harmonysmiles-apitest, see compose.apitest.yml), so every run starts on an empty database and the
# local stack (harmonysmiles-prod) is never touched. CI runs the same script. Never the server.
#
# 1. Start the stack and write the fixtures (fixtures.sql) straight into its database.
# 2. Run the tests from a Node container on the stack's private network. They talk to the gateway the
#    way the edge does: the gateway trusts X-Forwarded-For from private addresses, and that is how
#    each test acts as its own visitor (the API limits requests per visitor IP).
# 3. Outages: stop Postgres, run src/outage/db-down.test.ts; stop the API, run api-down.test.ts.
# 4. Always, even after a failure or Ctrl+C: remove the containers, network, volumes and runner.
#
# A shell variable wins over stack.env: `TRUST_PROXY_HOPS=1 sh api-tests/run.sh` tests a wrong setting.
set -eu
cd "$(dirname "$0")/.."

# Git Bash on Windows rewrites /paths in arguments: keep them as written, and give Docker a
# Windows path for the folder (pwd -W only exists there).
export MSYS_NO_PATHCONV=1
tests_dir="$(cd api-tests && (pwd -W 2>/dev/null || pwd))"

project=harmonysmiles-apitest
runner="$project-runner"
stack() {
  docker compose -p "$project" -f compose.prod.yml -f api-tests/compose.apitest.yml --env-file api-tests/stack.env "$@"
}

# shellcheck disable=SC2329 # called by the EXIT trap below
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- API and gateway logs of the test stack ---"
    stack logs --no-color --tail 80 api gateway || true
  fi
  echo "Removing the test stack..."
  docker rm -f "$runner" >/dev/null 2>&1 || true
  stack down -v --remove-orphans >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Left over from a run that was killed before its cleanup could run.
docker rm -f "$runner" >/dev/null 2>&1 || true
stack down -v --remove-orphans >/dev/null 2>&1 || true

echo "Starting the test stack..."
# Only what the tests reach (gateway, api, migrate, postgres): no backups.
stack up -d --build --wait --quiet-pull gateway

echo "Writing the fixtures..."
# shellcheck disable=SC2016 # the variables are the postgres container's, expanded by its shell
stack exec -T postgres sh -c 'psql -q -X -o /dev/null -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < api-tests/fixtures.sql

# The folder is mounted read-only and copied without node_modules: the runner installs its own
# (Linux) dependencies and never writes into the checkout.
docker run -d --name "$runner" --network "${project}_default" \
  -e API_TEST_URL=http://gateway -e NPM_CONFIG_UPDATE_NOTIFIER=false \
  -v "$tests_dir:/src:ro" node:24-bookworm-slim sleep infinity >/dev/null
docker exec "$runner" sh -c '
  mkdir /tests && cd /src && tar -cf - --exclude=node_modules . | tar -xf - -C /tests && cd /tests &&
  npm ci --no-audit --no-fund --loglevel=error && npx tsc'

# Every phase runs, so one failure doesn't hide another; the script fails if any did.
failed=0
phase() {
  echo "=== $1 ==="
  docker exec -w /tests -e API_TEST_PHASE="$1" "$runner" npx vitest run || failed=1
}

phase running
stack stop postgres >/dev/null 2>&1
phase db-down
stack stop api >/dev/null 2>&1
phase api-down

exit "$failed"
