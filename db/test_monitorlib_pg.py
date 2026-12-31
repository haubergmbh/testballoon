#!/usr/bin/env python3
"""Website monitoring against a real Postgres (monitorlib): outages, gaps, limits, proof, tidy, loop.

Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
"""

import os
import sys
import threading
import time

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dbmigrate  # noqa: E402
import monitorlib as ml  # noqa: E402

DSN = {
    "host": os.environ["PGHOST"],
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
}


def connect():
    return psycopg2.connect(**DSN)


conn = connect()
conn.autocommit = True
with conn.cursor() as cur:
    cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
conn.autocommit = False
dbmigrate.migrate(conn, os.path.join(HERE, "migrations"))

OS = {"monitor_checks": 3, "monitor_interval_s": 300, "domains": 1}
ENT = {"monitor_checks": None, "monitor_interval_s": 60, "domains": None}
BASE = {"path": "/", "interval_s": 300, "slow_ms": 2000}
OK = {"ok": True, "ms": 120, "status": 200, "reason": "", "cert": None}
BAD = {"ok": False, "ms": 80, "status": 503, "reason": "status", "cert": None}


def sql(query, *params):
    with conn, conn.cursor() as cur:
        cur.execute(query, params)
        return cur.fetchall() if cur.description else None


def reset():
    sql("TRUNCATE monitor_check, monitor_result, monitor_day, monitor_outage, monitor_domain CASCADE")


def add(domain="a.example", limits=ENT, proven=True, **data):
    return ml.add(conn, domain, {**BASE, **data}, limits, "1", lambda d: ml.proved(conn, d, "t") if proven else None)


def asked(uuid):
    with conn, conn.cursor() as cur:
        c = ml._find(cur, uuid)
    return {"id": c["id"], "changed_at": c["changed_at"], "interval_s": c["interval_s"]}


def feed(uuid, *results, start=None):
    """results = (seconds after the start, result)"""
    start = time.time() - 40000 if start is None else start
    for at, result in results:
        ml.record(conn, asked(uuid), result, start + at)
    return start


def refused(code, fn, *args):
    try:
        fn(*args)
    except ml.MonitorError as exc:
        assert str(exc) == code, exc
    else:
        raise AssertionError("not refused: " + code)


def state(uuid, limits=ENT):
    return next(c for c in ml.overview(conn, limits) if c["uuid"] == uuid)


def monitor(limits=ENT, **kw):
    lim = {"monitor_raw_days": 7, "monitor_day_days": 30, **limits}
    log = []
    m = ml.Monitor(connect, lambda name, licensed=True: lim[name], True, lambda *a, **k: log.append((a, k)), **kw)
    m.log = log
    return m


def test_input():
    reset()
    for bad, code in (
        ({"path": "x"}, "monitor_bad_path"),
        ({"path": "/a b"}, "monitor_bad_path"),
        ({"path": "/\r\nX: 1"}, "monitor_bad_path"),
        ({"path": "/#a"}, "monitor_bad_path"),
        ({"path": "/" + "a" * 500}, "monitor_bad_path"),
        ({"interval_s": 59}, "monitor_bad_interval"),
        ({"interval_s": "300"}, "monitor_bad_interval"),
        ({"interval_s": True}, "monitor_bad_interval"),
        ({"slow_ms": 0}, "monitor_bad_slow"),
        ({"contains": "x" * 201}, "monitor_bad_text"),
        ({"name": "a\nb"}, "monitor_bad_text"),
    ):
        refused(code, lambda bad=bad: add(**bad))
    refused("monitor_bad_interval", lambda: add(limits=OS, interval_s=60))
    for _ in range(3):
        add(limits=OS)
    refused("monitor_limit", lambda: add(limits=OS))
    assert add(interval_s=60)
    refused("monitor_not_found", ml.delete, conn, "'; DROP TABLE monitor_check; --")


