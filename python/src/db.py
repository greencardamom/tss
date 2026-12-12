"""Per-request ToolsDB connection helper (PyMySQL).

DNS: since 2026-12-11 the Toolforge resolver often hangs ~10s (and sometimes fails
outright) resolving tools.db.svc.wikimedia.cloud. Before, /api/v1/grid had a median
of 110ms; after, 10.1s, with 500s at 10-20s. Resolving per request puts that hang
on every page load, so the address is cached per worker process:

  - first use in a worker: resolve inline (unavoidable; no address yet)
  - cache younger than DNS_TTL: connect straight to the IP, no lookup
  - cache older than DNS_TTL: still connect to the cached IP, and re-resolve AFTER
    the response has gone to the client (response.call_on_close) -- nobody waits.
    uwsgi here runs without --enable-threads, so a background thread is not an option.
  - lookup fails: keep the last good IP (ToolsDB's address changes only on failover)
  - connecting to the cached IP fails: re-resolve inline once and retry, so a
    failover is picked up on the next request rather than after DNS_TTL
"""
import socket
import time

import pymysql
import pymysql.cursors
from flask import after_this_request, g, has_request_context, request

import config

# Connection-level failures meaning "ToolsDB unreachable right now", not "this
# request is wrong":  2003 can't connect (includes DNS failure),  2005 unknown host,
# 2013 lost connection during connect,  1040 too many connections.
CONNECT_RETRY_ERRNOS = {2003, 2005, 2013, 1040}

DNS_TTL = 3600.0         # seconds before the cached IP is re-resolved (after response)
CONNECT_TIMEOUT = 5      # TCP connect timeout to the IP; DNS is no longer in this path

_dns = {"ip": None, "at": 0.0}   # per worker process


class DBUnavailable(Exception):
    """ToolsDB could not be reached. app.py maps this to HTTP 503 + Retry-After."""


def _resolve():
    """Look up DB_HOST now; update and return the cached IP. Raises OSError."""
    infos = socket.getaddrinfo(config.DB_HOST, config.DB_PORT,
                               type=socket.SOCK_STREAM)
    ip = infos[0][4][0]
    _dns["ip"], _dns["at"] = ip, time.monotonic()
    return ip


def _refresh_quietly():
    """Re-resolve; on failure keep the last good IP. Runs after the response is sent."""
    try:
        _resolve()
    except OSError:
        _dns["at"] = time.monotonic()  # don't retry on every request while DNS is down


def _schedule_refresh():
    if not has_request_context():
        _refresh_quietly()             # CLI use (manage_tokens.py): just do it inline
        return
    if g.get("_dns_refresh_scheduled"):
        return
    g._dns_refresh_scheduled = True

    @after_this_request
    def _after(resp):
        resp.call_on_close(_refresh_quietly)
        return resp


def _is_read_request():
    return has_request_context() and request.method in ("GET", "HEAD")


def _connect(host):
    # SCOPE-SECURITY C9: public reads get a statement time limit, enforced by MariaDB, plus a
    # client read_timeout a little longer as a backstop (without one PyMySQL waits
    # forever). Writes keep ToolsDB's global limit: ingest and rebuilds can run long.
    read = _is_read_request()
    conn = pymysql.connect(
        host=host,
        port=config.DB_PORT,
        read_default_file=config.REPLICA_CNF,
        database=config.DB_NAME,
        charset="utf8mb4",
        cursorclass=pymysql.cursors.DictCursor,
        autocommit=False,
        connect_timeout=CONNECT_TIMEOUT,
        read_timeout=(config.READ_STATEMENT_SECONDS + 10) if read else None,
    )
    if read:
        with conn.cursor() as cur:
            cur.execute("SET SESSION max_statement_time = %s",
                        (config.READ_STATEMENT_SECONDS,))
    return conn


def _errno(e):
    return e.args[0] if e.args else None


def _open():
    ip = _dns["ip"]
    if ip is None:
        try:
            ip = _resolve()
        except OSError as e:
            raise DBUnavailable(f"cannot resolve {config.DB_HOST}: {e}") from e
        fresh = True
    else:
        fresh = False
        if time.monotonic() - _dns["at"] > DNS_TTL:
            _schedule_refresh()

    try:
        return _connect(ip)
    except pymysql.err.OperationalError as e:
        if _errno(e) not in CONNECT_RETRY_ERRNOS:
            raise
        if fresh:
            raise DBUnavailable(str(e)) from e
        first = e

    # The cached IP failed: maybe a failover moved ToolsDB. Re-resolve once, retry.
    try:
        ip = _resolve()
    except OSError as e:
        raise DBUnavailable(f"{first}; re-resolve failed: {e}") from e
    try:
        return _connect(ip)
    except pymysql.err.OperationalError as e:
        if _errno(e) not in CONNECT_RETRY_ERRNOS:
            raise
        raise DBUnavailable(str(e)) from e


def get_db():
    """Return the connection for the current request, opening one if needed.

    Raises DBUnavailable if ToolsDB can't be reached. Errors once connected
    (lock waits, bad SQL) are not caught here.
    """
    if "db" not in g:
        g.db = _open()
    return g.db


def close_db(exc=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()
