"""Website monitoring of the dashboard: checks, their results, outages and the background loop.

The loop asks at most WORKERS sites at once; only its own thread writes to the database. A failed check is repeated after
RETRY_S, and only the second failure in a row is an outage. Times without a check are gaps, never "up".

A check opens a page, unless it has a kind: 'self' is this dashboard, other kinds come from plugins (api.monitor_kind,
KIND_METHODS). A check whose kind is not available, for example without a license, rests.
"""

import datetime
import json
import random
import re
import threading
import time
import uuid as uuidlib
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

import monitorprobe

WORKERS = 5
RETRY_S = 15
IDLE_S = 2
GAP_S = 90  # this much later than planned still counts as observed
MIN_INTERVAL_S = 60  # whatever a plugin allows
INTERVALS = (60, 300, 600, 900, 1800, 3600)
SLOW_MS = (100, 10000)
PROOF_S = 86400  # how often the proof is looked for again
PROOF_RETRY_S = 3600
PROOF_MISSING_S = 2 * 86400  # the site answers without the proof for this long: its checks rest
PROOF_SILENT_S = 7 * 86400  # no answer at all: an outage must not end its own monitoring
MAX_OUTAGES = 50
SELF = "self"  # uuid and kind of the check of this dashboard; it has no domain and counts towards no limit
RANGES = {"day": 86400, "week": 7 * 86400, "month": 30 * 86400}
_PATH_RE = re.compile(r"/[!-~]{0,499}")
_LOCK = "SELECT pg_try_advisory_lock(hashtext('dash-monitor'))"


class MonitorError(Exception):
    """A change was refused; str() is a short, user-safe reason code."""


def _rows(cur):
    names = [d[0] for d in cur.description]
    return [dict(zip(names, r)) for r in cur.fetchall()]


def _epoch(value):
    return int(value.timestamp()) if value else None


def _text(value, limit):
    text = str(value or "").strip()
    if len(text) > limit or any(ord(c) < 32 or ord(c) == 127 for c in text):
        raise MonitorError("monitor_bad_text")
    return text


# --- what the user changes --------------------------------------------------------------------------------


def _with_domain(check):
    """The settings of a check for its kind, with the website it asks."""
    return {**check["config"], "domain": check["domain"]}


def _clean(cur, data, limits, kinds, domain):
    path = str(data.get("path") or "/")
    if not _PATH_RE.fullmatch(path) or "#" in path:
        raise MonitorError("monitor_bad_path")
    interval, slow = data.get("interval_s"), data.get("slow_ms")
    if type(interval) is not int or interval not in INTERVALS or interval < shortest(limits):
        raise MonitorError("monitor_bad_interval")
    if type(slow) is not int or not SLOW_MS[0] <= slow <= SLOW_MS[1]:
        raise MonitorError("monitor_bad_slow")
    kind, config = str(data.get("kind") or ""), data.get("config")
    if kind and (kind == SELF or kind not in kinds):
        raise MonitorError("monitor_bad_kind")
    if kind and interval < kinds[kind].min_interval_s:
        raise MonitorError("monitor_kind_interval")
    config = kinds[kind].clean(cur, {**(config if isinstance(config, dict) else {}), "domain": domain}) if kind else {}
    return {
        "path": path,
        "name": _text(data.get("name"), 80),
        "contains": _text(data.get("contains"), 200),
        "interval_s": interval,
        "slow_ms": slow,
        "cert_check": data.get("cert_check") is not False,
        "kind": kind,
        "config": config,
    }


def cred_changed(conn, label):
    """New user name or password: a check that uses these credentials does not wait for its next turn."""
    with conn, conn.cursor() as cur:
        cur.execute("UPDATE monitor_check SET next_at = LEAST(next_at, now()) WHERE config->>'cred' = %s", (label,))


def _wait(kinds, check, interval, reason, fails):
    """Planned seconds until the next check after a result; a kind may ask for more."""
    kind = kinds.get(check["kind"])
    return max(interval, kind.wait(reason, fails)) if kind and fails else interval


def shortest(limits):
    return max(MIN_INTERVAL_S, limits["monitor_interval_s"])