def test_outage_needs_two_failures():
    reset()
    u = add()
    t0 = feed(u, (0, OK), (300, BAD))
    assert state(u)["fails"] == 1 and state(u)["down_since"] is None
    assert abs(sql("SELECT extract(epoch FROM next_at)::float8 FROM monitor_check")[0][0] - (t0 + 315)) < 1
    feed(u, (315, OK), start=t0)  # a single failure is no outage
    assert sql("SELECT count(*) FROM monitor_outage")[0][0] == 0
    feed(u, (615, BAD), (630, BAD), (930, BAD), (1230, OK), start=t0)
    h = ml.history(conn, u, "day")
    o = h["outages"][0]
    assert len(h["outages"]) == 1 and (o["ended_at"] - o["started_at"], o["recovered"], o["reason"]) == (615, True, "status")
    # 1230 s observed, 615 s of them down.
    assert h["up"] == {"day": 50.0, "week": 50.0, "month": 50.0}, h["up"]
    assert state(u)["up"] == 50.0 and state(u)["last_ok"]
    assert sql("SELECT round(sum(span_s)), round(sum(down_s)), sum(checks), sum(good), max(ms_max) FROM monitor_day") == [(1230, 615, 7, 3, 120)]


def test_gap_is_not_up():
    reset()
    u = add()
    t0 = feed(u, (0, OK), (300, BAD), (4000, BAD))  # dashboard was off in between: again a first failure
    assert state(u)["fails"] == 1 and not sql("SELECT 1 FROM monitor_outage")
    feed(u, (4015, BAD), start=t0)
    assert state(u)["down_since"] == int(t0 + 4000)
    assert [round(r[0]) for r in sql("SELECT span_s FROM monitor_result ORDER BY at")] == [0, 300, 0, 15]
    feed(u, (9000, OK), start=t0)
    h = ml.history(conn, u, "day")
    assert h["outages"][0]["recovered"] and any(p["n"] == 0 for p in h["points"]) and h["step"] == 900


def test_slow_and_certificate():
    reset()
    u = add()
    slow = {**OK, "ms": 2500, "cert": (1000, 2000)}
    t0 = feed(u, (0, slow), (300, slow))
    assert state(u)["slow"] == 2 and (state(u)["cert_from"], state(u)["cert_until"]) == (1000, 2000)
    feed(u, (600, slow), start=t0)
    assert state(u)["slow"] == 3
    feed(u, (900, BAD), start=t0)
    assert state(u)["slow"] == 0 and state(u)["cert_until"] == 2000


def test_change_pause_delete():
    reset()
    u = add()
    before = asked(u)
    feed(u, (0, BAD), (15, BAD))
    ml.change(conn, u, {**BASE, "name": "Shop", "interval_s": 600}, ENT)
    assert state(u)["down_since"] and state(u)["name"] == "Shop"  # still the same page
    ml.change(conn, u, {**BASE, "path": "/new"}, ENT)
    assert state(u)["down_since"] is None and state(u)["last_at"] is None
    assert sql("SELECT recovered FROM monitor_outage") == [(False,)]
    ml.record(conn, before, BAD, time.time())  # an answer for the old page
    assert state(u)["last_at"] is None
    now = asked(u)
    ml.pause(conn, u, True)
    ml.record(conn, now, OK, time.time())
    assert state(u)["paused"] and state(u)["last_at"] is None and not monitor().due(conn, 5, time.time() + 9999)
    ml.pause(conn, u, False)
    assert len(monitor().due(conn, 5, time.time() + 1)) == 1
    ml.delete(conn, u)
    assert sql("SELECT (SELECT count(*) FROM monitor_result), (SELECT count(*) FROM monitor_outage), (SELECT count(*) FROM monitor_day)") == [(0, 0, 0)]


def test_limits_after_the_license():
    reset()
    checks = [add("a.example", interval_s=60), add("b.example"), add("a.example"), add("a.example"), add("a.example")]
    rows = ml.overview(conn, OS)
    assert [c["limited"] for c in rows] == [False, True, False, False, True] and rows[0]["interval_s"] == 300
    assert not any(c["limited"] for c in ml.overview(conn, ENT))
    now = time.time() + 1
    got = monitor(OS).due(conn, 9, now)
    assert len(got) == 3 and {c["interval_s"] for c in got} == {300} and {c["domain"] for c in got} == {"a.example"}
    assert not monitor(OS).due(conn, 9, now) and len(monitor(ENT).due(conn, 9, now)) == 2
    ml.pause(conn, checks[0], True)  # a paused one makes room
    assert [c["limited"] for c in ml.overview(conn, OS)] == [False, False, True, True, True]


