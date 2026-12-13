"""Tarb Stats Server (TSS) — WSGI entry point.

Toolforge's python webservice imports the module-level `app` from this file
(located at ~/www/python/src/app.py).
"""
import gzip
import os
import sys

# Ensure this directory is importable (so `import db`, `from api... ` work
# regardless of how the WSGI server invokes us).
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import pymysql
from flask import Flask, jsonify, request
from werkzeug.exceptions import HTTPException

import config
from db import DBUnavailable, close_db
from api.read import bp as read_bp
from api.write import bp as write_bp
from web import bp as web_bp

API_PREFIX = "/api/v1"


def create_app():
    app = Flask(__name__)
    app.url_map.strict_slashes = False

    app.register_blueprint(read_bp, url_prefix=API_PREFIX)
    app.register_blueprint(write_bp, url_prefix=API_PREFIX)
    app.register_blueprint(web_bp)            # dashboard at "/"

    @app.get(f"{API_PREFIX}")
    def api_index():
        return jsonify(service="Tarb Stats Server", api=API_PREFIX)

    @app.get(f"{API_PREFIX}/health")
    def health():
        return jsonify(status="ok")

    app.config["MAX_CONTENT_LENGTH"] = config.MAX_BODY_BYTES

    @app.errorhandler(413)
    def too_large(_e):
        return jsonify(error="request body too large (max %d MB)" % (config.MAX_BODY_BYTES // 1048576)), 413

    @app.errorhandler(404)
    def not_found(_e):
        return jsonify(error="not found"), 404

    @app.errorhandler(500)
    def server_error(_e):
        return jsonify(error="internal server error"), 500

    # Any other HTTP error (405, 400 from a bad body, ...) under the API answers JSON like
    # the handlers above, not Werkzeug's HTML page. Dashboard pages keep the default.
    @app.errorhandler(HTTPException)
    def http_error(e):
        if not request.path.startswith(API_PREFIX):
            return e
        resp = jsonify(error=e.description or e.name)
        resp.status_code = e.code or 500
        if e.code == 405 and e.valid_methods:
            resp.headers["Allow"] = ", ".join(e.valid_methods)
        return resp

    # ToolsDB unreachable (see db.py: cached IP, one re-resolve) is an infrastructure blip,
    # not a bug: answer 503 + Retry-After so clients can tell the two apart.
    # loaders/tss_http.py retries 502/503/504 and honours Retry-After; a 500 is fatal.
    @app.errorhandler(DBUnavailable)
    def db_unavailable(e):
        app.logger.warning("ToolsDB unavailable: %s", e)
        resp = jsonify(error="database temporarily unavailable, retry shortly")
        resp.status_code = 503
        resp.headers["Retry-After"] = "2"
        return resp

    # SCOPE-SECURITY C9: a read stopped by its statement time limit (MariaDB 1969) or by the
    # client read_timeout (2013 mid-query) is "too expensive right now", not a bug.
    # Every other OperationalError stays a 500, and is logged as one.
    @app.errorhandler(pymysql.err.OperationalError)
    def db_operational(e):
        errno = e.args[0] if e.args else None
        if errno in (1969, 2013):
            app.logger.warning("query stopped (%s) on %s %s", errno, request.method,
                               request.full_path)
            return jsonify(error="query took too long; narrow the date range "
                                 "or retry later"), 503
        app.logger.exception("database error on %s %s", request.method, request.full_path)
        return jsonify(error="internal server error"), 500

    @app.after_request
    def headers(resp):
        # Public read API: let browser-based readers fetch series/catalog. Reads only;
        # write responses get no CORS header (they need a token anyway).
        if request.method in ("GET", "HEAD", "OPTIONS"):
            resp.headers.setdefault("Access-Control-Allow-Origin", "*")
        # C7. Toolforge's proxy adds HSTS and a report-only CSP; these are ours.
        # frame-ancestors 'none': no page of this tool may be shown in another site's frame.
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        resp.headers.setdefault("Content-Security-Policy", "frame-ancestors 'none'")
        return resp

    # SCOPE-SECURITY C10b: a 366-day /grid is ~0.65 MB and uwsgi spent 2-2.5 s sending it,
    # holding the worker after its heavy-read slot was released. Gzip shrinks it to ~55 KB.
    # Toolforge's proxy also compresses, but only after uwsgi has sent it the full body.
    # Runs after the blueprint's after_request, so the read cache keeps plain bodies; and
    # before teardown, so the compression is still done under the heavy-read slot.
    @app.after_request
    def compress(resp):
        if (resp.direct_passthrough                      # static files (sendfile)
                or resp.status_code < 200 or resp.status_code >= 300
                or "Content-Encoding" in resp.headers
                or resp.mimetype != "application/json"
                or "gzip" not in request.headers.get("Accept-Encoding", "").lower()):
            return resp
        body = resp.get_data()
        if len(body) < config.GZIP_MIN_BYTES:
            return resp
        resp.set_data(gzip.compress(body, compresslevel=5))
        resp.headers["Content-Encoding"] = "gzip"
        resp.vary.add("Accept-Encoding")
        return resp

    app.teardown_appcontext(close_db)
    return app


app = create_app()


if __name__ == "__main__":
    # Local dev only. On Toolforge the webservice runs this via uwsgi.
    app.run(host="127.0.0.1", port=5000, debug=True)
