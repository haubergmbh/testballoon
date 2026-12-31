"""Status page of the Docker services. No Docker socket: every service reads its own container limits.

The dashboard measures itself, the ingest leaves its values in dash_kv, the runner sends them along with its calls.
Services we do not build (the proxy) are only probed over HTTP/TCP at the addresses in STATUS_PROBES.
"""

import json
import math
import re
import socket
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError
from urllib.parse import urlsplit

CGROUP = "/sys/fs/cgroup"
REPORT_S = 20
KV_PREFIX = "status:"
PROBE_NAMES = ("runner", "web")
PROBE_TIMEOUT_S = 3
NUMBERS = ("cpu_pct", "cpu_limit", "mem_used", "mem_limit", "uptime_s")
_VERSION = re.compile(r"[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}")


def _read(name, root):
    try:
        with open(f"{root}/{name}", encoding="ascii") as fh:
            return fh.read().strip()
    except (OSError, ValueError):
        return ""


def _fields(text):
    """'key 123' lines of a cgroup stat file → {key: int}."""
    out = {}
    for line in text.splitlines():
        key, _, value = line.partition(" ")
        if value.isdigit():
            out[key] = int(value)
    return out


class Sampler:
    """CPU and memory of the own container (cgroup v2); values the host does not offer are left out."""

    def __init__(self, version="", root=CGROUP, clock=time.monotonic):
        self._version, self._root, self._clock = version, root, clock
        self._start = clock()
        self._last = (self._start, self._cpu_usec())
        self._lock = threading.Lock()

    def _cpu_usec(self):
        return _fields(_read("cpu.stat", self._root)).get("usage_usec")

    def sample(self):
        with self._lock:
            now, usec = self._clock(), self._cpu_usec()
            out = {"version": self._version, "uptime_s": now - self._start}
            then, before = self._last
            if usec is not None and before is not None and now > then:
                out["cpu_pct"] = max(0.0, (usec - before) / (now - then) / 1e4)  # 100 = one full core
            self._last = (now, usec)
        quota, _, period = _read("cpu.max", self._root).partition(" ")
        if quota.isdigit() and period.isdigit() and int(period):
            out["cpu_limit"] = int(quota) / int(period)
        used = _read("memory.current", self._root)
        if used.isdigit():
            # Like "docker stats": without the file cache the kernel can drop at any time.
            cache = _fields(_read("memory.stat", self._root)).get("inactive_file", 0)
            out["mem_used"] = max(0, int(used) - cache)
        limit = _read("memory.max", self._root)
        if limit.isdigit():
            out["mem_limit"] = int(limit)
        return clean(out)


def clean(stats):
    """Only known keys, finite numbers >= 0 and a harmless version string (a report is input, not truth)."""
    out = {}
    if not isinstance(stats, dict):
        return out
    for key in NUMBERS:
        v = stats.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 1e15 and math.isfinite(v):
            out[key] = round(v, 1) if key in ("cpu_pct", "cpu_limit") else int(v)
    version = stats.get("version")
    if isinstance(version, str) and _VERSION.fullmatch(version):
        out["version"] = version
    return out


# --- reports through the shared database ---------------------------------------------------------------------


def store(conn, name, stats, now):
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
            (KV_PREFIX + name, json.dumps({"seen": now, "stats": clean(stats)})),
        )
    conn.commit()


def load(conn, name):
    """(last report as unix time or None, stats)."""
    with conn.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = %s", (KV_PREFIX + name,))
        rec = cur.fetchone()
    conn.commit()
    try:
        doc = json.loads(rec[0]) if rec else {}
        return (float(doc["seen"]), clean(doc.get("stats"))) if "seen" in doc else (None, {})
    except (ValueError, TypeError, KeyError):
        return None, {}


def start_reporter(name, connect, version=""):
    """Background thread: store the own stats every REPORT_S. A database hiccup only skips a round."""
    sampler = Sampler(version)

    def loop():
        while True:
            try:
                conn = connect()
                try:
                    store(conn, name, sampler.sample(), time.time())
                finally:
                    conn.close()
            except Exception:  # noqa: BLE001 — status only, never disturb the service.
                pass
            time.sleep(REPORT_S)

    threading.Thread(target=loop, daemon=True).start()


def postgres(conn):
    """Version, uptime, size and connections of the database, from its own views."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT current_setting('server_version'), extract(epoch FROM now() - pg_postmaster_start_time()), "
            "pg_database_size(current_database()), "
            "(SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend'), "
            "current_setting('max_connections')::int"
        )
        version, uptime, size, used, limit = cur.fetchone()
    conn.commit()
    return {
        **clean({"version": str(version).split(" ")[0], "uptime_s": float(uptime)}),
        "db_size": int(size),
        "connections": int(used),
        "connections_max": int(limit),
    }


# --- probes ----------------------------------------------------------------------------------------------------


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D102 — an answer is enough, never follow it.
        return None


_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def parse_probes(text):
    """STATUS_PROBES "name=url,…" → {name: url}; only known names and http/tcp addresses."""
    out = {}
    for part in str(text or "").split(","):
        name, _, url = part.strip().partition("=")
        if name in PROBE_NAMES and urlsplit(url).scheme in ("http", "https", "tcp"):
            out[name] = url
    return out


def probe(url):
    """{'state': ok|down, 'version'?}: any answer below 500 counts as up. Never returns an error text."""
    try:
        parts = urlsplit(url)
        if parts.scheme == "tcp":
            socket.create_connection((parts.hostname, parts.port), timeout=PROBE_TIMEOUT_S).close()
            return {"state": "ok"}
        try:
            with _OPENER.open(url, timeout=PROBE_TIMEOUT_S) as res:
                body = res.read(4096)
        except HTTPError as exc:
            if exc.code >= 500:
                return {"state": "down"}
            body = b""
        try:
            version = json.loads(body).get("version", "")
        except (ValueError, AttributeError):
            version = ""
        return {"state": "ok", **clean({"version": version})}
    except Exception:  # noqa: BLE001 — unreachable, bad address, no TLS: all the same for the page.
        return {"state": "down"}


def probe_all(probes):
    if not probes:
        return {}
    with ThreadPoolExecutor(max_workers=len(probes)) as pool:
        return dict(zip(probes, pool.map(probe, probes.values())))
