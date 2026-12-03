#!/bin/sh
# Deploys one commit on the server (Stage 0b). Run by hand, on the server, in ~/apps/harmonysmiles:
#   sh scripts/deploy.sh <40-character commit id>
# For now the newest commit of dev (main joins at the end of the plan, docs/DEPLOYMENT.md §3):
#   git fetch && sh scripts/deploy.sh "$(git rev-parse origin/dev)"
# A rollback is the same command with an older commit (migrations are NOT undone).
#
# It touches only this project's stack (harmonysmiles-prod): the server is shared, so no global
# `docker system/image/network prune`, nothing of any other project.
#
# Two phases, because phase 1 replaces this very file:
#   1. check the commit id, fetch it, check it out (detached: the server runs exactly that commit)
#   2. run the NEW version of this script (`exec … --apply`), which deploys it
set -eu
cd "$(dirname "$0")/.."
dc() { docker compose -f compose.prod.yml --env-file .env.prod "$@"; }

if [ "${1:-}" != "--apply" ]; then
  SHA="${1:-}"
  case "$SHA" in
    "" | *[!0-9a-f]*) echo "deploy: expected a commit id, got '$SHA'" >&2; exit 2 ;;
  esac
  [ ${#SHA} -eq 40 ] || { echo "deploy: expected a 40-character commit id" >&2; exit 2; }
  [ -f .env.prod ] || { echo "deploy: .env.prod is missing (template: .env.prod.example)" >&2; exit 1; }

  # One deploy at a time. fd 9 stays open across `exec`, so the lock is held until phase 2 ends.
  exec 9>/tmp/harmonysmiles-deploy.lock
  flock -n 9 || { echo "deploy: another deploy is running" >&2; exit 1; }

  OLD=$(git rev-parse HEAD)
  git fetch --quiet origin
  # --force: hand edits to tracked files are thrown away; the server must equal the repo.
  # Ignored files (.env.prod) are never touched.
  git checkout --quiet --force --detach "$SHA"
  exec sh scripts/deploy.sh --apply "$OLD" "$SHA"
fi

OLD="$2"
SHA="$3"
echo "deploy: $OLD -> $SHA"

# 0. The network shared with the server's edge (external in compose.prod.yml: compose won't create
#    it, and `up` fails without it). Normally created by hand when the project joined the server;
#    created here too, so a missing network can't fail a release half-way. A plain
#    `docker network create` (no compose labels): no stack owns it, `down` never removes it.
docker network inspect edge-harmonysmiles >/dev/null 2>&1 || docker network create edge-harmonysmiles >/dev/null

# 1. A backup before anything changes: new migrations may alter the schema. (Skipped on the very
#    first deploy, when there is no database yet.)
if dc ps --services --status running | grep -qx backup; then
  dc exec -T backup sh /scripts/backup.sh once </dev/null
  # Off the server at once, not at the next 6-hourly copy: this is the dump a bad migration needs.
  # A failed upload doesn't stop the release (the local dump exists; the 6-hourly copy retries).
  if dc ps --services --status running | grep -qx offsite; then
    dc exec -T offsite sh /scripts/offsite.sh once </dev/null || echo "deploy: off-site copy failed, the next 6-hourly copy retries" >&2
  fi
fi

# 2. Build the API image for this commit, here on the server (tag = commit, so the previous image
#    stays for a quick rollback). A variable from the shell wins over .env.prod.
export IMAGE_TAG="$SHA"
dc build --quiet api

# 3. Only after a successful build, record the version in .env.prod: a later manual `dc up` then
#    starts the same image instead of an older tag.
if grep -q '^IMAGE_TAG=' .env.prod; then
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$SHA/" .env.prod
else
  echo "IMAGE_TAG=$SHA" >> .env.prod
fi

# 4. Start the new version: migrate runs first, then the API is replaced; --wait = until healthy.
dc up -d --no-build --wait

# 5. The gateway and the backup scripts are mounted as folders, so they see the new files at once,
#    but a running process keeps what it already read. Apply what changed in this deploy.
changed=$(git diff --name-only "$OLD" "$SHA")
running=$(dc ps --services --status running)
if echo "$changed" | grep -qx docker/gateway/Caddyfile; then
  echo "deploy: Caddyfile changed, reloading the gateway"
  dc exec -T gateway caddy reload --config /etc/caddy/Caddyfile
fi
for service in backup offsite; do
  if echo "$changed" | grep -qx "docker/backup/$service.sh" && echo "$running" | grep -qx "$service"; then
    echo "deploy: $service.sh changed, restarting $service"
    dc restart "$service"
  fi
done

# 6. Remove OUR older images. Kept: this commit's and the previous one's (a rollback to it needs no
#    rebuild). Only harmonysmiles-api: other projects' images are theirs to manage.
#    `docker image rm` refuses an image a container still uses, hence `|| true`.
docker image ls --format '{{.Repository}}:{{.Tag}}' harmonysmiles-api \
  | grep -v -e ":$SHA\$" -e ":$OLD\$" \
  | xargs -r docker image rm >/dev/null 2>&1 || true

# 7. Smoke test through the gateway, the way the edge reaches it: gateway → api → postgres.
dc exec -T gateway wget -qO- http://127.0.0.1/api/health/db
echo
echo "deploy: $SHA is live"
