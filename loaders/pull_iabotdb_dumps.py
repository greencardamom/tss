#!/usr/bin/env python3
"""pull_iabotdb_dumps.py - IABot database snapshot stats -> TSS (source 'iabotdb_dumps').

A GAUGE source, sibling of numberofurl: point-in-time LEVELS of the IABot URL database
("on dump date D, the DB held N URLs with status S / archived at provider P").
value_type=gauge, default_agg=last, no entity (the DB is global).

Runs on SLATER (cron). Reads the per-dump stats TSVs on rabbit that WaybackMedic's
iabotdb_dumpstats_cron.awk writes (authority sheep:~/Medic/scripts):

    rabbit:~/sharedNFS/medic/metaimp/dat/dumpstats/imp<YYYYMMDD><a|md>.dat.tsv

impdump makes a new a/md pair about every 45 days; the two halves land days apart.
  a  = URLs with NO archive URL  -> noarch_urls, noarch_<status>
  md = URLs WITH an archive URL  -> arch_urls, arch_<status>, arch_<prov>, arch_<prov>_<status>
  both halves of a date present  -> total_urls
A date with only an md dump (2017-2018, 2019-10-27) loads md metrics only: a gap, not a dip.
Every metric of a dump's type is posted, zeros included, so series are continuous.

TSV lines are "kind<TAB>key<TAB>count" (meta/total/status/host/sh/reject); hosts are RAW.
Grouping hosts into providers happens HERE (PROVIDERS), so a regrouping never needs the
expensive re-parse on rabbit. Unknown hosts fall into 'other' (listed by --dry-run), so a
new host can never 422 a batch. An unknown STATUS is fatal: it needs new metrics in seed.sql.
Status slugs: the DB's blacklisted/whitelisted are named permadead/permalive here.

Checks per TSV before posting: the file names itself; statuses sum to the total; for md,
hosts and status x host sum to the total.

Modes:
  (default)      post TSVs not yet loaded (state file), deferred; then API gauge rebuild.
  --dry-run      parse + check everything; per-dump table, provider totals, 'other' hosts.
                 POST nothing, write no state.
  --hosts        every raw host across all dumps with its provider (to maintain PROVIDERS).
  --print-seed   the seed.sql block (source + metrics), generated from the tables below,
                 so seed.sql and this loader cannot drift. Apply on Toolforge BEFORE posting
                 a new metric (the API 422s a batch with an unknown slug).
  --no-rebuild   post deferred, skip the rebuild.

Idempotent (ext_key = "<date>:<metric>"). Remote read uses `ssh rabbit bash -s` (rabbit's
login shell is tcsh). Token: --token / --token-file / ~/.config/tss/token_iabotdb_dumps /
$TSS_IABOTDB_DUMPS_TOKEN. Stdlib only.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict

import tss_http

SOURCE = "iabotdb_dumps"
HOST = "rabbit"
DUMPSTATS = "/home/greenc/sharedNFS/medic/metaimp/dat/dumpstats"   # rabbit-local
API_DEFAULT = "https://tss.toolforge.org/api/v1"
TOKEN_FILE_DEFAULT = os.path.expanduser("~/.config/tss/token_iabotdb_dumps")
STATE_DEFAULT = os.path.expanduser("~/.config/tss/iabotdb_dumps.state")

# raw DB status -> (slug, label). Order = display order.
STATUSES = [
    ("alive",       "alive",     "alive"),
    ("dead",        "dead",      "dead"),
    ("dying",       "dying",     "dying"),
    ("unknown",     "unknown",   "unknown"),
    ("paywalled",   "paywalled", "paywalled"),
    ("blacklisted", "permadead", "permadead"),
    ("whitelisted", "permalive", "permalive"),
]
STATUS_SLUG = {raw: slug for raw, slug, _ in STATUSES}

# provider slug, label, host domains (a host matches a domain exactly or as a subdomain).
# Six first-class providers; everything else (wikiwix, megalodon, national libraries, ...)
# is 'other' (GreenC, 2026-12-04). 'other' gets the full status breakdown too, so for each
# status the provider rows sum to arch_<status>. The raw per-host counts stay in the
# TSVs, so splitting a provider out of 'other' later is: add it here, re-seed, clear the
# state file, re-post. No re-parse on rabbit.
PROVIDERS = [
    ("wayback",      "Wayback Machine (archive.org)",  ["archive.org"]),
    ("archivetoday", "archive.today",                  ["archive.today", "archive.is", "archive.li",
                                                        "archive.fo", "archive.ph", "archive.vn",
                                                        "archive.md"]),
    ("archiveit",    "Archive-It",                     ["archive-it.org"]),
    ("webcite",      "WebCite",                        ["webcitation.org"]),
    ("permacc",      "Perma.cc",                       ["perma.cc", "perma-archives.org"]),
    ("ghostarchive", "Ghostarchive",                   ["ghostarchive.org"]),
    ("wikiwix",      "Wikiwix",                        ["wikiwix.com"]),
    ("other",        "Other archive hosts",            []),
]

_FNAME = re.compile(r"^imp(\d{4})(\d{2})(\d{2})(a|md)\.dat\.tsv$")


def provider_of(host):
    for slug, _label, domains in PROVIDERS:
        for d in domains:
            if host == d or host.endswith("." + d):
                return slug
    return "other"


# --- metric table (drives both the events and --print-seed) ----------------

def metric_table():
    """[(slug, label, category)] for every metric of the source."""
    m = [("total_urls",  "URLs in the IABot database",           "Totals"),
         ("noarch_urls", "URLs without an archive URL",          "Totals"),
         ("arch_urls",   "URLs with an archive URL",             "Totals")]
    for _raw, s, lab in STATUSES:
        m.append((f"noarch_{s}", f"No archive URL: {lab}", "No archive URL by status"))
    for _raw, s, lab in STATUSES:
        m.append((f"arch_{s}", f"Has archive URL: {lab}", "Has archive URL by status"))
    for p, plab, _d in PROVIDERS:
        m.append((f"arch_{p}", f"Archive URLs at {plab}", "Archive provider"))
    for p, plab, _d in PROVIDERS:
        for _raw, s, lab in STATUSES:
            m.append((f"arch_{p}_{s}", f"Archive URLs at {plab}: {lab}", "Archive provider by status"))
    return m


def print_seed():
    print(f"""-- ----------------------------------------------------------------------------