def add(conn, domain, data, limits, user, prove, kinds={}):  # noqa: B006 — never changed
    """Create a check. prove(domain) raises unless the domain is proven right now; it runs only for valid input."""
    most = limits["monitor_checks"]

    def full(cur):
        cur.execute("SELECT count(*) FROM monitor_check WHERE id > 0")
        return most is not None and cur.fetchone()[0] >= most

    with conn, conn.cursor() as cur:
        values = _clean(cur, data, limits, kinds, domain)
        if full(cur):
            raise MonitorError("monitor_limit")
    prove(domain)
    uuid = str(uuidlib.uuid4())
    with conn, conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(hashtext('dash-monitor-add'))")
        if full(cur):
            raise MonitorError("monitor_limit")
        cur.execute(
            "INSERT INTO monitor_check (uuid, domain, path, name, contains, interval_s, slow_ms, cert_check, kind, config, created_by) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (
                uuid,
                domain,
                *(values[k] for k in ("path", "name", "contains", "interval_s", "slow_ms", "cert_check", "kind")),
                json.dumps(values["config"]),
                str(user)[:64],
            ),
        )
    return uuid


# Whatever ran before is no longer comparable: close an open outage without a recovery and start afresh.
_RESET = (
    "fails = 0, slow = 0, fail_since = NULL, last_at = NULL, last_ok = NULL, last_ms = NULL, last_status = NULL, "
    "last_reason = '', next_at = now(), changed_at = clock_timestamp()"
)


def _find(cur, uuid):
    cur.execute("SELECT * FROM monitor_check WHERE uuid = %s FOR UPDATE", (str(uuid),))
    rows = _rows(cur)
    if not rows:
        raise MonitorError("monitor_not_found")
    return rows[0]


def _close(cur, check_id):
    cur.execute("UPDATE monitor_outage SET ended_at = now() WHERE check_id = %s AND ended_at IS NULL", (check_id,))


def change(conn, uuid, data, limits, kinds={}):  # noqa: B006
    with conn, conn.cursor() as cur:
        old = _find(cur, uuid)
        if old["kind"] == SELF:  # only when it runs and what is slow
            data = {"interval_s": data.get("interval_s"), "slow_ms": data.get("slow_ms")}
        values = _clean(cur, data, limits, kinds, old["domain"])
        cur.execute(
            "UPDATE monitor_check SET name = %s, interval_s = %s, slow_ms = %s, slow = 0, cert_check = %s, next_at = LEAST(next_at, now()) WHERE id = %s",
            (values["name"], values["interval_s"], values["slow_ms"], values["cert_check"], old["id"]),
        )
        what = ("path", "contains", "kind", "config")
        if old["kind"] != SELF and any(old[k] != values[k] for k in what):
            _close(cur, old["id"])
            cur.execute(
                f"UPDATE monitor_check SET path = %s, contains = %s, kind = %s, config = %s, {_RESET} WHERE id = %s",
                (values["path"], values["contains"], values["kind"], json.dumps(values["config"]), old["id"]),
            )


def pause(conn, uuid, paused):
    with conn, conn.cursor() as cur:
        old = _find(cur, uuid)
        if old["paused"] != paused:
            _close(cur, old["id"])
            cur.execute(f"UPDATE monitor_check SET paused = %s, {_RESET} WHERE id = %s", (paused, old["id"]))


def delete(conn, uuid):
    with conn, conn.cursor() as cur:
        check = _find(cur, uuid)
        if check["kind"] == SELF:
            raise MonitorError("monitor_fixed")
        cur.execute("DELETE FROM monitor_check WHERE id = %s", (check["id"],))


def domain_of_check(conn, uuid):
    with conn, conn.cursor() as cur:
        return _find(cur, uuid)["domain"]


# --- proof of the domains -------------------------------------------------------------------------------------


