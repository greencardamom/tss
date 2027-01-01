#!/bin/bash
# restart_web.sh - restart the tss web service. Runs on Toolforge, as the tss tool.
#
# Called by tsssave.sh (deploy) and scripts/monitor_tss.awk (self-heal), so the restart
# command lives in one place. Toolforge is replacing the `webservice` command with
# webservice jobs (phab T431421), and may move tools over itself, so this looks at what
# is there instead of assuming:
#   1. a job named webservice            -> toolforge jobs restart
#   2. the old deployment named tss  -> webservice restart   (drop once it is retired)
#   3. neither                           -> start it as a webservice job
# If the lookup keeps failing it changes nothing and exits 1.
# The same script, apart from TOOL and RUN_OPTS, is in the tss, bup, bupc and Gcapi repos.

TOOL=tss
RUN_OPTS=(--image python3.11 --mount all --mem 512Mi --cpu 0.5)

set -uo pipefail
JOB=webservice
TRIES=12
WAIT=3

# tf ARGS... - run a toolforge command, retrying errors. Its API can fail at random for a
# while (2027-01-01: over half the calls, "No such file ... .kube/config").
# Returns 0 = done, 4 = the job does not exist, 1 = still failing after TRIES.
tf() {
  local n out
  for ((n = 1; n <= TRIES; n++)); do
    if out=$(toolforge "$@" 2>&1 < /dev/null); then
      return 0
    fi
    case "$out" in *"does not exist"*) return 4 ;; esac
    sleep "$WAIT"
  done
  echo "restart_web: 'toolforge $*' failed $TRIES times: $out" >&2
  return 1
}

tf jobs show "$JOB"
case $? in
  0)
    echo "restart_web: toolforge jobs restart $JOB"
    tf jobs restart "$JOB"
    ;;
  4)
    if kubectl get deployment "$TOOL" -o name > /dev/null 2>&1; then
      echo "restart_web: webservice restart (old style)"
      webservice restart
    else
      echo "restart_web: no web service found, starting one as a job"
      tf jobs run --webservice "${RUN_OPTS[@]}" "$JOB"
    fi
    ;;
  *)
    exit 1
    ;;
esac