def test_proof():
    reset()
    add("p.example", proven=False)
    assert not ml.overview(conn, ENT)[0]["proven"] and not monitor().due(conn, 5, time.time() + 1)  # never asked without a proof
    ml.proved(conn, "p.example", "t")
    answers, seen = {"proof": None}, []
    m = monitor(ask=lambda *a: seen.append(a) or BAD, prove=lambda *a: seen.append(a) or answers["proof"])

    def look(proved_ago):
        sql("UPDATE monitor_domain SET proved_at = now() - make_interval(secs => %s), tried_at = now() - interval '2 hours'", proved_ago)
        sql("UPDATE monitor_check SET next_at = now()")
        seen.clear()
        m.tick(conn)
        while m._open:
            time.sleep(0.01)
            m.collect(conn)
        return len(seen), sql("SELECT lost FROM monitor_domain")[0][0]

    assert look(3600) == (1, False) and seen[0] == ("p.example", "/", "", True)
    assert look(3 * 86400) == (2, False) and seen[0] == ("p.example", "t", True)  # site down: monitoring goes on
    answers["proof"] = False
    assert look(90000) == (2, False)
    assert look(3 * 86400) == (2, True)
    assert look(3 * 86400) == (1, True)  # rests, only the proof is looked for
    answers["proof"] = True
    assert look(3 * 86400) == (2, False)
    ml.proved(conn, "p.example", "")  # an own server: never asked for a proof
    answers["proof"] = False
    assert look(30 * 86400) == (1, False) and seen[0] == ("p.example", "/", "", True)
    ml.forget_domain(conn, "p.example")
    assert not ml.overview(conn, ENT)[0]["proven"]


class Kind:
    """What a plugin may add (api.monitor_kind)."""

    min_interval_s = 300
    ready = True

    def clean(self, cur, config):
        if not config.get("cred"):
            raise ml.MonitorError("monitor_no_cred")
        return {"cred": str(config["cred"])}

    def prepare(self, cur, config):
        return "secret of " + config["cred"] if self.ready else None

    def ask(self, check, public_only, prepared):
        self.asked = (check["domain"], check["path"], public_only, prepared)
        return OK

    def wait(self, reason, fails):
        return {1: 900}.get(fails, 3600) if reason == "rejected" else 0


REJECTED = {**BAD, "status": 200, "reason": "rejected"}


def test_kind_of_a_plugin():
    reset()
    kind = Kind()
    kinds = {"x": kind}

    def make(**data):
        return ml.add(
            conn, "a.example", {**BASE, "kind": "x", "config": {"cred": "probe", "more": 1}, **data}, ENT, "1", lambda d: ml.proved(conn, d, "t"), kinds
        )

    def once(**kw):
        sql("UPDATE monitor_check SET next_at = now()")
        m = monitor(kinds=lambda: kinds, **kw)
        m.tick(conn)
        while m._open:
            time.sleep(0.01)
            m.collect(conn)

    def now(**kw):
        return ml.overview(conn, ENT, kinds)[0]

    refused("monitor_bad_kind", lambda: make(kind="y"))
    refused("monitor_bad_kind", lambda: make(kind="self"))
    refused("monitor_kind_interval", lambda: make(interval_s=60))
    refused("monitor_no_cred", lambda: make(config=None))
    u = make()
    assert now()["config"] == {"cred": "probe"} and not now()["resting"] and "secret" not in repr(now())
    once(ask=lambda *a: 1 / 0)
    assert kind.asked == ("a.example", "/", True, "secret of probe") and now()["last_ok"]
    kind.ready = False
    del kind.asked
    once()
    assert now()["resting"] and not hasattr(kind, "asked")
    kinds.clear()  # no license: the check stays and rests
    once()
    assert now()["limited"]
    refused("monitor_bad_kind", ml.change, conn, u, {**BASE, "kind": "x"}, ENT, kinds)
    ml.change(conn, u, BASE, ENT)
    assert (now()["kind"], now()["config"], now()["last_at"], now()["limited"]) == ("", {}, None, False)