def proved(conn, domain, token):
    """token: what the site serves; '' = the domain needs no proof (it is known otherwise), so the loop never asks for it."""
    with conn, conn.cursor() as cur:
        cur.execute(
            "INSERT INTO monitor_domain (domain, token, proved_at, tried_at) VALUES (%s, %s, now(), now()) "
            "ON CONFLICT (domain) DO UPDATE SET token = EXCLUDED.token, proved_at = now(), tried_at = now(), lost = false",
            (domain, token),
        )


def forget_domain(conn, domain):
    with conn, conn.cursor() as cur:
        cur.execute("DELETE FROM monitor_domain WHERE domain = %s", (domain,))


def _proof_result(cur, domain, found, now):
    if found is True:
        cur.execute("UPDATE monitor_domain SET proved_at = to_timestamp(%s), tried_at = to_timestamp(%s), lost = false WHERE domain = %s", (now, now, domain))
        return
    keep = PROOF_MISSING_S if found is False else PROOF_SILENT_S
    cur.execute(
        "UPDATE monitor_domain SET tried_at = to_timestamp(%s), lost = lost OR proved_at < to_timestamp(%s) WHERE domain = %s", (now, now - keep, domain)
    )


# --- reading --------------------------------------------------------------------------------------------------


def _running(cur, limits):
    """ids of the checks the limits allow: the oldest ones that are not paused; None = all."""
    most, domains = limits["monitor_checks"], limits["domains"]
    if most is None and domains is None:
        return None
    cur.execute("SELECT id, domain FROM monitor_check WHERE NOT paused AND id > 0 ORDER BY id")
    ids, seen = [], set()
    for check_id, domain in cur.fetchall():
        if domains is not None and domain not in seen and len(seen) >= domains:
            continue
        seen.add(domain)
        ids.append(check_id)
    return [0, *(ids if most is None else ids[:most])]  # 0 = this dashboard


_UP = "round((100 * (1 - sum({down}) / NULLIF(sum(span_s), 0)))::numeric, 3)::float8"


def overview(conn, limits, kinds={}):  # noqa: B006
    """Every check with its state, oldest first."""
    with conn, conn.cursor() as cur:
        running = _running(cur, limits)
        cur.execute(
            "SELECT c.*, d.domain IS NOT NULL AND NOT d.lost AS proven, o.started_at AS down_since, o.reason AS down_reason, r.up "
            "FROM monitor_check c LEFT JOIN monitor_domain d ON d.domain = c.domain "
            "LEFT JOIN monitor_outage o ON o.check_id = c.id AND o.ended_at IS NULL "
            "LEFT JOIN (SELECT check_id, "
            + _UP.format(down="CASE WHEN down THEN span_s ELSE 0 END")
            + " AS up FROM monitor_result WHERE at > now() - interval '1 day' GROUP BY check_id) r ON r.check_id = c.id "
            "ORDER BY c.id = 0, c.id"
        )

        def limited(c):
            return not c["paused"] and (running is not None and c["id"] not in running or bool(c["kind"]) and c["kind"] not in kinds)

        rows = _rows(cur)
        return [
            {
                **{
                    k: c[k]
                    for k in (
                        "uuid",
                        "domain",
                        "path",
                        "name",
                        "contains",
                        "slow_ms",
                        "paused",
                        "fails",
                        "slow",
                        "last_ok",
                        "last_ms",
                        "last_status",
                        "last_reason",
                        "proven",
                        "down_reason",
                        "up",
                        "cert_check",
                        "kind",
                        "config",
                    )
                },
                "interval_s": max(c["interval_s"], shortest(limits)),
                "wait_s": _wait(kinds, c, max(c["interval_s"], shortest(limits)), c["last_reason"], c["fails"]),
                "limited": limited(c),
                "resting": c["kind"] in kinds and kinds[c["kind"]].prepare(cur, _with_domain(c)) is None,
                **{k: _epoch(c[k]) for k in ("last_at", "cert_from", "cert_until", "down_since", "created_at")},
            }
            for c in rows
        ]


