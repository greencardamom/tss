"""Dashboard front-end (server side).

Serves the dashboard page ("/") and the Developer API page ("/api"). All rendering of data (grids, charts) happens
client-side in static/tss.js by calling the public read API (/api/v1/*); this route
only ships the shell + bootstraps the chosen locale's message catalog into the page
(so there's no flash of untranslated text and no extra round-trip).

NOTE: the dashboard currently reads the *public* read API and is itself unauthenticated
-- fine for evaluating the UI. Gating it behind login/OAuth is a separate later layer.
"""
import json
import os

from flask import Blueprint, render_template, request

import i18n

bp = Blueprint("web", __name__)

_ANALYSIS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "analysis.json")


def _analysis():
    """Curated Analysis-house questions (config). Empty list if missing/broken."""
    try:
        with open(_ANALYSIS_PATH, encoding="utf-8") as fh:
            return json.load(fh).get("questions", [])
    except (OSError, ValueError):
        return []


@bp.get("/")
def dashboard():
    langs = i18n.available() or ["en"]
    lang = request.args.get("lang", "en")
    if lang not in langs:
        lang = "en"
    return render_template("dashboard.html", lang=lang, langs=langs,
                           catalog=i18n.catalog(lang), analysis=_analysis())


# The Developer API page ("/api"): one entry per public endpoint. Text lives in
# messages/<lang>.json (api.ep.<id> for the endpoint, api.p.<param> for a
# parameter), so this list is structure only. `example` is a path with
# {source} {metric} {date} placeholders that static/api.js fills from /catalog,
# so every "Try it" link points at real data. Keep it in step with api/read.py.
_ENDPOINTS = [
    {"id": "health", "path": "/health", "params": [], "example": "/health"},
    {"id": "sources", "path": "/sources", "params": [], "example": "/sources"},
    {"id": "metrics", "path": "/sources/<source>/metrics", "params": [],
     "example": "/sources/{source}/metrics"},
    {"id": "entities", "path": "/sources/<source>/entities",
     "params": [("metric", False, "")],
     "example": "/sources/{source}/entities?metric={metric}"},
    {"id": "catalog", "path": "/catalog", "params": [], "example": "/catalog"},
    {"id": "series", "path": "/series",
     "params": [("source", True, ""), ("metric", True, ""), ("entity", False, "_all"),
                ("grain", False, "day"), ("from", False, ""), ("to", False, "")],
     "example": "/series?source={source}&metric={metric}&entity=_all&grain=year"},
    {"id": "grid", "path": "/grid",
     "params": [("source", True, ""), ("metric", True, ""), ("grain", False, "year"),
                ("from", False, ""), ("to", False, "")],
     "example": "/grid?source={source}&metric={metric}&grain=year"},
    {"id": "events", "path": "/events",
     "params": [("source", True, ""), ("metric", True, ""), ("date", True, ""),
                ("entity", False, ""), ("page", False, "1"), ("limit", False, "100")],
     "example": "/events?source={source}&metric={metric}&date={date}&limit=10"},
]


def _lang():
    langs = i18n.available() or ["en"]
    lang = request.args.get("lang", "en")
    return (lang if lang in langs else "en"), langs


@bp.get("/api")
def api_page():
    lang, langs = _lang()
    return render_template("api.html", lang=lang, langs=langs,
                           catalog=i18n.catalog(lang), endpoints=_ENDPOINTS)
