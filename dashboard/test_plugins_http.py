#!/usr/bin/env python3
"""HTTP tests for the plugin contracts v2 and v3 with the reference plugin tb_example: page,
UI files, own table, write route, public routes, background job, runs without a session. Real in-process server + real Postgres.

Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
"""

import http.client
import json
import os
import re
import sys
import threading
from urllib.parse import urlencode

HERE = os.path.dirname(os.path.abspath(__file__))

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

os.environ.update(
    {
        "SESSION_SECRET": "plugin-test-secret",
        "DASH_ADMIN_EMAIL": "admin@example.com",
        "DASH_ADMIN_PASSWORD": "start-password-123",
        "RUNNER_TOKEN": "r" * 40,
        "DASH_PLUGINS_DIR": os.path.join(HERE, "..", "db", "fixtures", "plugins"),
    }
)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
from http.server import ThreadingHTTPServer  # noqa: E402

import fakecontrol  # noqa: E402
import server  # noqa: E402

server.EPOCH_CACHE_TTL = 0


def db():
    return psycopg2.connect(**server.PG)


conn = db()
conn.autocommit = True
with conn.cursor() as cur:
    cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
conn.close()
server.load_plugins()
server.run_migrations(retries=1)
assert server.bootstrap_local_admin() == "created"

_httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
PORT = _httpd.server_address[1]
threading.Thread(target=_httpd.serve_forever, daemon=True).start()


class Client:
    def __init__(self):
        self.jar = {}

    def req(self, method, path, form=None, headers=None, body=None):
        h = dict(headers or {})
        if self.jar:
            h["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.jar.items())
        if form is not None:
            body = urlencode(form)
            h["Content-Type"] = "application/x-www-form-urlencoded"
        c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=30)
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read().decode("utf-8", "replace")
        for k, v in r.getheaders():
            if k.lower() == "set-cookie":
                name, val = v.split(";", 1)[0].split("=", 1)
                if "Max-Age=0" in v:
                    self.jar.pop(name, None)
                else:
                    self.jar[name] = val
        c.close()
        return r, data

    def form_csrf(self, path):
        r, data = self.req("GET", path)
        assert r.status == 200, (path, r.status)
        return re.search(r'name="csrf" value="([^"]+)"', data).group(1)

    def api(self, path, body=None, csrf=True):
        h = {"Content-Type": "application/json"}
        if csrf:
            h["X-SQA-CSRF"] = "1"
        r, data = self.req("POST", path, body=json.dumps(body or {}), headers=h)
        return r.status, (json.loads(data) if data.startswith("{") else data), data


def admin():
    c = Client()
    c.req("POST", "/login", {"csrf": c.form_csrf("/login"), "email": "admin@example.com", "password": "start-password-123"})
    c.req(
        "POST",
        "/password",
        {"csrf": c.form_csrf("/password"), "current": "start-password-123", "new": "a-much-better-password", "confirm": "a-much-better-password"},
    )
    c.jar = {}
    r, _ = c.req("POST", "/login", {"csrf": c.form_csrf("/login"), "email": "admin@example.com", "password": "a-much-better-password"})
    assert r.status == 302, r.status
    return c


ADMIN = admin()


def test_config_announces_the_plugin():
    r, data = ADMIN.req("GET", "/api/config")
    cfg = json.loads(data)
    assert cfg["edition"] == "os" and cfg["features"] == ["example"]
    assert cfg["plugins"] == [{"name": "tb_example", "module": "/plugins/tb_example/index.js", "pages": ["/example"]}]


def test_ui_files_need_a_session_and_stay_inside_ui():
    r, data = ADMIN.req("GET", "/plugins/tb_example/index.js")
    assert r.status == 200 and r.getheader("Content-Type").startswith("application/javascript") and "register" in data
    assert r.getheader("Cache-Control") == "no-cache"
    assert Client().req("GET", "/plugins/tb_example/index.js")[0].status == 401
    for path in (
        "tb_example/../__init__.py",
        "tb_example/%2e%2e/__init__.py",
        "tb_example/%2Fetc/passwd",
        "tb_example/%00",
        "tb_example/",
        "tb_example",
        "other/index.js",
        "",
    ):
        assert ADMIN.req("GET", "/plugins/" + path)[0].status == 404, path


