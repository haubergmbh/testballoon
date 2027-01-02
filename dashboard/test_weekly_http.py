#!/usr/bin/env python3
"""The weekly test and the download of all results over HTTP, against a real Postgres. Drops the `public` schema of the scratch DB.

Skips without PGHOST unless REQUIRE_PG=1.
"""

import http.client
import json
import os
import re
import sys
import threading
from datetime import UTC, datetime, timedelta
from http.server import ThreadingHTTPServer
from urllib.parse import urlencode

HERE = os.path.dirname(os.path.abspath(__file__))
if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)
os.environ.update(
    {
        "SESSION_SECRET": "weekly-test-secret",
        "DASH_ADMIN_EMAIL": "admin@example.com",
        "DASH_ADMIN_PASSWORD": "start-password-123",
        "RUNNER_TOKEN": "r" * 40,
        "DASH_CRED_KEY": "22" * 32,
    }
)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
import fakecontrol  # noqa: E402
import server  # noqa: E402
import weeklylib as wl  # noqa: E402

server.EPOCH_CACHE_TTL = 0


def sql(query, params=()):
    conn = psycopg2.connect(**server.PG)
    try:
        with conn, conn.cursor() as cur:
            cur.execute(query, params)
            return cur.fetchall() if cur.description else cur.rowcount
    finally:
        conn.close()


