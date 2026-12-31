#!/usr/bin/env python3
"""HTTP tests for saved comparisons and the helper that evaluates one for the Enterprise plugin.

Real in-process server + real Postgres; the plugin's evaluate function is a stand-in.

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

KEY_HEX = "11" * 32
os.environ.update(
    {"SESSION_SECRET": "config-test-secret", "DASH_ADMIN_EMAIL": "admin@example.com", "DASH_ADMIN_PASSWORD": "start-password-123", "DASH_CRED_KEY": KEY_HEX}
)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
from http.server import ThreadingHTTPServer  # noqa: E402

import comparelib  # noqa: E402
import configlib  # noqa: E402
import fakecontrol  # noqa: E402
import server  # noqa: E402

server.EPOCH_CACHE_TTL = 0
KEY = bytes.fromhex(KEY_HEX)


def db():
    return psycopg2.connect(**server.PG)


conn = db()
conn.autocommit = True
with conn.cursor() as cur:
    cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
conn.close()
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
OWNER = Client()
OWNER.jar["sqa_dash"] = server.sign_session("42", 2**33)


def wipe():
    with db() as c, c.cursor() as cur:
        cur.execute("TRUNCATE sqa_setting, sqa_cred, qa_runs, sqa_findings, sqa_ai_eval, sqa_ai_message, sqa_compare")
        for r in ("r1", "r2", "r3"):
            cur.execute("INSERT INTO qa_runs (run_uuid, suite, status, passed, failed) VALUES (%s, 'security', 'passed', 1, 0)", (r,))
        cur.execute("INSERT INTO sqa_findings (run_uuid, tool, severity, name) VALUES ('r1', 'zap', 'high', 'Old gap')")


def save(runs, name="Update", uuid="", section="security", who=ADMIN):
    return who.api("/api/compare/save", {"section": section, "name": name, "runs": runs, "uuid": uuid})[:2]


def listed(section="security", hidden=False):
    r, raw = ADMIN.req("GET", f"/api/compare/list?section={section}" + ("&include_hidden=1" if hidden else ""))
    assert r.status == 200, (r.status, raw)
    return json.loads(raw)


def opened(uuid):
    r, raw = ADMIN.req("GET", f"/api/compare/saved?uuid={uuid}")
    return r.status, json.loads(raw)


def evaluate(entry, key, compare, runs, findings, public_only, secrets_):
    assert (entry["model"], key, secrets_) == ("m1", "ai-secret-key", ["ai-secret-key", "testpass-77"])
    assert [r["run_uuid"] for r in runs] == compare["run_uuids"] and len(findings) == len(runs)
    return {"verdict": "ok", "summary_md": "Better: " + findings[0][0]["name"], "model": "m1", "tokens_in": 7, "tokens_out": 3}


class Handler:
    """Catches what _ai_compare answers; the session check is the only other thing it asks of the request."""

    def __new__(cls, reader=False):
        h = server.Handler.__new__(server.Handler)
        h.sent = []
        h._send = lambda status, raw: h.sent.append((status, json.loads(raw)))
        h._session_read_only = lambda: reader
        return h


def run_ai(uuid, fn=evaluate, reader=False):
    h = Handler(reader)
    h._ai_compare(uuid, fn)
    return h.sent[-1]


def test_save_list_open():
    wipe()
    st, res = save(["r1", "r2"])
    assert st == 200 and res["status"] == "ok"
    data = listed()
    assert [(c["name"], c["run_uuids"], c["evals"]) for c in data["compares"]] == [("Update", ["r1", "r2"], 0)]
    assert set(data["runs"]) == {"r1", "r2"} and data["runs"]["r1"]["status"] == "passed"
    assert listed("smoke")["compares"] == []
    st, one = opened(res["uuid"])
    assert st == 200 and one["compare"]["evals"] == [] and set(one["runs"]) == {"r1", "r2"}
    assert opened("nope")[0] == 404 and ADMIN.req("GET", "/api/compare/list?section=x")[0].status == 400


def test_same_runs_once_rename_and_rebase():
    wipe()
    first = save(["r1", "r2"])[1]["uuid"]
    assert save(["r1", "r2"], "Again")[1]["uuid"] == first and listed()["compares"][0]["name"] == "Update"
    assert save(["r1", "r2"], "Renamed", first)[1]["uuid"] == first
    assert save(["r2", "r1"], "Renamed", first)[1]["uuid"] == first  # not evaluated yet: the baseline just changes
    assert [(c["name"], c["run_uuids"]) for c in listed()["compares"]] == [("Renamed", ["r2", "r1"])]
    comparelib.add_eval(db(), first, "t1", evaluate_result())
    second = save(["r1", "r2"], "Other baseline", first)[1]["uuid"]
    assert second != first and len(listed()["compares"]) == 2
    assert opened(first)[1]["compare"]["run_uuids"] == ["r2", "r1"]


def evaluate_result():
    return {"verdict": "ok", "summary_md": "x", "model": "m", "tokens_in": 1, "tokens_out": 1}


def test_refused():
    wipe()
    for runs in (["r1"], ["r1", "gone"], ["r1", "r1"], "r1,r2"):
        assert save(runs) == (200, {"status": "failed", "reason": "compare_bad_runs"}), runs
    assert save(["r1", "r2"], " ")[1]["reason"] == "compare_bad_name"
    assert save(["r1", "r2"], section="settings")[1]["reason"] == "compare_bad_section"
    assert save(["r1", "r2"], uuid="nope")[1]["reason"] == "compare_not_found"
    assert listed()["compares"] == []


def test_rights():
    wipe()
    anon = Client()
    assert anon.api("/api/compare/save", {})[0] == 401
    for path in ("/api/compare/list?section=security", "/api/compare/saved?uuid=x"):
        assert anon.req("GET", path)[0].status == 401
    assert ADMIN.api("/api/compare/save", {}, csrf=False)[0] == 403
    op = Client()
    op.jar["sqa_dash"] = server.sign_session("7", 2**33, True)
    with fakecontrol.managed(server):
        assert save(["r1", "r2"], who=op) == (403, {"error": "read_only"})
        assert save(["r1", "r2"], who=OWNER)[1]["status"] == "ok"  # public_only


def test_hide_and_restore():
    wipe()
    uuid = save(["r1", "r2"])[1]["uuid"]
    assert ADMIN.api("/api/hide", {"scope": "compare", "ids": [uuid]})[1]["affected"] == 1
    assert listed()["compares"] == [] and listed(hidden=True)["compares"][0]["hidden"] is True
    assert ADMIN.api("/api/unhide", {"scope": "compare", "ids": [uuid]})[1]["affected"] == 1
    assert len(listed()["compares"]) == 1


def test_ai():
    wipe()
    uuid = save(["r1", "r2"])[1]["uuid"]
    assert run_ai(uuid) == (200, {"status": "failed", "reason": "ai_not_configured"})
    assert ADMIN.api("/api/ai/connection", {"provider": "openai", "model": "m1", "key": "ai-secret-key"})[1]["status"] == "ok"
    configlib.put_cred(db(), "admin", "u", "", "testpass-77", KEY)
    assert run_ai(uuid, reader=True) == (403, {"error": "read_only"})
    assert run_ai("nope")[1]["reason"] == "ai_no_compare"
    st, body = run_ai(uuid)
    assert (st, body["status"], body["verdict"]) == (200, "ok", "ok") and body["eval"] > 0
    assert run_ai(uuid)[1]["status"] == "ok"  # evaluated again: both versions stay
    evals = opened(uuid)[1]["compare"]["evals"]
    assert [e["summary_md"] for e in evals] == ["Better: Old gap"] * 2 and listed()["compares"][0]["evals"] == 2
    assert json.loads(ADMIN.req("GET", "/api/ai_eval?run=r1")[1]) == []  # not an evaluation of the run

    def broken(*_args):
        raise RuntimeError("secret detail")

    assert run_ai(uuid, broken) == (500, {"error": "ai_failed"}) and not server.AI_LOCK.locked()
    server.AI_LOCK.acquire()
    try:
        assert run_ai(uuid)[1]["reason"] == "ai_busy" and server.AI_LOCK.locked()
    finally:
        server.AI_LOCK.release()
    with db() as c, c.cursor() as cur:
        cur.execute("DELETE FROM qa_runs WHERE run_uuid = 'r2'")
    assert run_ai(uuid)[1]["reason"] == "ai_runs_missing"
    assert set(opened(uuid)[1]["runs"]) == {"r1"}  # still opens, still renames
    assert save(["r1", "r2"], "New name", uuid)[1]["uuid"] == uuid


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
