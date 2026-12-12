"""TSS configuration.

Reads DB credentials from the Toolforge convention file ~/replica.my.cnf
(the same user/password works for ToolsDB; only the host differs). The tool's
ToolsDB database must be named "<db-user>__tss" per Toolforge rules; we derive
that automatically but it can be overridden with TSS_DB_NAME.
"""
import os
import configparser

REPLICA_CNF = os.path.expanduser(os.environ.get("TSS_DB_CNF", "~/replica.my.cnf"))

DB_HOST = os.environ.get("TSS_DB_HOST", "tools.db.svc.wikimedia.cloud")
DB_PORT = int(os.environ.get("TSS_DB_PORT", "3306"))


def _db_user():
    cp = configparser.ConfigParser()
    try:
        cp.read(REPLICA_CNF)
        return cp.get("client", "user", fallback=None)
    except Exception:
        return None


DB_NAME = os.environ.get("TSS_DB_NAME") or (
    f"{_db_user()}__tss" if _db_user() else "tss"
)

# Largest event batch accepted in a single POST /events. Big batches sharply cut
# per-request round-trip overhead for bulk backfills (~10k events ~= a couple MB,
# well under ToolsDB max_allowed_packet).
MAX_BATCH = int(os.environ.get("TSS_MAX_BATCH", "25000"))

# Optional admin token (plaintext) for the source/metric registration endpoints.
# Registration can also be done directly via sql/seed.sql, so this is optional.
ADMIN_TOKEN = os.environ.get("TSS_ADMIN_TOKEN")

# Request/abuse limits. Toolforge hides client IPs (tools see only proxy addresses), so there is no
# per-IP rate limit; instead bodies are capped, inputs bounded and identical reads cached briefly.
MAX_BODY_BYTES = int(os.environ.get("TSS_MAX_BODY_MB", "16")) * 1024 * 1024
READ_CACHE_SECONDS = int(os.environ.get("TSS_READ_CACHE_SECONDS", "60"))
MAX_PAGE = int(os.environ.get("TSS_MAX_PAGE", "10000"))

# SCOPE-SECURITY C1/C11: widest /grid request at grain=day, in days (from..to inclusive).
GRID_MAX_DAYS = int(os.environ.get("TSS_GRID_MAX_DAYS", "366"))

# SCOPE-SECURITY C3: read-cache size bounds, per uwsgi worker.
CACHE_MAX_ENTRY_BYTES = int(os.environ.get("TSS_CACHE_MAX_ENTRY_KB", "2048")) * 1024
CACHE_MAX_BYTES = int(os.environ.get("TSS_CACHE_MAX_MB", "64")) * 1024 * 1024

# SCOPE-SECURITY C9: longest a single SQL statement may run for a GET (public read) request.
# MariaDB enforces it (SET SESSION max_statement_time; error 1969), so a runaway read
# stops on the server, not just in the client. ToolsDB's own global limit is 3600 s.
# Writes (POST ingest, rollup rebuild) are not limited here.
READ_STATEMENT_SECONDS = int(os.environ.get("TSS_READ_STATEMENT_SECONDS", "30"))

# SCOPE-SECURITY C10: at most HEAVY_SLOTS heavy reads (/grid, /series, /events, /entities)
# run at once across the 4 uwsgi workers, so the others stay free for pages, /catalog
# and the loaders' POST /events. A heavy read waits up to HEAVY_WAIT_SECONDS for a slot,
# then gets 503 + Retry-After 1. 0 slots turns the cap off. See slots.py.
HEAVY_SLOTS = int(os.environ.get("TSS_HEAVY_SLOTS", "2"))
HEAVY_WAIT_SECONDS = float(os.environ.get("TSS_HEAVY_WAIT_MS", "1000")) / 1000
HEAVY_LOCK_DIR = os.environ.get("TSS_HEAVY_LOCK_DIR")      # default: <tmp>/tss-heavy-<uid>

# SCOPE-SECURITY C10b: JSON responses at least this big are gzipped when the client accepts it.
GZIP_MIN_BYTES = int(os.environ.get("TSS_GZIP_MIN_BYTES", "1024"))