def history(conn, uuid, span):
    """Availability, outages and the response times of one check. Points without a check stay empty (n = 0)."""
    if span not in RANGES:
        raise MonitorError("monitor_bad_range")
    with conn, conn.cursor() as cur:
        cur.execute("SELECT id, interval_s, extract(epoch FROM now())::bigint FROM monitor_check WHERE uuid = %s", (str(uuid),))
        found = cur.fetchone()
        if not found:
            raise MonitorError("monitor_not_found")
        check_id, interval, now = found
        up = {}
        for name in ("day", "week"):
            cur.execute(
                "SELECT " + _UP.format(down="CASE WHEN down THEN span_s ELSE 0 END") + " FROM monitor_result WHERE check_id = %s AND at > to_timestamp(%s)",
                (check_id, now - RANGES[name]),
            )
            up[name] = cur.fetchone()[0]
        cur.execute(
            "SELECT " + _UP.format(down="down_s") + " FROM monitor_day WHERE check_id = %s AND day > (now() AT TIME ZONE 'UTC')::date - 30", (check_id,)
        )
        up["month"] = cur.fetchone()[0]
        if span == "month":
            step = 86400
            cur.execute(
                "SELECT extract(epoch FROM day)::bigint AS t, checks AS n, checks - good AS bad, "
                "CASE WHEN good > 0 THEN round(ms_sum::numeric / good)::int END AS ms, ms_max AS max FROM monitor_day "
                "WHERE check_id = %s AND day > (now() AT TIME ZONE 'UTC')::date - 30",
                (check_id,),
            )
        else:
            step = max(900 if span == "day" else 7200, 2 * interval)
            cur.execute(
                "SELECT (floor(extract(epoch FROM at) / %s) * %s)::bigint AS t, count(*)::int AS n, "
                "(count(*) FILTER (WHERE NOT ok))::int AS bad, (avg(ms) FILTER (WHERE ok))::int AS ms, max(ms) FILTER (WHERE ok) AS max "
                "FROM monitor_result WHERE check_id = %s AND at > to_timestamp(%s) GROUP BY 1",
                (step, step, check_id, now - RANGES[span]),
            )
        have = {p["t"]: p for p in _rows(cur)}
        first = (now - RANGES[span]) // step * step + step
        points = [have.get(t, {"t": t, "n": 0, "bad": 0, "ms": None, "max": None}) for t in range(first, now + 1, step)]
        cur.execute(
            "SELECT started_at, ended_at, recovered, reason FROM monitor_outage WHERE check_id = %s ORDER BY started_at DESC LIMIT %s", (check_id, MAX_OUTAGES)
        )
        outages = [{**o, "started_at": _epoch(o["started_at"]), "ended_at": _epoch(o["ended_at"])} for o in _rows(cur)]
    return {"up": up, "points": points, "step": step, "outages": outages}


# --- results --------------------------------------------------------------------------------------------------


