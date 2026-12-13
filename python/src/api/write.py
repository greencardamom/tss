"""Write endpoints: event ingestion and rollup rebuild (per-source token).

Sources and metrics are registered with SQL (sql/seed.sql) and write tokens are
managed with manage_tokens.py, both run on Toolforge. The HTTP registration
endpoints and their admin token were removed (SCOPE-SECURITY §8)."""
import datetime
import json
import math
import re

from flask import Blueprint, current_app, request, jsonify, g

import config
import rollup
from auth import require_source_token
from db import get_db

bp = Blueprint("write", __name__)

# Column limits from sql/schema.sql (event table). Checked here so bad input is a 422 that
# names the event, not a database error (500) that rolls back the whole batch (C6).
MAX_ENTITY, MAX_REF_ID, MAX_EXT_KEY, MAX_DIMS_BYTES = 64, 64, 120, 4096
# DECIMAL(20,4): up to 16 digits before the point, 4 after.
_NUM_STR = re.compile(r"-?\d{1,16}(\.\d{1,4})?")


@bp.before_request
def _deny_by_default():
    """Every route in this blueprint writes, so every one must carry require_source_token.
    A route added without it is refused rather than left open."""
    view = current_app.view_functions.get(request.endpoint)
    if view is not None and not getattr(view, "tss_auth", False):
        current_app.logger.error("write route %s has no auth decorator; refused",
                                 request.endpoint)
        return jsonify(error="forbidden"), 403


def _value(v):
    """Event value as int/float/str for DECIMAL(20,4), or None if unusable."""
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v if abs(v) < 10 ** 16 else None
    if isinstance(v, float):
        return v if math.isfinite(v) and abs(v) < 1e16 else None
    if isinstance(v, str) and _NUM_STR.fullmatch(v):
        return v
    return None


def _text(v, maxlen, required=False):
    """(value, ok): a str/int field within maxlen; None allowed unless required."""
    if v is None:
        return None, not required
    if isinstance(v, bool) or not isinstance(v, (str, int)):
        return None, False
    v = str(v)
    if (required and not v) or len(v) > maxlen:
        return None, False
    return v, True


def _metric_map(cur, source_id):
    cur.execute("SELECT metric_id, slug FROM metric WHERE source_id=%s", (source_id,))
    return {r["slug"]: r["metric_id"] for r in cur.fetchall()}


@bp.post("/events")
@require_source_token
def post_events():
    src = g.source
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not isinstance(body.get("events"), list):
        return jsonify(error="body must be {\"events\": [...]}"), 400

    events = body["events"]
    if not events:
        return jsonify(written=0, source=src["slug"])
    if len(events) > config.MAX_BATCH:
        return jsonify(error=f"batch too large (max {config.MAX_BATCH})"), 400

    db = get_db()
    cur = db.cursor()
    mmap = _metric_map(cur, src["source_id"])

    rows, affected = [], set()
    for i, e in enumerate(events):
        if not isinstance(e, dict):
            return jsonify(error=f"event {i} is not an object"), 422
        try:
            metric_slug = e["metric"]
            ts = e["ts"]
            value = e["value"]
            ext_key = e["ext_key"]
        except KeyError as missing:
            return jsonify(error=f"event {i} missing field {missing}"), 422

        mid = mmap.get(metric_slug) if isinstance(metric_slug, str) else None
        if not mid:
            return jsonify(error=f"event {i}: unknown metric '{metric_slug}'"), 422
        try:
            d = datetime.date.fromisoformat(ts)
        except (ValueError, TypeError):
            return jsonify(error=f"event {i}: ts must be YYYY-MM-DD"), 422

        value = _value(value)
        if value is None:
            return jsonify(error=f"event {i}: value must be a number "
                                 "(at most 16 digits before the point, 4 after)"), 422
        ext_key, ok = _text(ext_key, MAX_EXT_KEY, required=True)
        if not ok:
            return jsonify(error=f"event {i}: ext_key must be a non-empty string "
                                 f"of at most {MAX_EXT_KEY} characters"), 422
        entity, ok = _text(e.get("entity"), MAX_ENTITY)
        if not ok:
            return jsonify(error=f"event {i}: entity must be a string "
                                 f"of at most {MAX_ENTITY} characters"), 422
        ref_id, ok = _text(e.get("ref_id"), MAX_REF_ID)
        if not ok:
            return jsonify(error=f"event {i}: ref_id must be a string "
                                 f"of at most {MAX_REF_ID} characters"), 422
        dims = e.get("dims")
        if dims is not None and not isinstance(dims, dict):
            return jsonify(error=f"event {i}: dims must be an object"), 422
        dims_json = json.dumps(dims) if dims is not None else None
        if dims_json is not None and len(dims_json.encode("utf-8")) > MAX_DIMS_BYTES:
            return jsonify(error=f"event {i}: dims larger than {MAX_DIMS_BYTES} bytes"), 422

        # Store the date as parsed, not the raw string: fromisoformat also accepts
        # forms MariaDB reads differently or rejects, e.g. 20261201 or 2026-W49-1 (C8).
        rows.append(
            (src["source_id"], mid, entity, d.isoformat(), value, ref_id, dims_json, ext_key)
        )
        affected.add((mid, entity, d))

    # Bulk loads pass ?rollup=defer to skip per-batch recompute; the caller then
    # rebuilds rollups once at the end (rebuild_source / rebuild-rollups endpoint).
    defer = request.args.get("rollup") == "defer"

    try:
        cur.executemany(
            "INSERT INTO event "
            "(source_id, metric_id, entity, ts, value, ref_id, dims, ext_key) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s) "
            "ON DUPLICATE KEY UPDATE metric_id=VALUES(metric_id), entity=VALUES(entity), "
            "value=VALUES(value), ref_id=VALUES(ref_id), dims=VALUES(dims)",
            rows,
        )
        if not defer:
            rollup.recompute(cur, src["source_id"], affected)
        db.commit()
    except Exception:
        db.rollback()
        raise

    return jsonify(written=len(rows), source=src["slug"], rollup="deferred" if defer else "updated")


@bp.post("/sources/<slug>/rebuild-rollups")
@require_source_token
def rebuild_rollups(slug):
    """Full rollup rebuild for the authenticated source.

    Convenient for small sources; for a large initial backfill prefer running
    python/src/rebuild_rollups.py on Toolforge so it can't hit the HTTP timeout.
    """
    if g.source["slug"] != slug:
        return jsonify(error="token does not match source"), 403
    db = get_db()
    cur = db.cursor()
    rollup.rebuild_source(cur, g.source["source_id"])
    db.commit()
    return jsonify(source=slug, status="rollups rebuilt")
