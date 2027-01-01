#!/usr/bin/env python3
"""pull_medic_intl.py - MedicI's edits on wikis other than enwiki -> TSS (source 'medic_intl').

Runs on SLATER. MedicI is WaybackMedic's international version. It keeps one folder per
domain and wiki: `rabbit:/home/greenc/sharedNFS/medici/meta/<id>/<id>.<range>.<wiki>/`.
This counts each folder's saved work with the rules of WaybackMedic's `scripts/stats.medici`,
but per wiki (entity = dbname: dewiki, ptwiki). One `ssh rabbit bash -s` does the counting on
rabbit's local disk and returns one line per folder. enwiki is Medic's: pull_medic_enwiki.py.

Metric  <- file / computation (only rows of articles in discovered.done count):
  pages_edited       <- unique names in discovered.done
  links_moved        <- 'move' rows in medici.changes + medici.changes.saved
  status_to_live     <- 'move' rows whose note is "status X to Y" or "status X removed"
  status_live_added  <- 'move' rows whose note starts with "status added"
  status_to_dead     <- 'deadtag' rows whose note is "status set to ..."
  deadlink_added     <- the other 'deadtag' rows ({{dead link}} added)
The last two are sent only when medici.fixes lists deadtag: otherwise there is no data, not 0.

NOT here: MedicI's IABot-DB work. Its IMP batches are in Medic's metaimp/, which
pull_medic_iabotdb.py already loads. Sending them here would count them twice.

DATE = the first "push2wiki end" in runlog (UTC), never a file mtime. `midget redo` reopens
closed projects, which moves mtimes, and TSS's unique key holds the date: a new date would
make a second row, not an update. The date first sent is kept in the state file and reused.

WIKI = what follows the range in the folder name. Wikis are not listed anywhere here, new ones
are picked up as they appear:
  es              -> eswiki          a bare language is a Wikipedia
  es.wikisource   -> eswikisource    language.project
  eswikisource    -> eswikisource    a dbname (also commonswiki, wikidatawiki)
Each must be in wikinames.json (refreshed by tsssave.sh). A project whose wiki is not there is
held back with a warning, and tried again on the next run.

FINISHED = both the project and its domain have a line in MedicI's closed list,
sheep:~/mi/midb/closed.tsv (on sheep's own disk; rabbit reads it over ssh). Work of an open
domain waits, even in its closed projects. A held project has no line, so it waits too, and is
loaded once it closes. If the list can't be read, or is empty, the run stops: nothing is sent.

RE-SEND: a finished project is sent again whenever its counts change (a redo).
ext_key = "<project>:<metric>", so rows update in place. `midget redo` takes the project and
its domain off the list: what was sent stays in TSS, and is updated after they close again.

  (default)    post new and changed projects, live rollups.
  --backfill   rollups DEFERRED; afterwards rebuild_rollups.py medic_intl (py3.11 job).
  --dry-run    print totals per domain and per wiki. POST nothing, write no state.

Exit status 1 when a project was held back, so the log shows it. Stdlib only.
Token: --token-file / ~/.config/tss/token_medic_intl / $TSS_MEDIC_INTL_TOKEN.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict

import tss_http

HOST = "rabbit"   # the files are on its LOCAL disk (sheep sees them over slow NFS)
META = "/home/greenc/sharedNFS/medici/meta"
CLOSED = "mi/midb/closed.tsv"   # on sheep, from the home folder
API_DEFAULT = "https://tss.toolforge.org/api/v1"
TOKEN_FILE_DEFAULT = os.path.expanduser("~/.config/tss/token_medic_intl")
STATE_DEFAULT = os.path.expanduser("~/.config/tss/medic_intl.state")
WIKINAMES = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                         "../python/src/static/wikinames.json")

METRICS = ("pages_edited", "links_moved", "status_to_live", "status_live_added",
           "status_to_dead", "deadlink_added")
DEADTAG_METRICS = ("status_to_dead", "deadlink_added")

# Language codes whose dbname does not follow "- to _, plus wiki"
SPECIAL = {"be-tarask": "be_x_old", "nb": "no", "gsw": "als", "lzh": "zh_classical",
           "nan": "zh_min_nan", "yue": "zh_yue", "sgs": "bat_smg", "vro": "fiu_vro",
           "rup": "roa_rup"}
PROJECT_RE = re.compile(r"^(.+?)\.(\d+-\d+)\.(.+)$")

# The ids in the closed list, one "###C <TAB> id" a line (also used by pull_medic_intl_iabotdb.py)
CLOSED_SH = r'''
closed=$(ssh -n -o BatchMode=yes -o ConnectTimeout=30 sheep cat %s) || exit 3
[ -n "$closed" ] || exit 4
printf '%%s\n' "$closed" | awk -F'\t' '{print "###C\t" $1}'
''' % CLOSED

# First the ids in the closed list, as "###C <TAB> id". Then one line per folder with a
# discovered.done:
#   project <TAB> date or "-" <TAB> has medici.changes <TAB> deadtag on <TAB> the METRICS
REMOTE = CLOSED_SH + r'''
find "%s" -mindepth 3 -maxdepth 3 -name discovered.done -printf '%%h\n' | sort | gawk -b '
function changes(file, saved,    line, f, n, note) {
  while ((getline line < file) > 0) {
    n = split(line, f, " ---- ")
    if (n < 3 || !(f[1] in saved)) continue
    note = (n >= 7 ? f[7] : "")
    if (f[2] == "deadtag" && note ~ /^status set to /) { C["dead"]++; continue }
    C[f[2]]++
    if (f[2] != "move") continue
    if (note ~ /^status added/) C["added"]++
    else if (note ~ /^status .* (to .|removed)/) C["live"]++
  }
  close(file)
}
{
  dir = $0; proj = dir; sub(/^.*\//, "", proj)
  delete saved; delete C; date = "-"; has = 0; tag = 0
  while ((getline line < (dir "/discovered.done")) > 0) if (line != "") saved[line] = 1
  close(dir "/discovered.done")
  while ((getline line < (dir "/runlog")) > 0)
    if (match(line, /^push2wiki end: ([0-9]{4}-[0-9]{2}-[0-9]{2})T/, m)) { date = m[1]; break }
  close(dir "/runlog")
  while ((getline line < (dir "/medici.fixes")) > 0) if (line ~ /(^| )deadtag( |$)/) tag = 1
  close(dir "/medici.fixes")
  if ((getline line < (dir "/medici.changes")) >= 0) has = 1
  close(dir "/medici.changes")
  changes(dir "/medici.changes", saved)
  changes(dir "/medici.changes.saved", saved)
  printf "%%s\t%%s\t%%d\t%%d\t%%d\t%%d\t%%d\t%%d\t%%d\t%%d\n", proj, date, has, tag,
    length(saved), C["move"], C["live"], C["added"], C["dead"], C["deadtag"]
}
END { print "###END" }'
''' % META

_SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=30", HOST, "bash -s"]


def dbname(suffix, known):
    """The wiki part of a folder name -> dbname, or None when it is not a known wiki."""
    if suffix in known:
        return suffix
    lang, _, project = suffix.partition(".")
    if project == "wikipedia":
        project = ""
    db = SPECIAL.get(lang, lang.replace("-", "_")) + (project or "wiki")
    return db if db in known else None


def read_projects():
    """-> (closed ids, [(project, date, has_changes, deadtag_on, [counts])]). Raises when the
    closed list can't be read (rc 3), is empty (rc 4), or the answer is cut off."""
    p = subprocess.run(_SSH, input=REMOTE, stdout=subprocess.PIPE, text=True,
                       errors="replace", timeout=1800)
    lines = p.stdout.splitlines()
    if p.returncode != 0 or not lines or lines[-1] != "###END":
        raise RuntimeError(f"counting on {HOST} failed (rc={p.returncode})")
    out, closed = [], set()
    for line in lines[:-1]:
        f = line.split("\t")
        if f[0] == "###C":
            closed.add(f[1])
            continue
        if len(f) != 4 + len(METRICS):
            raise RuntimeError(f"unexpected line from {HOST}: {line[:200]}")
        out.append((f[0], f[1], f[2] == "1", f[3] == "1", [int(x) for x in f[4:]]))
    return closed, out


