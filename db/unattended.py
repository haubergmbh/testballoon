"""Work without a user session: background jobs, the limit for public routes and the record of runs
started without a session. Stdlib only.
"""

import threading
import time

ORIGINS = ("scheduled", "manual", "webhook", "event:app_update", "event:plugin_update")
RUN_START_KEEP_DAYS = 90
TICK_S = 5


class RateLimiter:
    """Fixed window per key, in memory. Approximate on purpose: it blunts floods, signatures do the real check."""

    def __init__(self, limit=60, window_s=60, max_keys=10000):
        self.limit, self.window_s, self.max_keys = limit, window_s, max_keys
        self._lock = threading.Lock()
        self._hits = {}

    def allow(self, key, now=None):
        now = time.time() if now is None else now
        with self._lock:
            if len(self._hits) >= self.max_keys and key not in self._hits:
                self._hits = {k: v for k, v in self._hits.items() if now - v[0] < self.window_s}
                if len(self._hits) >= self.max_keys:
                    return False
            start, count = self._hits.get(key, (now, 0))
            if now - start >= self.window_s:
                start, count = now, 0
            self._hits[key] = (start, count + 1)
            return count < self.limit


class JobRunner:
    """Runs the plugins' jobs one after the other. A DB lock per job keeps a second dashboard process out."""

    def __init__(self, jobs, connect, log):
        self.jobs = [{"next": 0.0, **j} for j in jobs]
        self._connect, self._log = connect, log

    def tick(self, now=None):
        now = time.time() if now is None else now
        ran = []
        for job in self.jobs:
            if now < job["next"]:
                continue
            job["next"] = now + job["every_s"]
            try:
                if self._run(job):
                    ran.append(job["name"])
            except Exception as exc:  # noqa: BLE001 — one failing job never stops the others
                self._log("system", "error", "background job failed", job=job["name"], error=exc.__class__.__name__)
        return ran

    def _run(self, job):
        conn = self._connect()
        try:
            conn.autocommit = True
            with conn.cursor() as cur:
                cur.execute("SELECT pg_try_advisory_lock(hashtext(%s))", ("dashjob:" + job["name"],))
                if not cur.fetchone()[0]:
                    return False
            job["fn"]()
            return True
        finally:
            conn.close()  # also releases the lock

    def start(self):
        def loop():
            while True:
                time.sleep(TICK_S)
                self.tick()

        threading.Thread(target=loop, daemon=True, name="plugin-jobs").start()


def record_start(conn, run_uuid, kind, target, origin, spec_uuid=""):
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO run_start (run_uuid, kind, target, spec_uuid, origin) VALUES (%s, %s, %s, %s, %s) ON CONFLICT (run_uuid) DO NOTHING",
            (run_uuid, kind, target, spec_uuid, origin),
        )
        cur.execute("DELETE FROM run_start WHERE created_at < now() - make_interval(days => %s)", (RUN_START_KEEP_DAYS,))
    conn.commit()
