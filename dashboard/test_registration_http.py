#!/usr/bin/env python3
"""HTTP tests of the registration: form, confirmation, move, consent, usage report, both modes.

Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
"""

import os
import sys

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

os.environ.update(
    {
        "SESSION_SECRET": "config-test-secret",
        "DASH_ADMIN_EMAIL": "admin@example.com",
        "DASH_ADMIN_PASSWORD": "start-password-123",
        "RUNNER_TOKEN": "r" * 40,
        "DASH_REGISTER_URL": "https://app.testballoon.com",
    }
)

import http.client  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402
from http.server import ThreadingHTTPServer  # noqa: E402
from urllib.parse import urlencode  # noqa: E402

import psycopg2  # noqa: E402

import fakecontrol  # noqa: E402
import server  # noqa: E402

server.EPOCH_CACHE_TTL = 0


def sql(query, *params):
    c = psycopg2.connect(**server.PG)
    try:
        with c, c.cursor() as cur:
            cur.execute(query, params)
            return cur.fetchall() if cur.description else None
    finally:
        c.close()


sql("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
server.run_migrations(retries=1)
assert server.bootstrap_local_admin() == "created"
_httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
threading.Thread(target=_httpd.serve_forever, daemon=True).start()


class Client:
    def __init__(self, session=""):
        self.jar = {"sqa_dash": session} if session else {}

    def req(self, method, path, body=None, headers=None):
        h = {**(headers or {}), **({"Cookie": "; ".join(f"{k}={v}" for k, v in self.jar.items())} if self.jar else {})}
        c = http.client.HTTPConnection("127.0.0.1", _httpd.server_address[1], timeout=30)
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read().decode("utf-8", "replace")
        for k, v in r.getheaders():
            if k.lower() == "set-cookie":
                name, val = v.split(";", 1)[0].split("=", 1)
                self.jar[name] = val
        c.close()
        return r.status, data

    def form(self, path, **fields):
        csrf = re.search(r'name="csrf" value="([^"]+)"', self.req("GET", path)[1]).group(1)
        return self.req("POST", path, urlencode({"csrf": csrf, **fields}), {"Content-Type": "application/x-www-form-urlencoded"})

    def post(self, path, body=None, csrf=True):
        code, data = self.req("POST", path, json.dumps(body or {}), {"X-SQA-CSRF": "1"} if csrf else {})
        return code, json.loads(data)

    def get(self, path):
        code, data = self.req("GET", path)
        return code, json.loads(data)


ADMIN = Client()
ADMIN.form("/login", email="admin@example.com", password="start-password-123")
ADMIN.form("/password", current="start-password-123", new="a-much-better-password", confirm="a-much-better-password")
ADMIN.jar = {}
assert ADMIN.form("/login", email="admin@example.com", password="a-much-better-password")[0] == 302

FORM = {
    "email": "kim@example.com",
    "firstname": "Kim",
    "lastname": "Muster",
    "organisation": "School",
    "orgtype": "school",
    "country": "DE",
    "move": "",
    "lang": "de",
    "usage": False,
}
UUID = "0f8fad5b-d9cb-469f-a165-70867728950e"
calls = []  # what left the dashboard
answers = {
    "register": {"status": "ok", "reason": "", "uuid": UUID},
    "sync": {"status": "pending", "uuid": UUID},
    "unregister": {"status": "ok"},
    "usage": {"status": "ok"},
}


def fake_call(name, args):
    calls.append((name, args))
    if answers[name] is None:
        raise server.registerlib.Unreachable
    return answers[name]


server.register_call = fake_call
server.DASH_PUBLIC_URL = "https://qa.example.com"


def state(client=ADMIN):
    code, got = client.get("/api/registration")
    assert code == 200, got
    return got


def tick(seconds, managed=False):
    server._runner_db(server.registerlib.tick, fake_call, {**server.this_system(), "edition": server.CONTROL.edition()}, managed, time.time() + seconds)


def kv(name):
    rows = sql("SELECT v FROM dash_kv WHERE k = %s", name)
    return json.loads(rows[0][0]) if rows else {}


def job(kind, params="{}", by="1", cloud=None):
    sql(
        "INSERT INTO runner_job (uuid, kind, target_url, params, run_uuid, created_by, engine_jti, created_at) VALUES "
        "(gen_random_uuid()::text, %s, 'https://secret.example/path', %s::jsonb, gen_random_uuid()::text, %s, %s, now() + interval '1 hour')",
        kind,
        params,
        by,
        cloud,
    )


def test_rights():
    assert Client().get("/api/registration")[0] == 401
    for path in server.REGISTRATION_PATHS:
        assert Client().post(path)[0] == 401
        assert ADMIN.post(path, {}, csrf=False)[0] == 403
    assert not calls


def test_form_and_failure():
    got = state()
    assert (got["state"], got["usage"], got["managed"], got["email"]) == ("", False, False, "admin@example.com")
    assert ADMIN.post("/api/registration/save", {**FORM, "country": ""})[1] == {"status": "invalid", "errors": {"country": "required"}}
    assert not calls
    answers["register"], ok = None, answers["register"]
    assert ADMIN.post("/api/registration/save", FORM)[1] == {"status": "failed", "reason": "unreachable"}
    answers["register"] = ok
    assert state()["state"] == "" and state()["form"]["firstname"] == "Kim"
    assert ADMIN.post("/api/registration/save", FORM)[1] == {"status": "ok"}
    assert calls[0][1]["key"] == calls[1][1]["key"]  # The same registration after a timeout.
    sent = calls[1][1]
    assert sent["address"] == "https://qa.example.com" and sent["edition"] == "os" and "usage" not in sent
    got = state()
    assert (got["state"], got["uuid"], got["usage"]) == ("pending", UUID, False)
    assert sent["key"] not in json.dumps(got)


def test_sync():
    calls.clear()
    tick(60)
    assert not calls
    answers["sync"] = {"status": "confirmed", "uuid": UUID}
    tick(130)
    assert state()["state"] == "confirmed" and [c[0] for c in calls] == ["sync"]
    tick(2 * 86400)
    assert len(calls) == 1
    server.DASH_PUBLIC_URL = "https://new.example.com"
    tick(2 * 86400)
    assert calls[-1][1]["address"] == "https://new.example.com" and len(calls) == 2


def test_usage():
    calls.clear()
    job("qa")  # Before the consent: never counted.
    sql("UPDATE runner_job SET created_at = now() - interval '1 hour'")
    tick(8 * 86400)
    assert "usage" not in [c[0] for c in calls]
    assert ADMIN.post("/api/registration/usage", {"on": True})[1] == {"status": "ok"} and state()["usage"]
    job("a11y", '{"preset": "wcag22aa"}')
    job("loadtest", '{"threads": 20, "duration": 60, "zones": ["nbg1"], "path": "/secret"}', "unattended", "jti-secret")
    calls.clear()
    tick(3600)
    assert "usage" not in [c[0] for c in calls]  # Not right after switching it on.
    tick(8 * 86400)
    name, args = calls[-1]
    assert name == "usage" and sorted(args) == ["counts", "edition"] and args["edition"] == "os"
    got = {(c["kind"], c["field"], c["value"]): c["amount"] for c in args["counts"]}
    assert got[("accessibility", "preset", "wcag22aa")] == got[("performance", "start", "automatic")] == got[("performance", "place", "cloud")] == 1
    assert not [k for k in got if k[0] == "qa"]
    assert not any(word in json.dumps(args) for word in ("secret", "example", UUID, "tbr_"))
    # Sent once, and nothing is kept once it is switched off.
    calls.clear()
    tick(17 * 86400)
    assert "usage" not in [c[0] for c in calls]
    assert ADMIN.post("/api/registration/usage", {"on": False})[0] == 200 and kv("usage") == {}


def test_delete_and_unknown():
    ADMIN.post("/api/registration/usage", {"on": True})
    answers["unregister"] = None
    assert ADMIN.post("/api/registration/delete")[1] == {"status": "failed", "reason": "unreachable"} and state()["state"] == "confirmed"
    answers["unregister"] = {"status": "ok"}
    old = kv("registration")["key"]
    assert ADMIN.post("/api/registration/delete")[1] == {"status": "ok"}
    got = state()
    assert (got["state"], got["uuid"], got["usage"], got["form"]["firstname"]) == ("", "", False, "Kim")
    # Registered again with the old number and the consent; then it expires on the other side.
    assert ADMIN.post("/api/registration/save", {**FORM, "move": UUID.upper(), "usage": True})[1] == {"status": "ok"}
    assert calls[-1][1]["move"] == UUID and calls[-1][1]["key"] != old and state()["usage"]
    answers["sync"] = {"status": "unknown", "uuid": ""}
    tick(200)
    assert (state()["state"], state()["usage"], state()["form"]["firstname"]) == ("", False, "Kim")


def test_needs_https_and_off():
    server.DASH_PUBLIC_URL = "http://qa.example.com"
    assert ADMIN.post("/api/registration/save", FORM)[1] == {"status": "failed", "reason": "https"}
    base, server.DASH_REGISTER_URL = server.DASH_REGISTER_URL, ""
    assert state()["available"] is False
    assert ADMIN.post("/api/registration/usage", {"on": True})[0] == 404
    server.DASH_REGISTER_URL = base


def test_managed():
    class Outside(fakecontrol.Outside):
        def edition(self):
            return "partner"

    with fakecontrol.managed(server, Outside()):
        reader, owner = (Client(server.sign_session(u, 2**33, op)) for u, op in (("7", True), ("42", False)))
        for path in server.REGISTRATION_PATHS:
            assert reader.post(path) == (403, {"error": "read_only"})
        assert owner.post("/api/registration/save", FORM)[0] == 404
        got = state(owner)
        assert (got["managed"], got["state"], got["usage"], got["form"]) == (True, "", False, {})
        assert owner.post("/api/registration/usage", {"on": True})[0] == 200 and state(owner)["usage"]
        calls.clear()
        tick(8 * 86400, managed=True)
        assert [c[0] for c in calls] == ["usage"] and calls[0][1]["edition"] == "partner"


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("ok", name)
