#!/bin/sh
# Deploys one commit on the server (Stage 0b). Run by hand, on the server, in ~/apps/harmonysmiles:
#   sh scripts/deploy.sh <40-character commit id>
# For now the newest commit of dev (main joins at the end of the plan, docs/DEPLOYMENT.md §3):
#   git fetch && sh scripts/deploy.sh "$(git rev-parse origin/dev)"
# A rollback is the same command with an older commit: migrations are NOT undone, and the older
# code runs on the newer schema (docs/DEPLOYMENT.md §3). If a step fails, the script goes back to
# the version that was live on its own.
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

# .env.prod's IMAGE_TAG is the version a manual `dc up` starts: always the one that's live.
set_image_tag() {
  if grep -q '^IMAGE_TAG=' .env.prod; then
    sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$1/" .env.prod
  else
    echo "IMAGE_TAG=$1" >> .env.prod
  fi
}

# The gateway and the backup scripts are mounted as folders, so they see the checked-out files at
# once, but a running process keeps what it already read. Apply what differs between two commits.
apply_mounted_files() {
  changed=$(git diff --name-only "$1" "$2")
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
}

# If any step fails, go back to the old version by itself. Phase 1 already checked out the new
# commit, and the gateway serves frontend/ straight from it: without this, a failed deploy would
# leave the new pages talking to the old API, with nothing saying so. What to undo depends on how
# far the deploy got: these flags are set just BEFORE each step, so a step that failed half-way is
# undone too.
api_replaced=no
mounted_applied=no
undo() {
  status=$1
  [ "$status" -eq 0 ] && return 0
  set +e # undo as much as possible, even if one step of it fails
  echo "deploy: FAILED (exit $status), going back to $OLD" >&2
  git checkout --quiet --force --detach "$OLD"
  if [ "$api_replaced" = yes ]; then
    set_image_tag "$OLD"
    export IMAGE_TAG="$OLD"
    if docker image inspect "harmonysmiles-api:$OLD" >/dev/null 2>&1; then
      # The old image on the new schema: fine, because migrations keep the previous release working
      # (docs/DEPLOYMENT.md §3), and its migrator accepts a database that is ahead.
      dc up -d --no-build --wait || echo "deploy: the old version did not come back either: see 'dc ps' and 'dc logs api'" >&2
    else
      echo "deploy: no image harmonysmiles-api:$OLD to go back to: see 'dc ps' and 'dc logs api'" >&2
    fi
  fi
  if [ "$mounted_applied" = yes ]; then
    apply_mounted_files "$SHA" "$OLD"
  fi
  echo "deploy: FAILED, back on $OLD (see the first error above)" >&2
  exit "$status"
}
trap 'undo $?' EXIT

# 0. The network shared with the server's edge (external in compose.prod.yml: compose won't create
#    it, and `up` fails without it). Normally created by hand when the project joined the server;
#    created here too, so a missing network can't fail a release half-way. A plain
#    `docker network create` (no compose labels): no stack owns it, `down` never removes it.
docker network inspect edge-harmonysmiles >/dev/null 2>&1 || docker network create edge-harmonysmiles >/dev/null

# 1. A backup before anything changes: new migrations may alter the schema. Whenever there is
#    a database, never only "if the backup service happens to be running": a one-off container from
#    the same service does it either way, and a failed backup stops the deploy.
if docker volume inspect harmonysmiles-prod_pgdata >/dev/null 2>&1; then
  # --no-recreate: start Postgres if it's down, but never change it before the backup exists.
  dc up -d --no-recreate --wait postgres
  dc run --rm --no-deps -T backup once </dev/null
  # Off the server at once, not at the next 6-hourly copy: this is the dump a bad migration needs.
  # Only where the offsite profile is on (the server). A failed upload doesn't stop the release
  # (the local dump exists; the 6-hourly copy retries).
  if dc config --services | grep -qx offsite; then
    dc run --rm --no-deps -T offsite once </dev/null || echo "deploy: off-site copy failed, the next 6-hourly copy retries" >&2
  fi
else
  echo "deploy: no database yet (first deploy), nothing to back up"
fi

# 2. Build the API image for this commit, here on the server (tag = commit, so the previous image
#    stays for a quick rollback). A variable from the shell wins over .env.prod.
export IMAGE_TAG="$SHA"
dc build --quiet api

# 3. The migrations, with the new image, while the old API keeps serving. A migration that
#    fails is rolled back by its own transaction, and nothing else has changed yet.
dc run --rm -T migrate </dev/null

# 4. Start the new version (its own migrate run finds nothing left to do), --wait = until healthy.
#    Only now does .env.prod name the new image: a later manual `dc up` starts what is live.
api_replaced=yes
set_image_tag "$SHA"
dc up -d --no-build --wait

# 5. Mounted files: reload the gateway, restart backup/offsite, if this deploy changed them.
mounted_applied=yes
apply_mounted_files "$OLD" "$SHA"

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
