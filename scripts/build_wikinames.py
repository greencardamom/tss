#!/usr/bin/env python3
"""Build python/src/static/wikinames.json: Wikimedia dbname -> English name.

  enwiki -> "English Wikipedia", elwiktionary -> "Greek Wiktionary",
  commonswiki -> "Wikimedia Commons"

The dashboard shows these as tooltips on wiki names. The source is the public
sitematrix on meta.wikimedia.org. The file is static: re-run this script when
Wikimedia adds wikis, then deploy. Stdlib only.

Usage: build_wikinames.py [OUTFILE]   (default: python/src/static/wikinames.json)
"""
import json
import os
import sys
import urllib.request

URL = "https://meta.wikimedia.org/w/api.php?action=sitematrix&format=json&formatversion=2"
UA = "tss/1.0 (https://github.com/greencardamom/tss) python-urllib"   # WMF UA policy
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


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_OUT
    req = urllib.request.Request(URL, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        sm = json.load(r)["sitematrix"]
    names = build(sm)
    # one entry per line, sorted, so updates diff cleanly
    with open(out, "w", encoding="utf-8") as f:
        f.write("{\n" + ",\n".join(
            "  %s: %s" % (json.dumps(k), json.dumps(v, ensure_ascii=False))
            for k, v in sorted(names.items())) + "\n}\n")
    print("%d wikis -> %s" % (len(names), os.path.normpath(out)))


if __name__ == "__main__":
    main()
