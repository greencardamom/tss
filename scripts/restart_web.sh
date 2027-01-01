#!/bin/bash
# restart_web.sh - restart the tss web service. Runs on Toolforge, as the tss tool.
#
# Called by tsssave.sh (deploy) and scripts/monitor_tss.awk (self-heal), so the restart
# command lives in one place. Toolforge is replacing the `webservice` command with
# webservice jobs (phab T431421), and may move tools over itself, so this looks at what
# is there instead of assuming:
#   1. a job named webservice            -> toolforge jobs restart
#   2. the old deployment named tss      -> webservice restart   (drop once it is retired)
#   3. neither                           -> start it as a webservice job
# A failed lookup in 1 (API down) can only fall through to a command that fails too, since
# Toolforge allows one web service per tool; the exit code tells the caller.

set -uo pipefail
JOB=webservice
IMAGE=python3.11

if toolforge jobs show "$JOB" > /dev/null 2>&1; then
  echo "restart_web: toolforge jobs restart $JOB"
  toolforge jobs restart "$JOB"
elif kubectl get deployment tss -o name > /dev/null 2>&1; then
  echo "restart_web: webservice restart (old style)"
  webservice restart
else
  echo "restart_web: no web service found, starting one as a job"
  toolforge jobs run --webservice --image "$IMAGE" --mount all "$JOB"
fi
