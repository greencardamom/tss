"""SCOPE-SECURITY C10: cap how many heavy reads run at once, across uwsgi workers.

The webservice has 4 single-threaded uwsgi workers. Without a cap, a burst of
expensive reads (/grid, /series, /events, /entities) can occupy all 4, and then
everything else waits behind them: the dashboard page, /catalog, and the loaders'
POST /events ingest (median 74 s each, several an hour).

A heavy read must hold one of HEAVY_SLOTS slots. Each slot is an flock()ed file in
a directory shared by the workers (they run in the same container). flock() is
released by the kernel when its holder exits, so a worker that crashes or is
killed mid-request cannot leak a slot. If no slot frees up within
HEAVY_WAIT_SECONDS the caller answers 503 + Retry-After instead of queueing; the
dashboard (static/tss.js) sends at most 2 API calls at a time and retries a 503.

File descriptors are opened lazily, per process: a descriptor inherited across
fork() shares its lock with the parent, which would make the lock useless.
"""
import fcntl
import os
import tempfile
import time

import config

_dir = config.HEAVY_LOCK_DIR or os.path.join(tempfile.gettempdir(),
                                              "tss-heavy-%d" % os.getuid())
_fds = {}            # slot number -> fd, valid only in process _fds_pid
_fds_pid = None


def _fd(slot):
    global _fds, _fds_pid
    if _fds_pid != os.getpid():
        _fds, _fds_pid = {}, os.getpid()
    fd = _fds.get(slot)
    if fd is None:
        os.makedirs(_dir, mode=0o700, exist_ok=True)
        fd = os.open(os.path.join(_dir, "slot%d" % slot), os.O_RDWR | os.O_CREAT, 0o600)
        _fds[slot] = fd
    return fd


def acquire(wait_seconds):
    """Take a free slot and return its number; None if all stayed busy for wait_seconds."""
    deadline = time.monotonic() + wait_seconds
    while True:
        for slot in range(config.HEAVY_SLOTS):
            try:
                fcntl.flock(_fd(slot), fcntl.LOCK_EX | fcntl.LOCK_NB)
                return slot
            except BlockingIOError:
                pass
        if time.monotonic() >= deadline:
            return None
        time.sleep(0.05)


def release(slot):
    fcntl.flock(_fd(slot), fcntl.LOCK_UN)