def test_kind_may_wait_longer():
    reset()
    kinds = {"x": Kind()}
    u = ml.add(conn, "a.example", {**BASE, "kind": "x", "config": {"cred": "probe"}}, ENT, "1", lambda d: ml.proved(conn, d, "t"), kinds)
    t0 = time.time() - 40000

    def put(at, result):
        ml.record(conn, asked(u), result, t0 + at, kinds)
        return round(sql("SELECT extract(epoch FROM next_at)::float8 FROM monitor_check")[0][0] - t0 - at)

    def now():
        return ml.overview(conn, ENT, kinds)[0]

    put(0, OK)
    assert put(300, REJECTED) == 900 and now()["fails"] == 1 and now()["wait_s"] == 900
    assert put(1200, REJECTED) == 3600 and (now()["down_since"], now()["down_reason"]) == (int(t0 + 300), "rejected")
    assert put(4800, REJECTED) == 3600 and now()["wait_s"] == 3600
    ml.cred_changed(conn, "other")
    assert sql("SELECT next_at > to_timestamp(%s) FROM monitor_check", t0 + 8000)[0][0]
    ml.cred_changed(conn, "probe")
    put(8400, OK)
    o = ml.history(conn, u, "day")["outages"][0]
    assert o["recovered"] and o["ended_at"] - o["started_at"] == 8100
    assert round(sql("SELECT sum(span_s) FROM monitor_result")[0][0]) == 8400 and now()["wait_s"] == 300  # the long wait is no gap


def test_own_dashboard():
    reset()
    with open(os.path.join(HERE, "migrations", "0016_monitor_kinds.sql"), encoding="utf-8") as fh:
        sql(fh.read())  # may run again
    for _ in range(3):
        add(limits=OS)  # it takes none of the three places
    refused("monitor_limit", lambda: add(limits=OS))
    kind = Kind()
    kind.prepare = lambda cur, config: True
    kinds = {"self": kind}
    last = ml.overview(conn, OS, kinds)[-1]
    assert (last["uuid"], last["kind"], last["domain"], last["proven"], last["limited"]) == ("self", "self", "", True, False)
    refused("monitor_fixed", ml.delete, conn, "self")
    ml.change(conn, "self", {"interval_s": 600, "slow_ms": 900, "path": "/x", "kind": "", "name": "x"}, OS, kinds)
    last = ml.overview(conn, OS, kinds)[-1]
    assert (last["path"], last["kind"], last["name"], last["interval_s"], last["slow_ms"]) == ("/healthz", "self", "", 600, 900)
    m = monitor(OS, kinds=lambda: kinds)
    assert "self" in [c["kind"] for c in m.due(conn, 9, time.time() + 9999)]
    assert ml.domain_of_check(conn, "self") == ""
    ml.pause(conn, "self", True)
    assert "self" not in [c["kind"] for c in m.due(conn, 9, time.time() + 9999)]
    sql("UPDATE monitor_domain SET tried_at = now() - interval '90 days'")
    ml.tidy(conn, 7, 30)
    assert ml.overview(conn, OS, kinds)[-1]["proven"]


def test_certificate_switch():
    reset()
    u = add(cert_check=False)
    assert state(u)["cert_check"] is False
    ml.change(conn, u, BASE, ENT)
    assert state(u)["cert_check"] is True


def test_tidy():
    reset()
    u = add()
    now = time.time()
    for days in (40, 20, 1):
        feed(u, (0, OK), start=now - days * 86400)
    ml.tidy(conn, 30, 400)
    assert sql("SELECT count(*) FROM monitor_result")[0][0] == 2 and sql("SELECT count(*) FROM monitor_day")[0][0] == 3
    ml.tidy(conn, 7, 30)
    assert sql("SELECT count(*) FROM monitor_result")[0][0] == 1 and sql("SELECT count(*) FROM monitor_day")[0][0] == 2


def test_loop():
    reset()
    for n in range(8):
        add(f"s{n}.example")
    running, most, lock = [0], [0], threading.Lock()

    def ask(*args):
        with lock:
            running[0] += 1
            most[0] = max(most[0], running[0])
        time.sleep(0.05)
        with lock:
            running[0] -= 1
        if args[0] == "s3.example":
            raise RuntimeError("secret detail")
        return OK

    m, second = monitor(ask=ask), monitor(ask=lambda *a: 1 / 0)
    ml.random.uniform = lambda a, b: 0
    m.start()
    time.sleep(0.5)
    second.start()  # the database already has a loop
    end = time.time() + 15
    while time.time() < end and sql("SELECT count(*) FROM monitor_result")[0][0] < 7:
        time.sleep(0.1)
    assert sql("SELECT count(*) FROM monitor_result")[0][0] == 7 and most[0] == ml.WORKERS
    time.sleep(0.6)
    assert [k for a, k in m.log] == [{"error": "RuntimeError"}] and not second.log  # no text of the error


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("ok", name)
os._exit(0)  # the loops never end