-- Source: {SOURCE}  (IABot URL database snapshots; gauge). GENERATED by
--   loaders/pull_iabotdb_dumps.py --print-seed : edit the loader's tables, not this block.
--   Point-in-time levels of the IABot DB from impdump's dumps (about every 45 days):
--   URL totals, URLs by status, and archive URLs by provider and provider x status.
--   Stats TSVs come from WaybackMedic's iabotdb_dumpstats (rabbit). Load deferred + rebuild.
-- ----------------------------------------------------------------------------
INSERT INTO source (slug, name, description, ref_url_tpl)
VALUES (
    '{SOURCE}',
    'Internet Archive Bot DB stats',
    'Snapshots of the IABot URL database (from impdump dumps, ~45 days apart since 2017): URLs by status, archive URLs by provider.',
    NULL
)
ON DUPLICATE KEY UPDATE
    name        = VALUES(name),
    description = VALUES(description),
    ref_url_tpl = VALUES(ref_url_tpl);

SET @iad = (SELECT source_id FROM source WHERE slug = '{SOURCE}');

-- All gauge / 'last', unit urls.
INSERT INTO metric (source_id, slug, label, unit, value_type, default_agg, category) VALUES""")
    rows = [f"    (@iad, '{s}', '{lab}', 'urls', 'gauge', 'last', '{cat}')"
            for s, lab, cat in metric_table()]
    print(",\n".join(rows))
    print("""ON DUPLICATE KEY UPDATE
    label       = VALUES(label),
    unit        = VALUES(unit),
    value_type  = VALUES(value_type),
    default_agg = VALUES(default_agg),
    category    = VALUES(category);""")


# --- read + check the stats TSVs --------------------------------------------

_REMOTE = r"""
for f in %s/imp*.dat.tsv; do
  [ -e "$f" ] || continue
  printf '###F\t%%s\n' "$(basename "$f")"
  cat "$f"