def select(closed, rows, known, state):
    """-> (projects, held, waiting). projects: {name: {domain, wiki, date, vals}}.
    waiting: Counter of why projects are not loaded yet."""
    projects, held, waiting = {}, [], Counter()
    for proj, date, has_changes, deadtag, counts in rows:
        if counts[0] == 0:
            continue                             # closed or not, nothing was saved
        m = PROJECT_RE.match(proj)
        if m and m.group(1) not in closed:
            waiting["domain " + m.group(1) + " open"] += 1
            continue
        if m and proj not in closed:
            waiting["project " + proj + " open or on hold"] += 1
            continue
        if date == "-":
            held.append(f"{proj}: closed, but no push2wiki end in runlog")
            continue
        wiki = dbname(m.group(3), known) if m else None
        if wiki is None:
            held.append(f"{proj}: no such wiki in wikinames.json")
            continue
        if wiki == "enwiki":
            held.append(f"{proj}: enwiki belongs to medic_enwiki")
            continue
        if not has_changes:
            held.append(f"{proj}: articles saved but no medici.changes")
            continue
        vals = dict(zip(METRICS, counts))
        if not deadtag:
            for k in DEADTAG_METRICS:
                del vals[k]
        projects[proj] = {"domain": m.group(1), "wiki": wiki, "vals": vals,
                          "date": state.get(proj, {}).get("date", date)}
    return projects, held, waiting


