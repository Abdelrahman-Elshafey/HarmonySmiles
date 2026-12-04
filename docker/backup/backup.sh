#!/bin/sh
# Daily database backup, run by the "backup" service in compose.prod.yml.
#
# pg_dump writes a consistent snapshot of the whole database while the site keeps running.
# Custom format (-Fc) is compressed and restored with pg_restore (docs/DEPLOYMENT.md, "Restore").
# Dumps older than BACKUP_KEEP_DAYS are deleted. offsite.sh copies them off the server: a backup on
# the same disk doesn't survive that disk dying.
# Connection settings come from PGHOST / PGUSER / PGPASSWORD / PGDATABASE (compose.prod.yml).
#
# A failure only reaches the logs, which nobody reads every day. So with BACKUP_PING_URL set (a
# healthchecks.io check, docs/DEPLOYMENT.md §2), each good dump pings it and each failed one pings
# its /fail address: a failure emails the owner at once, and so does a day with no ping at all
# (this container stopped, the server down). Unset (your computer, CI) = no ping.
#
#   backup.sh        run forever: a backup now, then one every 24 hours (the service)
#   backup.sh once   one backup, then exit (scripts/deploy.sh runs it before every deploy)
set -u
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

# Tells the alert service how the backup went: "" = success, /fail = failed. Three tries, because one
# lost ping would mean a false alarm a day later. Never fails the backup itself, and never prints the
# URL: whoever has it can fake a "backup OK".
tell_alert_service() {
  [ -n "${BACKUP_PING_URL:-}" ] || return 0
  url="${BACKUP_PING_URL%/}$1" # a trailing / would make /fail into //fail
  for try in 1 2 3; do
    if wget -q -T 10 -O /dev/null "$url"; then
      echo "backup: alert service told (${1:-success})"
      return 0
    fi
    [ "$try" -lt 3 ] && sleep 5
  done
  echo "backup: could not reach the alert service" >&2
}

backup_once() {
  file="/backups/harmonysmiles-$(date -u +%Y%m%d-%H%M%S).dump"
  # Write to .tmp first and rename only on success: a half-written file is never a "backup".
  if pg_dump --format=custom --no-owner --file="$file.tmp"; then
    mv "$file.tmp" "$file"
    echo "backup: wrote $file ($(du -h "$file" | cut -f1))"
  else
    rm -f "$file.tmp"
    echo "backup: FAILED" >&2
    tell_alert_service /fail
    return 1
  fi
  find /backups -name 'harmonysmiles-*.dump' -mtime +"$KEEP_DAYS" -delete
  tell_alert_service ""
}

if [ "${1:-}" = "once" ]; then
  backup_once
  exit $?
fi

# Stop at once when Docker stops the container (SIGINT for the postgres image, SIGTERM otherwise).
# A shell only acts on a signal once its foreground command ends, and `sleep` here lasts hours, so
# Docker waited its 10 s and killed it. `sleep … & wait` can be interrupted: the trap runs at once.
trap 'exit 0' INT TERM
while true; do
  backup_once || echo "backup: will retry in 24h" >&2
  sleep 86400 &
  wait $!
done