def record(conn, asked, result, now, kinds={}):  # noqa: B006
    """Store one result. Ignored when the check was changed, paused or deleted while the site was asked."""
    with conn, conn.cursor() as cur:
        cur.execute(
            "SELECT *, extract(epoch FROM last_at)::float8 AS last_s FROM monitor_check WHERE id = %s AND changed_at = %s AND NOT paused FOR UPDATE",
            (asked["id"], asked["changed_at"]),
        )
        rows = _rows(cur)
        if not rows:
            return
        c, ok = rows[0], result["ok"]
        since = now - c["last_s"] if c["last_s"] else None
        span = since if since is not None and 0 <= since <= _wait(kinds, c, asked["interval_s"], c["last_reason"], c["fails"]) + GAP_S else 0
        cur.execute("SELECT id FROM monitor_outage WHERE check_id = %s AND ended_at IS NULL", (c["id"],))
        down = cur.fetchone() is not None
        fails = 0 if ok else c["fails"] + 1 if down or span else 1  # after a gap the first failure is a first one again
        if ok and down:
            cur.execute("UPDATE monitor_outage SET ended_at = to_timestamp(%s), recovered = true WHERE check_id = %s AND ended_at IS NULL", (now, c["id"]))
        elif fails == 1 and not down:
            cur.execute("UPDATE monitor_check SET fail_since = to_timestamp(%s) WHERE id = %s", (now, c["id"]))
        elif fails >= 2 and not down:
            cur.execute(
                "INSERT INTO monitor_outage (check_id, started_at, confirmed_at, reason) VALUES (%s, %s, to_timestamp(%s), %s)",
                (c["id"], c["fail_since"], now, result["reason"]),
            )
            down = True
        slow = c["slow"] + 1 if ok and result["ms"] > c["slow_ms"] else 0
        cert = result["cert"] or (None, None)
        wait = _wait(kinds, c, asked["interval_s"], result["reason"], fails)
        if wait == asked["interval_s"]:
            wait = RETRY_S if fails == 1 and not down else 0  # 0 = as planned
        cur.execute(
            "UPDATE monitor_check SET fails = %s, slow = %s, last_at = to_timestamp(%s), last_ok = %s, last_ms = %s, "
            "last_status = %s, last_reason = %s, cert_from = COALESCE(to_timestamp(%s), cert_from), "
            "cert_until = COALESCE(to_timestamp(%s), cert_until), "
            "next_at = CASE WHEN %s THEN to_timestamp(%s) ELSE next_at END WHERE id = %s",
            (fails, slow, now, ok, result["ms"], result["status"], result["reason"], *cert, wait > 0, now + wait, c["id"]),
        )
        cur.execute(
            "INSERT INTO monitor_result (check_id, at, span_s, down, ok, ms, status, reason) "
            "VALUES (%s, to_timestamp(%s), %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
            (c["id"], now, span, down, ok, result["ms"], result["status"], result["reason"]),
        )
        ms = result["ms"] if ok else 0
        cur.execute(
            "INSERT INTO monitor_day AS d (check_id, day, span_s, down_s, checks, good, ms_sum, ms_max) "
            "VALUES (%s, %s, %s, %s, 1, %s, %s, %s) ON CONFLICT (check_id, day) DO UPDATE SET span_s = d.span_s + EXCLUDED.span_s, "
            "down_s = d.down_s + EXCLUDED.down_s, checks = d.checks + 1, good = d.good + EXCLUDED.good, "
            "ms_sum = d.ms_sum + EXCLUDED.ms_sum, ms_max = GREATEST(d.ms_max, EXCLUDED.ms_max)",
            (c["id"], datetime.datetime.fromtimestamp(now, datetime.UTC).date(), span, span if down else 0, int(ok), ms, ms),
        )


def tidy(conn, raw_days, day_days):
    with conn, conn.cursor() as cur:
        cur.execute("DELETE FROM monitor_result WHERE at < now() - make_interval(days => %s)", (raw_days,))
        cur.execute("DELETE FROM monitor_day WHERE day < (now() AT TIME ZONE 'UTC')::date - %s", (day_days,))
        cur.execute("DELETE FROM monitor_outage WHERE ended_at < now() - make_interval(days => %s)", (day_days,))
        cur.execute(
            "DELETE FROM monitor_domain WHERE tried_at < now() - interval '60 days' AND NOT EXISTS "
            "(SELECT 1 FROM monitor_check c WHERE c.domain = monitor_domain.domain)"
        )


# --- the loop -------------------------------------------------------------------------------------------------


