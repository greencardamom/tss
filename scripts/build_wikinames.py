#!/usr/bin/env python3
"""Build python/src/static/wikinames.json: Wikimedia dbname -> English name.

  enwiki -> "English Wikipedia", elwiktionary -> "Greek Wiktionary",
  commonswiki -> "Wikimedia Commons"

The dashboard shows these as tooltips on wiki names. The source is the public
sitematrix on meta.wikimedia.org, fetched with `wikiget -U` (no direct API
calls from here: wikiget owns the User-Agent, maxlag and retries). The file is
static: re-run this script when Wikimedia adds wikis, then deploy. Stdlib only.

Run it on slater, in the staging copy of the repo, then ./tsssave.sh. Not on
acre (the next staging rsync overwrites it) or Toolforge (the deployed checkout
is pulled from GitHub, never edited in place).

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
    with open(out, "w", encoding="utf-8") as f:
        f.write("{\n" + ",\n".join(
            "  %s: %s" % (json.dumps(k), json.dumps(v, ensure_ascii=False))
            for k, v in sorted(names.items())) + "\n}\n")
    print("%d wikis -> %s" % (len(names), os.path.normpath(out)))


if __name__ == "__main__":
    main()