def test_write_route_uses_the_own_table():
    assert ADMIN.api("/api/example/notes", {"note": "x"}, csrf=False)[0] == 403
    assert Client().api("/api/example/notes", {"note": "x"})[0] == 401
    assert ADMIN.api("/api/example/notes", {})[0] == 400
    assert ADMIN.api("/api/example/notes", {"note": "first"})[0] == 200
    assert json.loads(ADMIN.req("GET", "/api/example/notes")[1])["notes"][-1] == "first"


def test_files_that_lie_elsewhere():
    away = {("screenshots", "r1/a.png"): b"picture", ("traces", "r1/t.zip"): b"0123456789"}
    down = []

    def read(store, name, start, end):
        if down:
            raise OSError("s3.example.com refused")
        return away[(store, name)][start:end]

    c = db()
    with c, c.cursor() as cur:
        cur.execute("INSERT INTO sqa_screenshot (run_uuid, s3_key) VALUES ('r1', 'r1/a.png'), ('r1', 'r1/gone.png') RETURNING id")
        shot = cur.fetchone()[0]
        cur.execute("INSERT INTO sqa_trace (run_uuid, path) VALUES ('r1', 'r1/t.zip') RETURNING id")
        trace = cur.fetchone()[0]
    c.close()
    assert ADMIN.req("GET", f"/api/screenshot/{shot}")[0].status == 404 and ADMIN.req("GET", f"/api/trace/{trace}")[0].status == 404
    server.PLUGINS.files = (lambda store, name: len(away[(store, name)]) if (store, name) in away else None, read)
    try:
        assert ADMIN.req("GET", f"/api/screenshot/{shot}")[1] == "picture"
        assert ADMIN.req("GET", f"/api/screenshot/{shot + 1}")[0].status == 404
        assert Client().req("GET", f"/api/screenshot/{shot}")[0].status == 401
        assert ADMIN.req("GET", f"/api/trace/{trace}")[1] == "0123456789"
        for wanted, status, body, span in (
            ("bytes=2-4", 206, "234", "bytes 2-4/10"),
            ("bytes=-3", 206, "789", "bytes 7-9/10"),
            ("bytes=8-99", 206, "89", "bytes 8-9/10"),
            ("bytes=10-", 416, "", "bytes */10"),
        ):
            r, data = ADMIN.req("GET", f"/api/trace/{trace}", headers={"Range": wanted})
            assert (r.status, data, r.getheader("Content-Range")) == (status, body, span), wanted
        down.append(True)
        for path in (f"/api/screenshot/{shot}", f"/api/trace/{trace}"):
            r, data = ADMIN.req("GET", path)
            assert r.status == 404 and "s3" not in data
    finally:
        server.PLUGINS.files = None


def test_public_routes_need_no_session_but_are_limited():
    c = Client()
    r, data = c.req("GET", "/api/public/example/ping?n=7")
    assert r.status == 200 and json.loads(data) == {"pong": "7"}
    r, data = c.req("POST", "/api/public/example/echo", body="abc")
    assert r.status == 200 and json.loads(data) == {"bytes": 3}
    assert c.req("POST", "/api/public/example/ping", body="")[0].status == 404
    assert c.req("GET", "/api/public/other")[0].status == 404
    assert c.req("POST", "/api/public/example/echo", body="x" * 65537)[0].status == 413
    server.PUBLIC_LIMIT = server.unattended.RateLimiter(limit=1)
    # The client's own X-Forwarded-For entries do not open a new bucket, only the hop our proxy added counts.
    codes = [c.req("GET", "/api/public/example/ping", headers={"X-Forwarded-For": f"10.0.0.{i}, 198.51.100.9"})[0].status for i in range(2)]
    assert codes == [200, 429]
    server.PUBLIC_LIMIT = server.unattended.RateLimiter()