class Monitor:
    """limit(name, licensed=True) -> the limits of the edition, kinds() -> {name: kind}. ask and prove can be replaced in tests."""

    def __init__(self, connect, limit, public_only, dlog, kinds=dict, ask=monitorprobe.probe, prove=monitorprobe.check_proof):
        self._connect, self._limit, self._public_only, self._dlog, self._kinds = connect, limit, public_only, dlog, kinds
        self._ask, self._prove = ask, prove
        self._pool = ThreadPoolExecutor(WORKERS, thread_name_prefix="monitor")
        self._open = {}  # check id -> (check, future)
        self._tidied = 0

    def limits(self):
        return {k: self._limit(k) for k in ("monitor_checks", "monitor_interval_s", "domains")}

    def _work(self, check):
        """(result or None, proof or 'skipped'); runs in a worker and never touches the database."""
        found = "skipped"
        if check["prove"]:
            found = self._prove(check["domain"], check["token"], self._public_only)
        if check["lost"] and found is not True:
            return None, found, time.time()
        if check["kind"]:
            return check["ask"](check, self._public_only, check["prepared"]), found, time.time()
        return self._ask(check["domain"], check["path"], check["contains"], self._public_only), found, time.time()

    def due(self, conn, free, now):
        """Take up to `free` checks whose time has come and plan their next one."""
        limits, kinds = self.limits(), self._kinds()
        with conn, conn.cursor() as cur:
            running = _running(cur, limits)
            cur.execute(
                "SELECT c.id, c.domain, c.path, c.contains, c.kind, c.config, c.changed_at, GREATEST(c.interval_s, %s) AS interval_s, d.token, d.lost, "
                "d.token <> '' AND d.proved_at < to_timestamp(%s) AND d.tried_at < to_timestamp(%s) AS prove "
                "FROM monitor_check c JOIN monitor_domain d ON d.domain = c.domain WHERE NOT c.paused AND c.next_at <= to_timestamp(%s) "
                "AND (c.kind = '' OR c.kind = ANY(%s)) "
                "AND (%s OR c.id = ANY(%s)) AND NOT c.id = ANY(%s) AND (NOT d.lost OR d.tried_at < to_timestamp(%s)) "
                "ORDER BY c.next_at LIMIT %s",
                (
                    shortest(limits),
                    now - PROOF_S,
                    now - PROOF_RETRY_S,
                    now,
                    list(kinds),
                    running is None,
                    running or [],
                    list(self._open),
                    now - PROOF_RETRY_S,
                    free,
                ),
            )
            checks = _rows(cur)
            for c in checks:
                cur.execute("UPDATE monitor_check SET next_at = to_timestamp(%s) WHERE id = %s", (now + c["interval_s"], c["id"]))
                if c["kind"]:
                    c.update(ask=kinds[c["kind"]].ask, prepared=kinds[c["kind"]].prepare(cur, _with_domain(c)))
        return [c for c in checks if not c["kind"] or c["prepared"] is not None]

    def collect(self, conn):
        for check_id, (check, future) in list(self._open.items()):
            if not future.done():
                continue
            del self._open[check_id]
            if future.exception():
                self._dlog("system", "error", "monitoring check failed", error=type(future.exception()).__name__)
                continue
            result, found, at = future.result()
            if found != "skipped":
                with conn, conn.cursor() as cur:
                    _proof_result(cur, check["domain"], found, at)
            if result:
                record(conn, check, result, at, self._kinds())

    def tick(self, conn):
        self.collect(conn)
        free = WORKERS - len(self._open)
        if free:
            for check in self.due(conn, free, time.time()):
                self._open[check["id"]] = (check, self._pool.submit(self._work, check))
        if time.time() - self._tidied > 86400:
            tidy(conn, self._limit("monitor_raw_days", False), self._limit("monitor_day_days", False))
            self._tidied = time.time()

    def _spread(self, conn):
        """After a start everything is overdue: do not ask all sites in the same second."""
        with conn, conn.cursor() as cur:
            cur.execute("SELECT id FROM monitor_check WHERE next_at < now()")
            for (check_id,) in cur.fetchall():
                cur.execute("UPDATE monitor_check SET next_at = now() + make_interval(secs => %s) WHERE id = %s", (random.uniform(0, 30), check_id))

    def run(self):
        while True:
            conn = None
            try:
                conn = self._connect()
                with conn, conn.cursor() as cur:
                    cur.execute(_LOCK)  # held as long as the connection: never two loops on one database
                    mine = cur.fetchone()[0]
                if mine:
                    self._spread(conn)
                    while True:
                        self.tick(conn)
                        if self._open:
                            wait([f for _, f in self._open.values()], IDLE_S, FIRST_COMPLETED)
                        else:
                            time.sleep(IDLE_S)
            except Exception as exc:  # noqa: BLE001 — database restart: start over
                self._dlog("system", "error", "monitoring interrupted", error=type(exc).__name__)
            finally:
                if conn is not None:
                    conn.close()
            time.sleep(30)

    def start(self):
        threading.Thread(target=self.run, daemon=True, name="monitor").start()
