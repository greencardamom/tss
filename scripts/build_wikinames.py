#!/usr/bin/env python3
"""Build python/src/static/wikinames.json: Wikimedia dbname -> English name.

  enwiki -> "English Wikipedia", elwiktionary -> "Greek Wiktionary",
  commonswiki -> "Wikimedia Commons"

The dashboard shows these as tooltips on wiki names. The source is the public
sitematrix on meta.wikimedia.org, fetched with `wikiget -U` (no direct API
calls from here: wikiget owns the User-Agent, maxlag and retries). The
sitematrix changes regularly (wikis added, closed, renamed), so tsssave.sh runs
this on every deploy (and a monthly cron runs tsssave.sh); a failure there
warns and deploys the existing file. Stdlib only.

Sanity checks run before the good file is replaced (see validate()): the
sitematrix must be internally consistent, known anchor wikis must carry their
English names, every name must look like a name, and the change against the
current file must be within the CHANGE_MAX limits. On failure nothing is
written, the candidate goes to logs/wikinames.rejected.json for inspection,
and the script exits 1. After checking a genuine large change by hand, accept
it with --force. The file is left untouched when nothing changed.

Runs on slater, in the staging copy of the repo. Not on acre (the next staging
rsync overwrites it) or Toolforge (the deployed checkout is pulled from GitHub,
never edited in place).

Usage: build_wikinames.py [--force] [OUTFILE]   (default: python/src/static/wikinames.json)
       WIKIGET=/path/to/wikiget overrides the wikiget lookup.
"""
import json
import os
import shutil
import subprocess
import sys

URL = "https://meta.wikimedia.org/w/api.php?action=sitematrix&format=json&formatversion=2"
HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT = os.path.join(HERE, "..", "python", "src", "static", "wikinames.json")
REJECTED = os.path.join(HERE, "..", "logs", "wikinames.rejected.json")   # logs/ is gitignored

# ---- sanity-check config (validate()) ----
MIN_WIKIS = 900          # 1034 on 2026-11-30; far below this = truncated fetch
MAX_NAME_LEN = 80
# known wikis whose English name must come out exactly so: catches a fetch that
# returns native-language names ("Deutsch Wikipedia") or a broken build()
ANCHORS = {
    "enwiki": "English Wikipedia", "dewiki": "German Wikipedia",
    "frwiki": "French Wikipedia", "jawiki": "Japanese Wikipedia",
    "enwiktionary": "English Wiktionary", "commonswiki": "Wikimedia Commons",
    "wikidatawiki": "Wikidata", "metawiki": "Meta-Wiki",
}
# largest change accepted against the current file, as a fraction of its size;
# normal churn is a handful of adds/closures/renames per month
CHANGE_MAX = {"added": 0.05, "removed": 0.03, "renamed": 0.05}

# sitematrix site codes -> project names (its own 'sitename' can be localized)
PROJECTS = {
    "wiki": "Wikipedia", "wiktionary": "Wiktionary", "wikibooks": "Wikibooks",
    "wikinews": "Wikinews", "wikiquote": "Wikiquote", "wikisource": "Wikisource",
    "wikiversity": "Wikiversity", "wikivoyage": "Wikivoyage",
}
# specials whose sitematrix 'sitename' is wrong or unhelpful
SPECIAL_FIX = {"wikidatawiki": "Wikidata", "sourceswiki": "Multilingual Wikisource"}
# wikis IABot serves that the sitematrix doesn't list (aliases, non-Wikimedia)
EXTRA = {
    "nbwiki": "Norwegian Bokmål Wikipedia",          # alias of nowiki
    "allthetropeswiki": "All The Tropes",
    "everybodywiki-en_": "EverybodyWiki (English)",
    "everybodywiki-sv_": "EverybodyWiki (Swedish)",
    "mdwiki_wiki": "WikiProjectMed (mdwiki.org)",
}


def build(sm):
    names = {}
    for key, lang in sm.items():
        if not key.isdigit():
            continue
        langname = lang.get("localname") or lang.get("name") or lang.get("code")
        for s in lang.get("site", []):
            proj = PROJECTS.get(s.get("code"), s.get("sitename", ""))
            names[s["dbname"]] = (langname + " " + proj).strip()
    for s in sm.get("specials", []):
        if s.get("private"):
            continue
        names[s["dbname"]] = SPECIAL_FIX.get(s["dbname"], s.get("sitename") or s["dbname"])
    for k, v in EXTRA.items():
        names.setdefault(k, v)
    return names


def find_wikiget():
    for cand in (os.environ.get("WIKIGET"), shutil.which("wikiget"),
                 os.path.expanduser("~/scripts/wikiget")):
        if cand and os.access(cand, os.X_OK):
            return cand
    sys.exit("build_wikinames: wikiget not found (set WIKIGET=/path/to/wikiget)")