def test_job_runs_once_and_holds_its_lock():
    runner = server.unattended.JobRunner(server.PLUGINS.jobs, db, server.dlog)
    assert runner.tick(1000) == ["tb_example.note"]
    other = db()
    other.autocommit = True
    with other.cursor() as cur:
        cur.execute("SELECT pg_try_advisory_lock(hashtext('dashjob:tb_example.note'))")
        assert cur.fetchone()[0]
    assert runner.tick(2000) == []
    other.close()


def rows(sql):
    c = db()
    with c.cursor() as cur:
        cur.execute(sql)
        out = cur.fetchall()
    c.close()
    return out


def test_unattended_start_external():
    proofs = {"value": ""}
    server.proof_fetch = lambda url: (200, proofs["value"])
    res = server.start_unattended("security", "https://ok.example.com", "scheduled")
    assert res == {"runs": [], "reason": "ownership_unverified"} and rows("SELECT count(*) FROM run_start") == [(0,)]
    proofs["value"] = server._runner_db(server.runnerq.proof_token, "ok.example.com")
    res = server.start_unattended("security", "https://ok.example.com", "scheduled")
    assert res["reason"] == "" and len(res["runs"]) == 1
    assert rows("SELECT run_uuid, kind, origin FROM run_start") == [(res["runs"][0], "security", "scheduled")]
    assert rows("SELECT created_by FROM runner_job") == [("unattended",)]
    # The ingest learns the origin from the queue, not from the runner.
    job, token = server._runner_db(server.runnerq.claim, 1)
    assert server._runner_db(server.runnerq.token_job, token)["origin"] == "scheduled"
    both = server.start_unattended("set", "ok.example.com", "event:plugin_update")
    assert len(both["runs"]) == 2 and both["reason"] == ""  # the open security check is skipped
    assert server.start_unattended("set", "ok.example.com", "webhook") == {"runs": [], "reason": "duplicate"}
    assert server.start_unattended("performance", "ok.example.com", "scheduled")["reason"] == "bad_kind"
    try:
        server.start_unattended("security", "ok.example.com", "evil")
    except ValueError:
        pass
    else:
        raise AssertionError("origin not checked")
    # The same pages in the same roles run once at a time; other roles are another test. The list names both.
    at = {"urls": ["https://ok.example.com/a"], "max_urls": 5}
    three = {**at, "roles": ["guest", "student", "trainer"], "crawl": {"max_urls": 5}}
    ids = server.start_unattended("qa", "https://ok.example.com", "manual", **three)["runs"]
    assert server.start_unattended("qa", "https://ok.example.com", "manual", **three) == {"runs": [], "reason": "duplicate"}
    ids += server.start_unattended("qa", "https://ok.example.com", "manual", **at)["runs"]
    listed = {r["task_uuid"]: (r["suite"], r["crawl"], r["shots"], r["roles"]) for r in ADMIN.api("/api/run/list")[1]["runs"] if r["kind"] == "qa"}
    assert listed == {ids[0]: ("scope", True, False, three["roles"]), ids[1]: ("scope", False, False, ["student"])}
    for job in server._runner_db(server.runnerq.list_jobs):
        if job["run_uuid"] in ids:
            assert server._runner_db(server.runnerq.cancel, job["uuid"]) == "cancelled"