done
""" % DUMPSTATS


def iter_tsvs_ssh():
    p = subprocess.Popen(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=30", HOST, "bash -s"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, errors="replace")
    p.stdin.write(_REMOTE)
    p.stdin.close()
    name, lines = None, []
    for line in p.stdout:
        if line.startswith("###F\t"):
            if name is not None:
                yield name, lines
            name, lines = line.rstrip("\n").split("\t", 1)[1], []
        else:
            lines.append(line)
    if name is not None:
        yield name, lines
    p.wait()
    if p.returncode != 0:
        raise RuntimeError(f"ssh stats stream failed (rc={p.returncode})")


def parse_tsv(name, lines):
    """-> dict(date, type, total, status{raw:n}, host{h:n}, sh{(raw,h):n}, meta{}). Raises on a bad file."""
    m = _FNAME.match(name)
    if not m:
        raise ValueError(f"{name}: unexpected stats file name")
    d = {"name": name, "date": f"{m[1]}-{m[2]}-{m[3]}", "type": m[4], "total": None,
         "status": Counter(), "host": Counter(), "sh": Counter(), "meta": {}}
    for line in lines:
        f = line.rstrip("\n").split("\t")
        if len(f) != 3:
            raise ValueError(f"{name}: bad line {line!r}")
        kind, key, val = f
        if kind == "meta":
            d["meta"][key] = val
            continue
        n = int(val)
        if kind == "total" and key == "urls":
            d["total"] = n
        elif kind == "status":
            d["status"][key] += n
        elif kind == "host":
            d["host"][key] += n
        elif kind == "sh":
            st, h = key.split("|", 1)
            d["sh"][(st, h)] += n
        elif kind == "reject":
            d["meta"]["reject"] = val
        else:
            raise ValueError(f"{name}: unknown kind {kind!r}")

    if d["meta"].get("file") != name[:-len(".tsv")] + ".COMPLETE":
        raise ValueError(f"{name}: names itself {d['meta'].get('file')!r}")
    if d["meta"].get("date") != d["date"] or d["meta"].get("type") != d["type"]:
        raise ValueError(f"{name}: meta date/type disagree with the file name")
    if not d["total"]:
        raise ValueError(f"{name}: no total")
    unknown = sorted(set(d["status"]) - set(STATUS_SLUG))
    if unknown:
        raise ValueError(f"{name}: unknown status {unknown} - add it to STATUSES and seed.sql")
    if sum(d["status"].values()) != d["total"]:
        raise ValueError(f"{name}: statuses sum {sum(d['status'].values())} != total {d['total']}")
    if d["type"] == "md":
        for what in ("host", "sh"):
            if sum(d[what].values()) != d["total"]:
                raise ValueError(f"{name}: {what} sum {sum(d[what].values())} != total {d['total']}")
    return d


# --- events -------------------------------------------------------------------

def values_for(d):
    """{metric slug: value} for one dump, zeros included."""
    v = {}
    if d["type"] == "a":
        v["noarch_urls"] = d["total"]
        for raw, s, _ in STATUSES:
            v[f"noarch_{s}"] = d["status"].get(raw, 0)
        return v
    v["arch_urls"] = d["total"]
    for raw, s, _ in STATUSES:
        v[f"arch_{s}"] = d["status"].get(raw, 0)
    for p, _l, _d in PROVIDERS:
        v[f"arch_{p}"] = 0
        for _raw, s, _ in STATUSES:
            v[f"arch_{p}_{s}"] = 0
    for h, n in d["host"].items():
        v[f"arch_{provider_of(h)}"] += n
    for (raw, h), n in d["sh"].items():
        v[f"arch_{provider_of(h)}_{STATUS_SLUG[raw]}"] += n
    return v


def events(date, values):
    return [{"metric": slug, "ts": date, "value": n, "ext_key": f"{date}:{slug}"}
            for slug, n in sorted(values.items())]


def resolve_token(args):
    if args.token:
        return args.token
    path = args.token_file or TOKEN_FILE_DEFAULT
    if os.path.exists(path):
        tok = open(path).read().strip()
        if tok:
            return tok
    return os.environ.get("TSS_IABOTDB_DUMPS_TOKEN")


def load_done(path):
    if path and os.path.exists(path):
        return set(json.load(open(path)).get("done", []))
    return set()


def save_done(path, done):
    if not path:
        return
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"done": sorted(done)}, fh)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description="IABot DB snapshot stats (gauge) -> TSS.")
    ap.add_argument("--api", default=API_DEFAULT)
    ap.add_argument("--token")
    ap.add_argument("--token-file")
    ap.add_argument("--state", default=STATE_DEFAULT)
    ap.add_argument("--batch-size", type=int, default=10000)
    ap.add_argument("--no-rebuild", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--hosts", action="store_true")
    ap.add_argument("--print-seed", action="store_true")
    args = ap.parse_args()

    if args.print_seed:
        print_seed()
        return

    dumps = [parse_tsv(n, ls) for n, ls in iter_tsvs_ssh()]
    if not dumps:
        print("no stats TSVs on rabbit yet")
        return
    bydate = defaultdict(dict)
    for d in dumps:
        bydate[d["date"]][d["type"]] = d

    if args.hosts:
        tot, first = Counter(), {}
        for d in dumps:
            for h, n in d["host"].items():
                tot[h] += n
                first.setdefault(h, d["date"])
        print(f"{'host':45} {'provider':13} {'urls (all dumps)':>16}  first seen")
        for h, n in tot.most_common():
            print(f"{h[:45]:45} {provider_of(h):13} {n:>16,}  {first[h]}")
        return

    # per date: the a and md values (+ total_urls when both halves exist)
    plan = []          # (state key, date, values)
    for date in sorted(bydate):
        halves = bydate[date]
        for t in ("md", "a"):
            if t in halves:
                plan.append((halves[t]["name"], date, values_for(halves[t])))
        if "a" in halves and "md" in halves:
            plan.append((f"total:{date}", date, {"total_urls": halves["a"]["total"] + halves["md"]["total"]}))

    if args.dry_run:
        print(f"{'date':10} {'a (noarch)':>12} {'md (arch)':>12} {'total':>12}  rejects a/md")
        for date in sorted(bydate):
            h = bydate[date]
            a, md = h.get("a"), h.get("md")
            print(f"{date:10} {a['total'] if a else '-':>12} {md['total'] if md else '-':>12} "
                  f"{(a['total'] + md['total']) if a and md else '-':>12}  "
                  f"{a['meta'].get('reject') if a else '-'}/{md['meta'].get('reject') if md else '-'}")
        last = max(d["date"] for d in dumps if d["type"] == "md")
        lv = values_for(bydate[last]["md"])
        print(f"\nproviders in the latest md dump ({last}):")
        for p, plab, _d in PROVIDERS:
            print(f"  {p:13} {lv[f'arch_{p}']:>12,}  {plab}")
        other = Counter()
        for d in dumps:
            for h, n in d["host"].items():
                if provider_of(h) == "other":
                    other[h] += n
        print(f"\n'other' hosts across all dumps: {len(other)} hosts, {sum(other.values()):,} urls; top 25:")
        for h, n in other.most_common(25):
            print(f"  {n:>10,}  {h}")
        nev = sum(len(v) for _k, _d, v in plan)
        print(f"\n{len(dumps)} TSVs, {len(bydate)} dates, {nev} events would be posted; "
              f"{len(metric_table())} metrics defined")
        return

    token = resolve_token(args)
    if not token:
        ap.error("no token (--token, --token-file, ~/.config/tss/token_iabotdb_dumps, "
                 "or $TSS_IABOTDB_DUMPS_TOKEN)")
    done = load_done(args.state)

    def on_retry(attempt, wait, reason):
        print(f"    {reason}; retry {attempt} in {wait:.0f}s", file=sys.stderr)

    todo = [(k, date, v) for k, date, v in plan if k not in done]
    if not todo:
        print("nothing new to post")
        return
    evs = [e for _k, date, v in todo for e in events(date, v)]
    url = args.api + "/events?rollup=defer"
    for i in range(0, len(evs), args.batch_size):
        tss_http.post_json(url, token, {"events": evs[i:i + args.batch_size]},
                           max_retries=tss_http.BATCH_RETRIES, on_retry=on_retry)
    print(f"posted {len(evs)} events for {len(todo)} item(s): " + ", ".join(k for k, _d, _v in todo))

    if args.no_rebuild:
        print(f"rollups NOT rebuilt (--no-rebuild): POST {args.api}/sources/{SOURCE}/rebuild-rollups")
    else:
        tss_http.post_json(args.api + f"/sources/{SOURCE}/rebuild-rollups", token, {},
                           max_retries=tss_http.BATCH_RETRIES, on_retry=on_retry)
        print("rollups rebuilt")

    done.update(k for k, _d, _v in todo)
    save_done(args.state, done)


if __name__ == "__main__":
    main()
