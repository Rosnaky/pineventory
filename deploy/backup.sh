#!/bin/bash
# Dumps the database once a day and keeps the last 14 dumps.
set -uo pipefail

BACKUP_DIR=${BACKUP_DIR:-/backups}
KEEP=14

while true; do
  file="$BACKUP_DIR/pineventory-$(date -u +%Y%m%dT%H%M%SZ).dump"
  # Written under another name first, so a failed dump never looks like a good one.
  if pg_dump --format=custom --file="$file.partial" && mv "$file.partial" "$file"; then
    echo "Backed up to $file"
    # Only prune after a success, so old backups survive if new ones start failing.
    ls -1t "$BACKUP_DIR"/pineventory-*.dump | tail -n +$((KEEP + 1)) | xargs -r rm --
    delay=86400
  else
    echo "Backup failed; retrying in 10 minutes" >&2
    rm -f "$file.partial"
    delay=600
  fi
  [ -n "${BACKUP_ONCE:-}" ] && exit
  sleep "$delay" &
  wait $!
done