sql("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
server.run_migrations(retries=1)
assert server.bootstrap_local_admin() == "created"
sql("INSERT INTO dash_target (domain, verified_at, checked_at) VALUES ('a.example', now(), now())")
SPEC, LOAD = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
sql("INSERT INTO sqa_spec (uuid, name, kind, spec_content) VALUES (%s, 'Login', 'recorded', 'x'), (%s, 'Plan', 'load', 'x')", (SPEC, LOAD))
_httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
threading.Thread(target=_httpd.serve_forever, daemon=True).start()
GOOD = {"kind": "security", "domain": "a.example", "day": 1, "at": "10:00", "tz": "Europe/Berlin", "enabled": True}
MONDAY = datetime(2027, 1, 4, 9, 0, tzinfo=UTC)  # 10:00 in Berlin


class Client:
    def __init__(self):
        self.jar = {}

    def req(self, method, path, body=None, form=None, headers=None):
        h = {"Cookie": "; ".join(f"{k}={v}" for k, v in self.jar.items()), **(headers or {})}
        if form is not None:
            body, h["Content-Type"] = urlencode(form), "application/x-www-form-urlencoded"
        c = http.client.HTTPConnection("127.0.0.1", _httpd.server_address[1], timeout=30)
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read().decode()
        for k, v in r.getheaders():
            if k.lower() == "set-cookie":
                name, value = v.split(";", 1)[0].split("=", 1)
                self.jar[name] = value
        c.close()
        return r, data

    def sign_in(self, password, new=None):
        csrf = lambda path: re.search(r'name="csrf" value="([^"]+)"', self.req("GET", path)[1]).group(1)  # noqa: E731
        self.jar = {}
        self.req("POST", "/login", form={"csrf": csrf("/login"), "email": "admin@example.com", "password": password})
        if new:
            self.req("POST", "/password", form={"csrf": csrf("/password"), "current": password, "new": new, "confirm": new})

    def api(self, path, body=None, csrf=True):
        r, data = self.req("GET" if body is None else "POST", path, None if body is None else json.dumps(body), headers={"X-SQA-CSRF": "1"} if csrf else None)
        return r.status, json.loads(data)


ADMIN = Client()
ADMIN.sign_in("start-password-123", "a-much-better-password")
ADMIN.sign_in("a-much-better-password")


def plan():
    return ADMIN.api("/api/weekly")[1]["plan"]


def claim(now):
    return server._runner_db(wl.claim, now)


def test_due_slot():
    due = lambda *a: wl.due_slot(1, "10:00", "Europe/Berlin", datetime(*a, tzinfo=UTC))  # noqa: E731
    assert due(2027, 1, 4, 8, 59) is None and due(2027, 1, 4, 9, 0) == MONDAY == due(2027, 1, 4, 14, 59)
    assert due(2027, 1, 4, 15, 0) is None and due(2027, 1, 5, 9, 0) is None
    assert due(2027, 7, 5, 8, 0) == datetime(2027, 7, 5, 8, 0, tzinfo=UTC)  # summer time
    # Sunday 23:00 is still made up for on Monday morning
    assert wl.due_slot(7, "23:00", "UTC", datetime(2027, 1, 4, 4, 0, tzinfo=UTC)) == datetime(2027, 1, 3, 23, 0, tzinfo=UTC)
    # the hour the clocks skip still has an appointment
    assert wl.due_slot(7, "02:30", "Europe/Berlin", datetime(2027, 3, 28, 2, 0, tzinfo=UTC))


def test_who_may():
    nobody = Client()
    assert nobody.api("/api/weekly")[0] == 401 and nobody.api("/api/weekly/save", GOOD)[0] == 401
    assert nobody.req("GET", "/api/results/download")[0].status == 401
    assert ADMIN.api("/api/weekly/save", GOOD, csrf=False)[0] == 403 and ADMIN.api("/api/weekly/delete", {}, csrf=False)[0] == 403
    looks = Client()
    looks.jar = {"sqa_dash": server.sign_session("7", 2**33, True)}
    with fakecontrol.managed(server, fakecontrol.Outside()):
        assert looks.api("/api/weekly/save", GOOD) == (403, {"error": "read_only"})
        assert looks.api("/api/weekly") == (200, {"available": False})  # whoever manages it brings schedules
    assert plan() is None


def test_save():
    for field, bad in (
        ("kind", "performance"),
        ("kind", ["set"]),
        ("kind", "scan"),
        ("domain", "b.example"),
        ("domain", None),
        ("day", 0),
        ("day", 8),
        ("day", True),
        ("day", "1"),
        ("at", "24:00"),
        ("at", "1:00"),
        ("at", "10:00\n"),
        ("tz", "Mars/Base"),
        ("tz", "../etc/passwd"),
    ):
        assert ADMIN.api("/api/weekly/save", {**GOOD, field: bad}) == (400, {"error": "invalid_" + field}), (field, bad)
    for spec in ("", None, LOAD, "x", [SPEC]):
        assert ADMIN.api("/api/weekly/save", {**GOOD, "kind": "qa", "spec_uuid": spec})[1] == {"error": "invalid_spec_uuid"}, spec
    assert plan() is None
    _, state = ADMIN.api("/api/weekly")
    assert state["available"] and state["domains"] == ["a.example"] and state["specs"] == [{"uuid": SPEC, "name": "Login", "site": ""}]
    assert ADMIN.api("/api/weekly/save", {**GOOD, "kind": "qa", "spec_uuid": SPEC}) == (200, {"status": "ok"})
    sql("UPDATE sqa_spec SET target = 'b.example' WHERE uuid = %s", (SPEC,))  # a test of another website
    assert ADMIN.api("/api/weekly")[1]["specs"][0]["site"] == "b.example"
    assert ADMIN.api("/api/weekly/save", {**GOOD, "kind": "qa", "spec_uuid": SPEC}) == (400, {"error": "invalid_spec_uuid"})
    sql("UPDATE sqa_spec SET target = '' WHERE uuid = %s", (SPEC,))
    assert ADMIN.api("/api/weekly/save", {**GOOD, "day": 3, "spec_uuid": SPEC})[0] == 200  # replaces it, there is only one
    assert sql("SELECT count(*) FROM weekly_run") == [(1,)]
    assert plan() == {**GOOD, "day": 3, "spec_uuid": "", "last_run_uuid": "", "last_reason": "", "last_slot": None}
    assert ADMIN.api("/api/weekly/delete", {}) == (200, {"status": "ok"}) and plan() is None


def test_starts_once():
    ADMIN.api("/api/weekly/save", GOOD)
    now = datetime.now(UTC)
    assert claim(now) is None  # just saved: nothing is made up for
    sql("UPDATE weekly_run SET last_slot = %s", (MONDAY - timedelta(days=7),))
    got = [None] * 8
    barrier = threading.Barrier(8)

    def one(i):
        barrier.wait()
        got[i] = claim(MONDAY + timedelta(minutes=5))

    threads = [threading.Thread(target=one, args=(i,)) for i in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sum(bool(g) for g in got) == 1 and claim(MONDAY + timedelta(hours=1)) is None
    assert claim(MONDAY + timedelta(days=7))["slot"] == MONDAY + timedelta(days=7)
    sql("UPDATE weekly_run SET last_slot = %s, enabled = false", (MONDAY - timedelta(days=7),))
    assert claim(MONDAY) is None  # paused


def due_now():
    """A plan whose appointment was a minute ago."""
    at = datetime.now(UTC) - timedelta(minutes=1)
    ADMIN.api("/api/weekly/save", {**GOOD, "day": at.isoweekday(), "at": at.strftime("%H:%M"), "tz": "UTC"})
    sql("UPDATE weekly_run SET last_slot = now() - interval '7 days'")


def test_job():
    due_now()
    server.weekly_job()
    done = plan()
    assert done["last_run_uuid"] and not done["last_reason"] and done["last_slot"]
    assert sql("SELECT kind, target_url FROM runner_job WHERE run_uuid = %s", (done["last_run_uuid"],)) == [("basecheck", "https://a.example")]
    assert sql("SELECT origin FROM run_start WHERE run_uuid = %s", (done["last_run_uuid"],)) == [("scheduled",)]
    server.weekly_job()
    assert sql("SELECT count(*) FROM runner_job") == [(1,)]
    sql("UPDATE dash_target SET verified_at = NULL, checked_at = NULL")
    sql("UPDATE weekly_run SET last_slot = now() - interval '7 days'")
    server.weekly_job()
    assert plan()["last_reason"] == "ownership_unverified" and not plan()["last_run_uuid"]
    sql("UPDATE dash_target SET verified_at = now(), checked_at = now()")
    # One lost proof does not cost the week: due again at once, and started a single time.
    count = sql("SELECT count(*) FROM runner_job")[0][0]
    server.weekly_job()
    assert plan()["last_run_uuid"] and not plan()["last_reason"] and plan()["last_slot"]
    server.weekly_job()
    assert sql("SELECT count(*) FROM runner_job") == [(count + 1,)]
    slot = sql("SELECT last_slot FROM weekly_run")[0][0]
    server._runner_db(wl.retry, slot)  # it has started
    assert sql("SELECT last_slot FROM weekly_run") == [(slot,)]
    sql("UPDATE weekly_run SET last_run_uuid = '', last_reason = 'ownership_unverified'")
    server._runner_db(wl.retry, slot, slot + timedelta(seconds=wl.RETRY_S))  # too late: the reason stands
    assert sql("SELECT last_slot FROM weekly_run") == [(slot,)]


def test_plugin_with_schedules_takes_over():
    due_now()
    count = sql("SELECT count(*) FROM runner_job")
    keep = server.PLUGINS.usable
    server.PLUGINS.usable = lambda: {"schedule"}
    try:
        server.weekly_job()
        assert ADMIN.api("/api/weekly") == (200, {"available": False}) and ADMIN.api("/api/weekly/save", GOOD)[0] == 404
        assert ADMIN.api("/api/weekly/delete", {})[0] == 404
    finally:
        server.PLUGINS.usable = keep
    assert sql("SELECT count(*) FROM runner_job") == count and plan()


def test_download():
    sql(
        "INSERT INTO qa_runs (run_uuid, target, suite, status, passed, failed, kpis, checks, hidden) "
        "SELECT 'run-' || n, 'https://a.example/', 'security', 'failed', 1, 1, '{\"x\": 1}', '[{\"name\": \"c\"}]', n = 3 FROM generate_series(1, 250) n"
    )
    sql(
        "INSERT INTO sqa_findings (run_uuid, tool, severity, name, cvss, hidden) VALUES ('run-1', 'zap', 'low', '<b>Ä</b> \"q\"', 4.5, false), "
        "('run-1', 'zap', 'info', 'second', NULL, true), ('run-250', 'zap', 'info', 'last', NULL, false)"
    )
    sql("INSERT INTO sqa_annotation (run_uuid, group_key, note_html) VALUES ('run-2', 'p', '<b>note</b><script>x</script>')")
    sql("INSERT INTO sqa_ai_eval (run_uuid, task_uuid, mode, summary_md) VALUES ('run-2', 't', 'evaluate', 'fine'), ('run-2', 'u', 'tip', 'no')")
    sql("INSERT INTO sqa_cred (label, username, secret) VALUES ('acc', 'user-in-secret', 'sealed-secret')")
    sql("INSERT INTO monitor_check (uuid, domain, path, interval_s, slow_ms) VALUES ('m1', 'a.example', '/', 300, 3000)")
    sql("INSERT INTO monitor_day SELECT id, '2026-12-01', 900, 30, 3, 2, 240, 130 FROM monitor_check WHERE uuid = 'm1'")
    r, text = ADMIN.req("GET", "/api/results/download")
    assert r.status == 200 and r.getheader("Content-Type") == "application/json" and r.getheader("Cache-Control") == "no-store"
    assert re.fullmatch(r'attachment; filename="testballoon-results-\d{8}-\d{6}\.json"', r.getheader("Content-Disposition"))
    data = json.loads(text)
    assert data["format"] == "testballoon-results" and data["format_version"] == 1 and data["dashboard_version"] == server.DASHBOARD_VERSION
    runs = {x["run_uuid"]: x for x in data["runs"]}
    assert len(data["runs"]) == len(runs) == 250 == int(sql("SELECT count(*) FROM qa_runs")[0][0])
    assert [f["name"] for f in runs["run-1"]["findings"]] == ['<b>Ä</b> "q"', "second"] and runs["run-1"]["findings"][0]["cvss"] == 4.5
    assert runs["run-1"]["findings"][1]["hidden"] and runs["run-3"]["hidden"] and runs["run-250"]["findings"][0]["name"] == "last"
    assert runs["run-4"]["checks"] == [{"name": "c"}] and runs["run-4"]["findings"] == [] and "id" not in runs["run-4"]
    assert [e["summary_md"] for e in runs["run-2"]["ai_evaluations"]] == ["fine"]
    assert runs["run-2"]["notes"][0]["note_html"].startswith("<b>note</b>") and "script" not in runs["run-2"]["notes"][0]["note_html"]
    check = next(m for m in data["monitoring"] if m["domain"] == "a.example")
    assert check["days"][0]["day"] == "2026-12-01" and check["outages"] == []
    assert "secret" not in text
    r, text = ADMIN.req("HEAD", "/api/results/download")
    assert r.status == 200 and not text and int(r.getheader("Content-Length")) > 1000


def test_download_empty():
    sql("TRUNCATE qa_runs, sqa_findings, sqa_annotation, sqa_ai_eval, monitor_check CASCADE")
    for _ in range(5):  # at once again: the lock is free before the answer
        data = json.loads(ADMIN.req("GET", "/api/results/download")[1])
        assert data["runs"] == [] and data["monitoring"] == []


if __name__ == "__main__":
    for name in [n for n in globals() if n.startswith("test_")]:
        globals()[name]()
        print("ok", name)
