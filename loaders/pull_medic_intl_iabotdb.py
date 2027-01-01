#!/usr/bin/env python3
"""pull_medic_intl_iabotdb.py - MedicI's own IABot-DB edits -> TSS (source 'medic_iabotdb').

Runs on SLATER. MedicI's IMP batches are in Medic's metaimp/ and pull_medic_iabotdb.py loads
them. MedicI also writes to IABot in two ways that leave no iabget.done, so they are read here
from its own logs, in rabbit:/home/greenc/sharedNFS/medici/meta/<id>/:

  <id>.sitemap/impgap/gapinsert.log (older: impgap/insert/)   urls that were new to IABot:
      date, IABot id, url, state set, archive, result (tab-separated)
      -> records_added, plus set_permadead or set_paywall for the state it was given
  <project>/newalive.log                                      urls set to alive:
      IABot id, project, date, old state ..., ok|error (space-separated)
      -> set_alive

Only rows whose result is ok count. One event per IABot id and metric, on the row's own date.
Global (no entity), like the rest of medic_iabotdb.

FINISHED: as in pull_medic_intl.py, a domain's rows wait until it is in MedicI's closed list,
and a project's newalive.log also waits for the project.

ext_key = "medici-gap:<id>:<metric>" / "medici-alive:<id>:set_alive"; IMP's keys start with
"imp", so the two never meet. Keys already sent are kept in the state file.

  (default)    post new rows, live rollups.
  --dry-run    print totals per domain. POST nothing, write no state.

Exit status 1 when a row could not be read. Stdlib only.
Token: --token-file / ~/.config/tss/token_medic_iabotdb / $TSS_MEDIC_IABOTDB_TOKEN.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict

import tss_http
from pull_medic_intl import CLOSED_SH, META, _SSH

API_DEFAULT = "https://tss.toolforge.org/api/v1"
TOKEN_FILE_DEFAULT = os.path.expanduser("~/.config/tss/token_medic_iabotdb")
STATE_DEFAULT = os.path.expanduser("~/.config/tss/medic_intl_iabotdb.state")
STATE_METRIC = {"permadead": "set_permadead", "paywall": "set_paywall"}

# "###C <TAB> closed id", then "###G <TAB> domain <TAB> gapinsert row" and
# "###A <TAB> domain <TAB> project <TAB> newalive row". One gapinsert.log a domain, as stats.medici.
REMOTE = CLOSED_SH + r'''
cd "%s" || exit 5
for d in */; do
  d=${d%%/}; f="$d/$d.sitemap/impgap/gapinsert.log"
  [ -e "$f" ] || f="$d/$d.sitemap/impgap/insert/gapinsert.log"
  [ -e "$f" ] && awk -v d="$d" '{print "###G\t" d "\t" $0}' "$f"
done
find . -mindepth 3 -maxdepth 3 -name newalive.log | sort | while IFS= read -r f; do
  p=${f%%/*}; d=${p%%/*}
  awk -v d="${d#./}" -v p="${p##*/}" '{print "###A\t" d "\t" p "\t" $0}' "$f"
done
echo "###END"
''' % META


def read_rows():
    """-> (closed ids, [(kind, domain, project, row)]). Raises on a cut-off answer."""
    p = subprocess.run(_SSH, input=REMOTE, stdout=subprocess.PIPE, text=True,
                       errors="replace", timeout=1800)
    lines = p.stdout.split("\n")
    if p.returncode != 0 or lines[-2:] != ["###END", ""]:
        raise RuntimeError(f"reading the logs failed (rc={p.returncode})")
    closed, rows = set(), []
    for line in lines[:-2]:
        f = line.split("\t", 2)
        if f[0] == "###C":
            closed.add(f[1])
        elif f[0] == "###G":
            rows.append(("gap", f[1], None, f[2]))
        elif f[0] == "###A":
            proj, row = f[2].split("\t", 1)
            rows.append(("alive", f[1], proj, row))
        else:
            raise RuntimeError(f"unexpected line: {line[:200]}")
    return closed, rows


def select(closed, rows):
    """-> (events {ext_key: (domain, event)}, waiting Counter, bad rows)."""
    events, waiting, bad = {}, Counter(), []

    def add(key, domain, metric, ymd):
        ts = f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:8]}"
        old = events.get(key)
        if old is None or ts < old[1]["ts"]:      # the same record twice: its first date
            events[key] = (domain, {"metric": metric, "ts": ts, "value": 1, "ext_key": key})

    for kind, domain, proj, row in rows:
        if kind == "gap":
            f = row.split("\t")
            if len(f) < 6 or f[5] != "ok":
                continue
            rid, ymd, metric = f[1], f[0], STATE_METRIC.get(f[3])
        else:
            f = row.split()
            if len(f) < 4 or f[-1] != "ok":
                continue
            rid, ymd, metric = f[0], f[2], "set_alive"
        if not rid.isdigit() or not re.match(r"20\d{6}", ymd) or metric is None:
            bad.append(f"{domain}: {row[:200]}")
            continue
        if domain not in closed or (proj and proj not in closed):
            waiting[domain] += 1
            continue
        if kind == "gap":
            add(f"medici-gap:{rid}:records_added", domain, "records_added", ymd)
            add(f"medici-gap:{rid}:{metric}", domain, metric, ymd)
        else:
            add(f"medici-alive:{rid}:set_alive", domain, "set_alive", ymd)
    return events, waiting, bad


def load_state(path):
    if path and os.path.exists(path):
        with open(path) as fh:
            return set(json.load(fh)["sent"])
    return set()


def save_state(path, sent):
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"sent": sorted(sent)}, fh)
    os.replace(tmp, path)


def resolve_token(token_file):
    path = token_file or TOKEN_FILE_DEFAULT
    if os.path.exists(path):
        with open(path) as fh:
            tok = fh.read().strip()
        if tok:
            return tok
    return os.environ.get("TSS_MEDIC_IABOTDB_TOKEN")


def main():
    ap = argparse.ArgumentParser(description="MedicI's own IABot-DB edits -> TSS.")
    ap.add_argument("--dry-run", action="store_true",
                    help="print totals per domain, POST nothing, write no state")
    ap.add_argument("--api", default=API_DEFAULT)
    ap.add_argument("--token-file")
    ap.add_argument("--state", default=STATE_DEFAULT)
    ap.add_argument("--batch-size", type=int, default=5000)
    args = ap.parse_args()

    token = resolve_token(args.token_file)
    if not token and not args.dry_run:
        ap.error("no token (--token-file, ~/.config/tss/token_medic_iabotdb or "
                 "$TSS_MEDIC_IABOTDB_TOKEN)")

    events, waiting, bad = select(*read_rows())
    sent = load_state(args.state)
    todo = [k for k in sorted(events) if k not in sent]

    def on_retry(attempt, wait, reason):
        print(f"    {reason}; retry {attempt} in {wait:.0f}s", file=sys.stderr)

    if not args.dry_run:
        for i in range(0, len(todo), args.batch_size):
            chunk = todo[i:i + args.batch_size]
            tss_http.post_json(args.api + "/events", token,
                               {"events": [events[k][1] for k in chunk]},
                               max_retries=tss_http.BATCH_RETRIES, on_retry=on_retry)
            sent.update(chunk)
            save_state(args.state, sent)         # only after these rows landed

    print(f"{'DRY RUN' if args.dry_run else 'poll'}: {len(events)} events in finished domains, "
          f"{len(todo)} new, {0 if args.dry_run else len(todo)} sent, "
          f"{sum(waiting.values())} rows not finished, {len(bad)} unreadable")
    for d, n in sorted(waiting.items()):
        print(f"  waiting: domain {d} ({n})")
    if args.dry_run:
        cols = ("records_added", "set_permadead", "set_paywall", "set_alive")
        sums = defaultdict(Counter)
        for domain, ev in events.values():
            for k in (domain, "TOTAL"):
                sums[k][ev["metric"]] += 1
        print("\n%-24s" % "domain" + "".join(f"{c:>15}" for c in cols))
        for d in sorted(sums, key=lambda d: (d == "TOTAL", d)):
            print("%-24s" % d + "".join(f"{sums[d][c]:>15,}" for c in cols))
    for b in bad:
        print(f"UNREADABLE {b}", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