def fetch_sitematrix():
    wg = find_wikiget()
    r = subprocess.run([wg, "-U", URL], capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        sys.exit("build_wikinames: wikiget exited %d: %s" % (r.returncode, r.stderr.strip()))
    try:
        sm = json.loads(r.stdout)["sitematrix"]
    except (ValueError, KeyError) as e:
        sys.exit("build_wikinames: unexpected wikiget output (%s): %.200s" % (e, r.stdout))
    if not any(k.isdigit() for k in sm):
        sys.exit("build_wikinames: sitematrix has no language entries; not writing")
    return sm


def validate(sm, names, old):
    """Return a list of problems; empty means names is safe to write over old."""
    bad = []
    langs = [k for k in sm if k.isdigit()]
    nsites = sum(len(sm[k].get("site", [])) for k in langs) + len(sm.get("specials", []))
    if sm.get("count") != nsites:
        bad.append("sitematrix count=%s but it lists %d sites (partial response?)"
                   % (sm.get("count"), nsites))
    if not sm.get("specials"):
        bad.append("sitematrix has no specials")
    if len(names) < MIN_WIKIS:
        bad.append("%d wikis, below MIN_WIKIS=%d" % (len(names), MIN_WIKIS))
    for k, v in ANCHORS.items():
        if names.get(k) != v:
            bad.append("anchor %s = %r, expected %r" % (k, names.get(k), v))
    odd = [k for k, v in names.items()
           if not isinstance(v, str) or not v.strip() or v == k
           or len(v) > MAX_NAME_LEN or any(ord(c) < 32 for c in v)]
    # a language wiki named just "Wikipedia" lost its language part (blank localname)
    bare = set(PROJECTS.values())
    odd += [s["dbname"] for k in langs for s in sm[k].get("site", [])
            if names.get(s["dbname"]) in bare]
    if odd:
        bad.append("%d names empty, too long, equal to the code, missing the language "
                   "or with control characters, e.g. %s"
                   % (len(odd), ", ".join(sorted(set(odd))[:5])))
    if old:
        delta = {"added": [k for k in names if k not in old],
                 "removed": [k for k in old if k not in names],
                 "renamed": [k for k in names if k in old and names[k] != old[k]]}
        for kind, keys in sorted(delta.items()):
            limit = int(CHANGE_MAX[kind] * len(old))
            if len(keys) > limit:
                bad.append("%d %s (limit %d = %d%% of %d), e.g. %s"
                           % (len(keys), kind, limit, CHANGE_MAX[kind] * 100,
                              len(old), ", ".join(sorted(keys)[:5])))
    return bad


def render(names):
    # one entry per line, sorted, so updates diff cleanly
    return "{\n" + ",\n".join(
        "  %s: %s" % (json.dumps(k), json.dumps(v, ensure_ascii=False))
        for k, v in sorted(names.items())) + "\n}\n"


def main():
    args = sys.argv[1:]
    force = "--force" in args
    args = [a for a in args if a != "--force"]
    out = args[0] if args else DEFAULT_OUT
    sm = fetch_sitematrix()
    names = build(sm)
    text = render(names)
    old = None
    if os.path.exists(out):
        with open(out, encoding="utf-8") as f:
            old_text = f.read()
        if old_text == text:
            print("%d wikis, unchanged: %s" % (len(names), os.path.normpath(out)))
            return
        try:
            old = json.loads(old_text)
        except ValueError:
            old = None      # current file is itself broken: any valid build beats it
    problems = validate(sm, names, old)
    if problems and not force:
        try:
            os.makedirs(os.path.dirname(REJECTED), exist_ok=True)
            with open(REJECTED, "w", encoding="utf-8") as f:
                f.write(text)
            where = " Candidate saved to %s." % os.path.normpath(REJECTED)
        except OSError:
            where = ""
        sys.exit("build_wikinames: sanity check failed, %s NOT updated:\n  - %s\n"
                 "  Inspect, then re-run with --force if the change is genuine.%s"
                 % (os.path.normpath(out), "\n  - ".join(problems), where))
    if problems:
        print("--force: writing despite: " + "; ".join(problems))
    tmp = out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, out)
    if old:
        added = sorted(set(names) - set(old))
        removed = sorted(set(old) - set(names))
        renamed = sorted(k for k in names if k in old and names[k] != old[k])
        print("%d wikis -> %s (+%d added, -%d removed, %d renamed)"
              % (len(names), os.path.normpath(out), len(added), len(removed), len(renamed)))
        for label, keys in (("added", added), ("removed", removed), ("renamed", renamed)):
            if keys:
                print("  %s: %s" % (label, ", ".join(keys[:20]) + (" ..." if len(keys) > 20 else "")))
    else:
        print("%d wikis -> %s" % (len(names), os.path.normpath(out)))


if __name__ == "__main__":
    main()