def load_state(path):
    if path and os.path.exists(path):
        with open(path) as fh:
            return json.load(fh)["projects"]
    return {}


def save_state(path, state):
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"projects": state}, fh, sort_keys=True)
    os.replace(tmp, path)


def resolve_token(token_file):
    path = token_file or TOKEN_FILE_DEFAULT
    if os.path.exists(path):
        with open(path) as fh:
            tok = fh.read().strip()
        if tok:
            return tok
    return os.environ.get("TSS_MEDIC_INTL_TOKEN")


def table(projects, key):
    sums, n, wikis = defaultdict(Counter), Counter(), defaultdict(set)
    for p in projects.values():
        for k in (p[key], "TOTAL"):
            sums[k].update(p["vals"])
            n[k] += 1
            wikis[k].add(p["wiki"])
    print("\n%-24s%9s%7s" % (key, "projects", "wikis") + "".join(f"{m:>19}" for m in METRICS))
    for k in sorted(sums, key=lambda k: (k == "TOTAL", -sums[k]["pages_edited"], k)):
        print("%-24s%9d%7d" % (k, n[k], len(wikis[k]))
              + "".join(f"{sums[k][m]:>19,}" for m in METRICS))


def main():
    ap = argparse.ArgumentParser(description="MedicI's edits outside enwiki -> TSS.")
    ap.add_argument("--backfill", action="store_true",
                    help="rollups DEFERRED (rebuild after); else live rollups")
    ap.add_argument("--dry-run", action="store_true",
                    help="print totals per domain and wiki, POST nothing, write no state")
    ap.add_argument("--api", default=API_DEFAULT)
    ap.add_argument("--token-file")
    ap.add_argument("--state", default=STATE_DEFAULT)
    ap.add_argument("--batch-size", type=int, default=6000)
    args = ap.parse_args()

    token = resolve_token(args.token_file)
    if not token and not args.dry_run:
        ap.error("no token (--token-file, ~/.config/tss/token_medic_intl or "
                 "$TSS_MEDIC_INTL_TOKEN)")

    with open(WIKINAMES) as fh:
        known = json.load(fh)
    state = load_state(args.state)
    projects, held, waiting = select(*read_projects(), known, state)
    todo = [p for p in sorted(projects)
            if state.get(p) != {"date": projects[p]["date"], "vals": projects[p]["vals"]}]

    def on_retry(attempt, wait, reason):
        print(f"    {reason}; retry {attempt} in {wait:.0f}s", file=sys.stderr)

    sent = 0
    if not args.dry_run:
        url = args.api + "/events" + ("?rollup=defer" if args.backfill else "")
        step = max(1, args.batch_size // len(METRICS))
        for i in range(0, len(todo), step):
            chunk = todo[i:i + step]
            events = [{"metric": m, "ts": projects[p]["date"], "value": v,
                       "entity": projects[p]["wiki"], "ext_key": f"{p}:{m}"}
                      for p in chunk for m, v in projects[p]["vals"].items()]
            tss_http.post_json(url, token, {"events": events},
                               max_retries=tss_http.BATCH_RETRIES, on_retry=on_retry)
            for p in chunk:
                state[p] = {"date": projects[p]["date"], "vals": projects[p]["vals"]}
            save_state(args.state, state)        # only after these projects landed
            sent += len(events)

    mode = "DRY RUN" if args.dry_run else ("backfill" if args.backfill else "poll")
    print(f"{mode}: {len(projects)} finished projects, {len(todo)} new or changed, "
          f"{sent} events sent, {sum(waiting.values())} not finished, {len(held)} held back")
    for why, n in sorted(waiting.items()):
        print(f"  waiting: {why} ({n})")
    if args.dry_run:
        table(projects, "domain")
        table(projects, "wiki")
    elif args.backfill and sent:
        print("Next: rebuild rollups as a python3.11 job on Toolforge "
              "(rebuild_rollups.py medic_intl)")
    for h in held:
        print(f"HELD BACK {h}", file=sys.stderr)
    return 1 if held else 0


if __name__ == "__main__":
    sys.exit(main())
