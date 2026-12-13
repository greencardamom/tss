#!/bin/bash
# backup_tss.sh - dump the tss ToolsDB database (SCOPE-SECURITY P13).
#
# Runs on Toolforge as the scheduled job backup-tss (image mariadb, see toolforge-jobs.yaml).
# WMCS keeps no backups of ToolsDB, and says true backups belong off Toolforge, so this
# only stages dumps on tool storage; slater pulls them (scripts/pull_tss_backup.sh) and
# keeps the history.
#
#   daily   tss-core-DATE.sql.gz    source, metric, rollup (one consistent snapshot)
#   weekly  tss-event-DATE.sql.gz   event: Sundays (UTC), or when the newest is missing
#                                   or over 7 days old, or with --event
#
# Each dump gets a .sha256 next to it. A dump is renamed into place only after gzip -t
# passes and it ends with mariadb-dump's "Dump completed" line, so a failed run leaves
# the previous one intact. Kept here: the newest 2 core and the newest 1 event dump.
# Reads from the read-only replica, as the WMCS ToolsDB help page advises.
#
# Restore (into an empty database):  zcat FILE | mariadb --defaults-file=~/replica.my.cnf \
#                                      -h tools.db.svc.wikimedia.cloud DBNAME
# Settings: TSS_BACKUP_DIR (default ~/backups), TSS_BACKUP_DBHOST.

set -euo pipefail
umask 077

OUT=${TSS_BACKUP_DIR:-$HOME/backups}
CNF=$HOME/replica.my.cnf
HOST=${TSS_BACKUP_DBHOST:-tools-readonly.db.svc.wikimedia.cloud}
DB=$(awk -F= '/^user/{gsub(/[ \t]/,"",$2); print $2 "__tss"}' "$CNF")
DAY=$(date -u +%F)
mkdir -p "$OUT"

# dump NAME KEEP TABLE...
dump() {
  local name=$1 keep=$2; shift 2
  local base="tss-$name-$DAY.sql.gz" t0=$SECONDS
  local f="$OUT/$base"
  mariadb-dump --defaults-file="$CNF" --host="$HOST" --single-transaction --quick \
      --skip-lock-tables "$DB" "$@" | gzip -6 > "$f.tmp"
  gzip -t "$f.tmp"
  if ! zcat "$f.tmp" | tail -n 1 | grep -q '^-- Dump completed'; then
    echo "backup_tss: $name dump has no completion line, kept the previous one" >&2
    rm -f "$f.tmp"; exit 1
  fi
  mv "$f.tmp" "$f"
  (cd "$OUT" && sha256sum "$base" > "$base.sha256")
  echo "$(date -u +%FT%TZ) $name ok $(stat -c %s "$f") bytes $((SECONDS - t0))s"
  ls -1t "$OUT"/tss-"$name"-*.sql.gz | tail -n +$((keep + 1)) | while read -r old; do
    rm -f "$old" "$old.sha256"
  done
}

dump core 2 source metric rollup

newest=$(ls -1t "$OUT"/tss-event-*.sql.gz 2>/dev/null | head -n 1 || true)
if [ "${1:-}" = --event ] || [ "$(date -u +%u)" = 7 ] || [ -z "$newest" ] \
   || [ -n "$(find "$newest" -mtime +7)" ]; then
  dump event 1 event
fi
