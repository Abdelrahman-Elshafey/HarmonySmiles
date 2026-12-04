#!/bin/sh
# Off-site copies, run by the "offsite" service in compose.prod.yml (server only: profile "offsite").
# A backup on the same disk dies with that disk, the server or the data center, so every dump is
# also copied to object storage at another company: Cloudflare R2, bucket harmonysmiles-backups,
# with a key that may touch only that bucket (never another project's).
#
# rclone reads its "r2" remote from RCLONE_CONFIG_R2_* environment variables (no config file).
# `rclone copy` only adds: a dump deleted on the server stays in the bucket. Retention deletes only
# dumps older than OFFSITE_KEEP_DAYS, and never the newest OFFSITE_KEEP_MIN, however old: if the
# local backups stop, the last good dumps stay instead of ageing out one by one. The bucket's lock
# rule (docs/DEPLOYMENT.md §2, step 2) also stops anyone, this key included, deleting a young dump.
#
#   offsite.sh        run forever: copy now, then every 6 hours (the service)
#   offsite.sh once   copy once, then exit (e.g. right after `backup.sh once`)
set -u
KEEP_DAYS="${OFFSITE_KEEP_DAYS:-30}"
KEEP_MIN="${OFFSITE_KEEP_MIN:-10}"
DUMPS='harmonysmiles-*.dump'

# Every setting, the secret too: without it each copy would fail with an error that names none.
if [ -z "${RCLONE_CONFIG_R2_ENDPOINT:-}" ] || [ -z "${OFFSITE_S3_BUCKET:-}" ] \
  || [ -z "${RCLONE_CONFIG_R2_ACCESS_KEY_ID:-}" ] || [ -z "${RCLONE_CONFIG_R2_SECRET_ACCESS_KEY:-}" ]; then
  echo "offsite: set OFFSITE_S3_ENDPOINT, OFFSITE_S3_BUCKET, OFFSITE_S3_ACCESS_KEY_ID and OFFSITE_S3_SECRET_ACCESS_KEY in .env.prod" >&2
  exit 1
fi
REMOTE="r2:$OFFSITE_S3_BUCKET"

# Deletes dumps older than KEEP_DAYS, except the newest KEEP_MIN. Names carry the UTC time they were
# taken (harmonysmiles-YYYYMMDD-HHMMSS.dump), so sorting the names sorts by age.
prune() {
  all=$(rclone lsf --files-only "$REMOTE" --include "$DUMPS") || return 1
  old=$(rclone lsf --files-only "$REMOTE" --include "$DUMPS" --min-age "${KEEP_DAYS}d") || return 1
  newest=$(echo "$all" | sort -r | head -n "$KEEP_MIN")
  echo "$old" | while read -r name; do
    [ -n "$name" ] || continue
    if echo "$newest" | grep -qxF "$name"; then continue; fi
    rclone deletefile "$REMOTE/$name" && echo "offsite: deleted $name (older than $KEEP_DAYS days)"
  done
}

copy_once() {
  if rclone copy /backups "$REMOTE" --include "$DUMPS" --stats-one-line --stats 0; then
    echo "offsite: copied to $REMOTE ($(rclone lsf --files-only "$REMOTE" --include "$DUMPS" | wc -l) dumps there)"
  else
    echo "offsite: FAILED" >&2
    return 1
  fi
  prune || echo "offsite: could not list the bucket, nothing deleted" >&2
}

if [ "${1:-}" = "once" ]; then
  copy_once
  exit $?
fi

# Stop at once when Docker stops the container (SIGINT for the postgres image, SIGTERM otherwise).
# A shell only acts on a signal once its foreground command ends, and `sleep` here lasts hours, so
# Docker waited its 10 s and killed it. `sleep … & wait` can be interrupted: the trap runs at once.
trap 'exit 0' INT TERM
while true; do
  copy_once || echo "offsite: will retry in 6h" >&2
  sleep 21600 &
  wait $!
done
