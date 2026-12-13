#!/bin/bash
# pull_tss_backup.sh - off-site copy of the tss database dumps (SCOPE-SECURITY P13).
#
# Runs on slater from cron, after the Toolforge job backup-tss (scripts/backup_tss.sh).
# Copies any dump slater does not have yet from the tool's ~/backups, checks it against
# its .sha256, and keeps the newest 7 core (daily) and 4 event (weekly) dumps.
#
# stdout is the log; stderr is for problems (cron mails it): a failed copy, a checksum
# mismatch, or a newest dump that is too old (core > 2 days, event > 8 days), which
# means the Toolforge job has stopped producing them.
#
# Settings: TSS_BACKUP_DEST (default ~/backups/tss).

set -uo pipefail
umask 077

DEST=${TSS_BACKUP_DEST:-$HOME/backups/tss}
REMOTE=/data/project/tss/backups
SSH=(ssh -n -o BatchMode=yes -o ConnectTimeout=30 tools)
NAME_RE='^tss-(core|event)-[0-9]{4}-[0-9]{2}-[0-9]{2}\.sql\.gz$'
rc=0
mkdir -p "$DEST"

list=$("${SSH[@]}" "become tss ls -1 $REMOTE") || {
  echo "pull_tss_backup: cannot list $REMOTE on Toolforge" >&2; exit 1; }

for f in $list; do
  [[ $f =~ $NAME_RE ]] || continue
  [ -e "$DEST/$f" ] && continue
  if "${SSH[@]}" "become tss cat $REMOTE/$f.sha256" > "$DEST/$f.sha256.tmp" \
     && "${SSH[@]}" "become tss cat $REMOTE/$f" > "$DEST/$f.tmp" \
     && want=$(awk '{print $1}' "$DEST/$f.sha256.tmp") \
     && got=$(sha256sum "$DEST/$f.tmp" | awk '{print $1}') \
     && [ -n "$want" ] && [ "$want" = "$got" ]; then
    mv "$DEST/$f.tmp" "$DEST/$f"
    mv "$DEST/$f.sha256.tmp" "$DEST/$f.sha256"
    echo "$(date -u +%FT%TZ) copied $f $(stat -c %s "$DEST/$f") bytes"
  else
    echo "pull_tss_backup: copy or checksum failed for $f, will retry next run" >&2
    rm -f "$DEST/$f.tmp" "$DEST/$f.sha256.tmp"
    rc=1
  fi
done

# retention and freshness
check() { # kind keep maxdays
  local kind=$1 keep=$2 maxdays=$3 newest
  # names carry the dump date (UTC), so name order is age order; copy time is not used
  ls -1r "$DEST"/tss-"$kind"-*.sql.gz 2>/dev/null | tail -n +$((keep + 1)) | while read -r old; do
    rm -f "$old" "$old.sha256"
  done
  newest=$(ls -1r "$DEST"/tss-"$kind"-*.sql.gz 2>/dev/null | head -n 1)
  if [ -z "$newest" ]; then
    echo "pull_tss_backup: no $kind dump in $DEST" >&2; rc=1
    return
  fi
  local day age
  day=$(basename "$newest" .sql.gz); day=${day##*-"$kind"-}
  age=$(( ($(date -u +%s) - $(date -u -d "$day" +%s)) / 86400 ))
  if [ "$age" -gt "$maxdays" ]; then
    echo "pull_tss_backup: newest $kind dump is $age days old: $(basename "$newest")" >&2; rc=1
  fi
}
check core 7 2
check event 4 8
exit $rc
