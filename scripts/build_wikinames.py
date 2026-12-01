#!/usr/bin/env python3
"""Build python/src/static/wikinames.json: Wikimedia dbname -> English name.

  enwiki -> "English Wikipedia", elwiktionary -> "Greek Wiktionary",
  commonswiki -> "Wikimedia Commons"

The dashboard shows these as tooltips on wiki names. The source is the public
sitematrix on meta.wikimedia.org, fetched with `wikiget -U` (no direct API
calls from here: wikiget owns the User-Agent, maxlag and retries). The
sitematrix changes regularly (wikis added, closed, renamed), so tsssave.sh runs
this on every deploy; a failure there warns and deploys the existing file.
It leaves the file untouched when nothing changed, and refuses to write if the
wiki count drops more than 10%. Stdlib only.

Runs on slater, in the staging copy of the repo. Not on acre (the next staging
rsync overwrites it) or Toolforge (the deployed checkout is pulled from GitHub,
never edited in place).

Usage: build_wikinames.py [OUTFILE]   (default: python/src/static/wikinames.json)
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


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_OUT
    names = build(fetch_sitematrix())
    # one entry per line, sorted, so updates diff cleanly
    text = "{\n" + ",\n".join(
        "  %s: %s" % (json.dumps(k), json.dumps(v, ensure_ascii=False))
        for k, v in sorted(names.items())) + "\n}\n"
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
            old = None
    # runs unattended from tsssave.sh: a short sitematrix must not wipe out names
    if old and len(names) < 0.9 * len(old):
        sys.exit("build_wikinames: %d wikis vs %d in %s (>10%% drop); not writing"
                 % (len(names), len(old), out))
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
    else:
        print("%d wikis -> %s" % (len(names), os.path.normpath(out)))


if __name__ == "__main__":
    main()
