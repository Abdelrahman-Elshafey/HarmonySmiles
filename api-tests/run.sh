#!/bin/sh
# Runs the black-box API tests against the production stack that is running on this machine
# (compose.prod.yml: CI's stack job, or the local stack, docs/DEPLOYMENT.md §7). Never the server.
#
# The tests run in a throwaway Node container on the stack's private network and talk to the gateway
# the way the edge does: the gateway trusts X-Forwarded-For only from private addresses, and that is
# how each test acts as its own visitor (the API limits requests per visitor IP).
#
# Needs a seeded test admin, passed on as API_TEST_ADMIN_USERNAME / API_TEST_ADMIN_PASSWORD.
#   sh api-tests/run.sh
set -eu
cd "$(dirname "$0")"
: "${API_TEST_ADMIN_USERNAME:?set API_TEST_ADMIN_USERNAME (an admin made with the seed)}"
: "${API_TEST_ADMIN_PASSWORD:?set API_TEST_ADMIN_PASSWORD}"

# Git Bash on Windows rewrites /paths in arguments: keep them as written, and give Docker a
# Windows path for the folder (pwd -W only exists there).
export MSYS_NO_PATHCONV=1
here=$(pwd -W 2>/dev/null || pwd)

# The folder is mounted read-only and copied without node_modules: the container installs its own
# (Linux) dependencies and never writes into the checkout.
docker run --rm --network harmonysmiles-prod_default \
  -e API_TEST_URL=http://gateway -e API_TEST_ADMIN_USERNAME -e API_TEST_ADMIN_PASSWORD \
  -e NPM_CONFIG_UPDATE_NOTIFIER=false \
  -v "$here:/src:ro" node:24-bookworm-slim sh -c '
    mkdir /tests && cd /src && tar -cf - --exclude=node_modules . | tar -xf - -C /tests && cd /tests &&
    npm ci --no-audit --no-fund --loglevel=error && npx tsc && npx vitest run'