def test_a_kind_with_its_own_runner():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.RunnerHandler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def claim(kind=None, token="r" * 40):
        c = http.client.HTTPConnection("127.0.0.1", httpd.server_address[1], timeout=30)
        c.request("POST", "/internal/runner/claim", json.dumps({"kind": kind, "stats": {"mem_used": 5}}), {"Authorization": "Bearer " + token})
        r = c.getresponse()
        return r.status, json.loads(r.read())

    def start(**more):
        return ADMIN.api("/api/run/start", {"kind": "example_scan", "target_url": "https://ok.example.com/", **more})[1]

    with db() as c, c.cursor() as cur:
        cur.execute("DELETE FROM runner_job")
    assert start() == {"status": "rejected", "reason": "runner_unavailable"}  # its runner never reported
    assert claim("example_scan", "x" * 40)[0] == 401 and claim("other")[0] == 400
    assert start()["reason"] == "runner_unavailable"
    assert claim("example_scan") == (200, {"job": None})
    proof = server._runner_db(server.runnerq.proof_token, "ok.example.com")
    server.proof_fetch = lambda url: (200, proof)
    assert start(mode="bad")["reason"] == "invalid_params"
    run = start()
    assert run["status"] == "queued" and claim()[1] == {"job": None}  # the usual runner does not take it
    job = claim("example_scan")[1]["job"]
    assert (job["run_uuid"], job["kind"], job["params"], job["timeout_s"]) == (run["task_uuid"], "example_scan", {"mode": "gentle"}, 600)
    shown = ADMIN.api("/api/run/list")[1]["runs"]
    assert [(r["kind"], r["status"]) for r in shown] == [("security", "running")]
    assert ADMIN.api("/api/runner/jobs")[1]["jobs"][0]["label"]["en"] == "Example"
    server._STATUS["body"] = None
    services = {s["name"]: s for s in json.loads(ADMIN.req("GET", "/api/status")[1])["services"]}
    assert (services["runner_example_scan"]["state"], services["runner_example_scan"]["mem_used"]) == ("ok", 5)
    assert server.accesslib.area_of("example_scan") == "security"
    assert len(server.start_unattended("example_scan", "https://ok.example.com", "scheduled")["runs"]) == 1
    server.PLUGINS.license_provider = lambda: set()
    try:  # without a license nothing starts, the old runs stay listed
        assert start()["reason"] == "invalid_kind" and claim("example_scan") == (200, {"job": None})
        assert len(ADMIN.api("/api/run/list")[1]["runs"]) == 2
    finally:
        server.PLUGINS.license_provider = None
    httpd.shutdown()
    with db() as c, c.cursor() as cur:
        cur.execute("DELETE FROM runner_job; DELETE FROM run_start; DELETE FROM dash_target")


def test_unattended_start_and_permission_of_a_control_plugin():
    asked, answer = [], {"reason": "", "fail": ""}

    class Outside(fakecontrol.Outside):
        def start_unattended(self, kind, target, origin, spec_uuid, target_uuid, urls, scope_prefix, max_urls):
            if answer["fail"]:
                raise server.runnerq.JobError(answer["fail"])
            asked.append((kind, target_uuid, urls, max_urls))
            return [(kind, "task-1")]

        def unattended_allow(self, handler, on):
            asked.append(on)
            return answer["reason"]

    with fakecontrol.managed(server, Outside()):
        assert server.start_unattended("qa", "ok.example.com", "webhook", target_uuid="t-1", urls=["https://ok.example.com/a"], max_urls=5) == {
            "runs": ["task-1"],
            "reason": "",
        }
        assert asked == [("qa", "t-1", ["https://ok.example.com/a"], 5)]
        assert rows("SELECT kind, origin FROM run_start WHERE run_uuid = 'task-1'") == [("qa", "webhook")]
        for fail, shown in (("daily_limit", "daily_limit"), ("fatal: host 10.0.0.1", "run_failed")):  # unknown reasons stay inside
            answer["fail"] = fail
            assert server.start_unattended("qa", "ok.example.com", "webhook") == {"runs": [], "reason": shown}
        # The permission starts with a plugin that needs it and ends with the last one.
        asked.clear()
        assert [server.unattended_allow(None, p, on) for p, on in (("a", True), ("b", True), ("a", False), ("b", False))] == [""] * 4
        assert asked == [True, True, False]
        answer["reason"] = "account_unavailable"
        assert server.unattended_allow(None, "a", True) == "account_unavailable"
        assert rows("SELECT count(*) FROM dash_kv WHERE k LIKE 'unattended.%'") == [(0,)]
    c = db()
    with c, c.cursor() as cur:
        cur.execute("DELETE FROM run_start")
    c.close()


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
    print("OK")
