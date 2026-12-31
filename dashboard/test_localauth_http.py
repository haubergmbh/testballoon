#!/usr/bin/env python3
"""HTTP flow tests for the local login through a real in-process server + real Postgres.

Covers: cold visit → login, CSRF, wrong password, lockout, forced change, local session rights,
features of the outside blocked, logout, session end after a password change, no sign-in from outside without a plugin.

Needs psycopg2, argon2-cffi and a scratch DB (PGHOST…); drops the `public` schema. Skips without
PGHOST unless REQUIRE_PG=1. Run: `PGHOST=localhost PGUSER=sqa PGPASSWORD=sqa PGDATABASE=sqa python3 test_localauth_http.py`
"""

import http.client
import json
import os
import re
import sys
import threading
import time
from urllib.parse import urlencode

HERE = os.path.dirname(os.path.abspath(__file__))

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

os.environ.update({"SESSION_SECRET": "http-test-secret", "DASH_ADMIN_EMAIL": "Admin@Example.com", "DASH_ADMIN_PASSWORD": "start-password-123"})

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
from http.server import ThreadingHTTPServer  # noqa: E402

import fakecontrol  # noqa: E402
import server  # noqa: E402

START = "start-password-123"
NEW = "a-much-better-password"
server.EPOCH_CACHE_TTL = 0  # see epoch changes at once


def reset_db():
    conn = psycopg2.connect(**server.PG)
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
    conn.close()
    server.run_migrations(retries=1)
    assert server.bootstrap_local_admin() == "created"


reset_db()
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

    def login_page(self):
        r, data = self.req("GET", "/login")
        assert r.status == 200, r.status
        return re.search(r'name="csrf" value="([^"]+)"', data).group(1)

    def login(self, email, password):
        csrf = self.login_page()
        return self.req("POST", "/login", {"csrf": csrf, "email": email, "password": password})

    def change(self, current, new, confirm=None):
        r, data = self.req("GET", "/password")
        assert r.status == 200, (r.status, r.getheader("Location"))
        csrf = re.search(r'name="csrf" value="([^"]+)"', data).group(1)
        return self.req("POST", "/password", {"csrf": csrf, "current": current, "new": new, "confirm": new if confirm is None else confirm})


def set_failed(n, locked):
    conn = psycopg2.connect(**server.PG)
    with conn, conn.cursor() as cur:
        cur.execute("UPDATE dash_local_account SET failed_count = %s, locked_until = " + ("now() + interval '1 minute'" if locked else "NULL"), [n])
    conn.close()


STATE = {}  # the session one test hands to the next


def test_01_external_cold_visit_goes_to_login():
    r, _ = Client().req("GET", "/")
    assert r.status == 302 and r.getheader("Location") == "/login"


def test_02_login_page_headers():
    r, data = Client().req("GET", "/login")
    assert r.status == 200 and "Sign in" in data
    assert "frame-ancestors 'none'" in r.getheader("Content-Security-Policy")
    assert r.getheader("Cache-Control") == "no-store"
    cookie = r.getheader("Set-Cookie")
    assert "sqa_csrf=" in cookie and "HttpOnly" in cookie and "SameSite=Strict" in cookie
    assert r.getheader("X-Robots-Tag") == "noindex, nofollow"  # sign-in pages stay out of search engines
    r, data = Client().req("GET", "/login", headers={"Accept-Language": "de-DE"})
    assert "Anmelden" in data


def test_03_csrf_required():
    c = Client()
    c.login_page()
    r, data = c.req("POST", "/login", {"csrf": "forged", "email": "admin@example.com", "password": START})
    assert r.status == 403 and "expired" in data
    r, _ = Client().req("POST", "/login", {"email": "admin@example.com", "password": START})
    assert r.status == 403


def test_04_wrong_password_and_unknown_email_look_the_same():
    r1, d1 = Client().login("admin@example.com", "wrong-password-x")
    r2, d2 = Client().login("nobody@example.com", "wrong-password-x")
    assert r1.status == r2.status == 401
    assert "E-mail or password is wrong." in d1 and "E-mail or password is wrong." in d2
    set_failed(0, False)


def test_05_lockout_returns_429():
    set_failed(4, False)
    r, data = Client().login("admin@example.com", "wrong-password-x")
    assert r.status == 429 and "Too many failed attempts" in data
    r, _ = Client().login("admin@example.com", START)
    assert r.status == 429
    set_failed(0, False)


def test_06_forced_change_flow():
    c = Client()
    r, _ = c.login("ADMIN@example.com", START)
    assert r.status == 302 and r.getheader("Location") == "/password"
    assert "sqa_pwc" in c.jar and "sqa_dash" not in c.jar
    # The change cookie is no session: the API stays closed, also when replayed as sqa_dash.
    r, _ = c.req("GET", "/api/config")
    assert r.status == 401
    forged = Client()
    forged.jar["sqa_dash"] = c.jar["sqa_pwc"]
    assert forged.req("GET", "/api/config")[0].status == 401
    # Rules are enforced.
    assert c.change(START, NEW, confirm=NEW + "x")[0].status == 400
    r, data = c.change("wrong-current-pass", NEW)
    assert r.status == 400 and "current password is wrong" in data
    r, data = c.change(START, "short")
    assert r.status == 400 and "at least 12" in data
    r, _ = c.change(START, NEW)
    assert r.status == 302 and r.getheader("Location") == "/"
    assert "sqa_dash" in c.jar and "sqa_pwc" not in c.jar
    STATE["session"] = c


def test_07_local_session_rights():
    c = STATE["session"]
    r, data = c.req("GET", "/api/config")
    assert r.status == 200, r.status
    cfg = json.loads(data)
    assert cfg["auth"] == "local"
    assert cfg["account_email"] == "admin@example.com" and cfg["edition"] == "os"
    assert cfg["managed"] is False and cfg["read_only"] is False
    assert cfg["login_url"] == "/login" and cfg["password_url"] == "/password"
    # Local data works, a run needs the local runner.
    assert c.req("GET", "/api/qa-runs")[0].status == 200
    r, data = c.req("POST", "/api/run/start", headers={"X-SQA-CSRF": "1", "Content-Type": "application/json"}, body="{}")
    assert r.status == 403 and json.loads(data)["error"] == "runner_unavailable"
    r, data = c.req("POST", "/api/hide", headers={"X-SQA-CSRF": "1", "Content-Type": "application/json"}, body=json.dumps({"scope": "run", "ids": [1]}))
    assert r.status in (200, 400), (r.status, data)
    assert json.loads(c.req("GET", "/api/sqa-targets")[1])["status"] == "unavailable"
    # The SPA is served; /login redirects a logged-in admin home.
    assert c.req("GET", "/")[0].status in (200, 404)  # 404 when no SPA build is present
    r, _ = c.req("GET", "/login")
    assert r.status == 302 and r.getheader("Location") == "/"


def test_08_old_password_and_new_login():
    assert Client().login("admin@example.com", START)[0].status == 401
    r, _ = Client().login("admin@example.com", NEW)
    assert r.status == 302 and r.getheader("Location") == "/"


def test_09_password_change_ends_other_sessions():
    a, b = Client(), Client()
    a.login("admin@example.com", NEW)
    b.login("admin@example.com", NEW)
    assert b.req("GET", "/api/config")[0].status == 200
    r, _ = a.change(NEW, "yet-another-password-1")
    assert r.status == 302
    assert a.req("GET", "/api/config")[0].status == 200
    assert b.req("GET", "/api/config")[0].status == 401
    STATE["session"] = a


def test_10_logout_goes_to_local_login():
    c = STATE["session"]
    r, _ = c.req("GET", "/logout")
    assert r.status == 302 and r.getheader("Location") == "/login"
    assert "sqa_dash" not in c.jar


def test_10b_login_returns_to_the_requested_page():
    c = Client()
    r, _ = c.req("GET", "/security/runs/run-1?lang=de&x=1")
    assert r.status == 302 and r.getheader("Location") == "/login"
    r, _ = c.login("admin@example.com", "yet-another-password-1")
    assert r.status == 302 and r.getheader("Location") == "/security/runs/run-1?lang=de"
    assert "sqa_return" not in c.jar
    # A forged cookie never leads off this host or to a non-page route.
    for bad in ("//evil.example", "https://evil.example", "/logout", "/qa?x=1", "/a\\b"):
        c = Client()
        c.jar["sqa_return"] = bad
        r, _ = c.login("admin@example.com", "yet-another-password-1")
        assert r.getheader("Location") == "/", bad


def test_10c_expired_session_goes_to_the_login_page_with_the_reason():
    c = Client()
    c.login("admin@example.com", "yet-another-password-1")
    left = json.loads(c.req("GET", "/api/config")[1])["session_expires_in"]
    assert 0 < left <= server.SESSION_TTL
    r, _ = c.req("GET", "/logout?expired=1&lang=de&return=/qa/settings")
    assert r.status == 302 and r.getheader("Location") == "/login?expired=1&lang=de"
    assert "sqa_dash" not in c.jar
    r, data = c.req("GET", "/login?expired=1&lang=de")
    assert r.status == 200 and "Deine Sitzung ist abgelaufen" in data and "<form" in data
    assert "abgelaufen" not in c.req("GET", "/login?lang=de")[1]
    r, _ = c.login("admin@example.com", "yet-another-password-1")
    assert r.getheader("Location") == "/qa/settings"


def test_11_no_sign_in_from_outside():
    r, _ = Client().req("GET", "/?auth_token=a.b.c")
    assert r.status == 401
    # Nor is a session cookie of someone else.
    c = Client()
    c.jar["sqa_dash"] = server.sign_session("7", 9999999999, True)
    assert c.req("GET", "/api/config")[0].status == 401


def test_12_reset_cli_forces_change():
    import contextlib
    import io

    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        server.reset_admin_cli()
    pw = re.search(r"one-time password (\S+)", out.getvalue()).group(1)
    assert Client().login("admin@example.com", "yet-another-password-1")[0].status == 401
    r, _ = Client().login("admin@example.com", pw)
    assert r.status == 302 and r.getheader("Location") == "/password"


def test_13_sign_in_from_outside():
    try:
        with fakecontrol.managed(server):
            managed_sign_in()
    finally:
        server.LOCAL_LOGIN = True


def managed_sign_in():
    r, _ = Client().req("GET", "/")
    assert r.getheader("Location") == "https://panel.example/in"
    sso = Client()
    sso.jar["sqa_dash"] = server.sign_session("7", 9999999999, False)
    cfg = json.loads(sso.req("GET", "/api/config")[1])
    assert cfg["account_email"] == ""
    assert cfg["auth"] == "outside" and cfg["managed"] is True
    assert sso.req("GET", "/logout")[0].getheader("Location") == "https://panel.example/out"
    # Local admin as emergency access when configured: works, but without what only the outside can do.
    server.LOCAL_LOGIN = True
    c = Client()
    pw = "managed-emergency-pass"
    conn = psycopg2.connect(**server.PG)
    with conn, conn.cursor() as cur:
        cur.execute("UPDATE dash_local_account SET pw_hash = %s, must_change = FALSE", [server.localauth.hash_password(pw)])
    conn.close()
    assert c.login("admin@example.com", pw)[0].status == 302
    cfg = json.loads(c.req("GET", "/api/config")[1])
    assert cfg["auth"] == "local" and cfg["managed"] is True and cfg["control"] is False
    # Without DASH_ADMIN_EMAIL there is no local login at all, and local sessions stop working.
    server.LOCAL_LOGIN = False
    assert Client().req("GET", "/login")[0].status == 404
    assert Client().req("POST", "/login", {"csrf": "x"})[0].status == 404
    assert c.req("GET", "/api/config")[0].status == 401


def test_13b_further_accounts_of_a_managed_dashboard():
    class Outside(fakecontrol.Outside):
        user = "7"

        def member_user(self):
            return self.user

    outside, pw, keep = Outside(), "member-password-123", server.PLUGINS
    conn = psycopg2.connect(**server.PG)
    with conn, conn.cursor() as cur:
        cur.execute(
            "INSERT INTO dash_local_account (email, pw_hash, must_change) VALUES ('member@example.com', %s, FALSE) RETURNING id",
            [server.localauth.hash_password(pw)],
        )
        member = cur.fetchone()[0]
    server.PLUGINS = type("P", (), {"__getattr__": lambda _self, name: getattr(keep, name)})()
    server.PLUGINS.access = lambda ident: {"admin": False, "areas": {"load": "read"}} if ident == member else None
    try:
        with fakecontrol.managed(server, outside):
            server.LOCAL_LOGIN = False
            r, _ = Client().req("GET", "/runs")
            assert r.getheader("Location") == "/login" and "sqa_return=/runs" in r.getheader("Set-Cookie")
            page = Client().req("GET", "/login?lang=de")[1]
            assert "Mit Panel anmelden" in page and "https://panel.example/in" in page
            c = Client()
            assert c.login("member@example.com", pw)[0].status == 302
            cfg = json.loads(c.req("GET", "/api/config")[1])
            assert cfg["auth"] == "local" and cfg["managed"] is True and cfg["access"] == server.accesslib.Access(False, {"load": "read"}).public()
            # The first account is not the main one here.
            server._EPOCH_CACHE.clear()
            assert Client().login("admin@example.com", "managed-emergency-pass")[0].status == 403
            # The owner withdraws the permission: nobody but the outside gets in, not even beside an emergency account.
            outside.user = ""
            assert c.req("GET", "/api/config")[0].status == 401 and Client().req("GET", "/login")[0].status == 404
            assert Client().req("GET", "/")[0].getheader("Location") == "https://panel.example/in"
            server.LOCAL_LOGIN = True
            server._EPOCH_CACHE.clear()
            assert c.req("GET", "/api/config")[0].status == 401 and Client().login("member@example.com", pw)[0].status == 403
    finally:
        server.LOCAL_LOGIN, server.PLUGINS = True, keep
        server._EPOCH_CACHE.clear()
        with conn, conn.cursor() as cur:
            cur.execute("DELETE FROM dash_local_account WHERE id = %s", [member])
        conn.close()


def test_14_config_problem():
    cp = server.config_problem
    assert cp(True, "s") is None and "DASH_ADMIN_EMAIL" in cp(False, "s") and "SESSION_SECRET" in cp(True, "")
    with fakecontrol.managed(server):
        assert cp(False, "s") is None and "SESSION_SECRET" in cp(True, "")


def test_15_os_has_no_export_plugin_routes_work():
    """Open source edition: no /api/export; an Enterprise plugin route is served after login and the edition is reported."""
    c = Client()
    assert c.login("admin@example.com", "managed-emergency-pass")[0].status == 302
    assert c.req("GET", "/api/export")[0].status == 404
    cfg = json.loads(c.req("GET", "/api/config")[1])
    assert cfg["edition"] == "os" and cfg["features"] == []
    import tempfile

    import dashplugins

    base = tempfile.mkdtemp()
    os.makedirs(os.path.join(base, "tb_ping"))
    with open(os.path.join(base, "tb_ping", "__init__.py"), "w") as fh:
        fh.write(
            'PLUGIN = {"name": "tb_ping", "api": 1}\n'
            "import json\n"
            "def ping(h, q):\n"
            "    if not h._session():\n"
            "        h._send(401, json.dumps({'error': 'not authenticated'}))\n"
            "        return\n"
            "    h._send(200, json.dumps({'pong': q.get('x', [''])[0]}))\n"
            "def register(api):\n"
            "    api.route('GET', '/api/ping', ping)\n"
            "    api.feature('ping')\n"
        )
    old = server.PLUGINS
    server.PLUGINS = dashplugins.load("dashboard", base)
    try:
        assert Client().req("GET", "/api/ping")[0].status == 401
        r, body = c.req("GET", "/api/ping?x=1")
        assert r.status == 200 and json.loads(body) == {"pong": "1"}
        cfg = json.loads(c.req("GET", "/api/config")[1])
        assert cfg["edition"] == "os" and cfg["features"] == ["ping"]
    finally:
        server.PLUGINS = old


def test_16_test_library_works_without_runner():
    """The library lives in the dashboard DB."""
    c = Client()
    assert c.login("admin@example.com", "managed-emergency-pass")[0].status == 302
    h = {"X-SQA-CSRF": "1", "Content-Type": "application/json"}

    def post(path, payload):
        r, data = c.req("POST", path, headers=h, body=json.dumps(payload))
        return r.status, json.loads(data)

    spec = "import { test } from '@playwright/test';\ntest('a', async () => {});\n"
    st, out = post("/api/spec/import", {"name": "Imported", "spec": spec})
    assert st == 200, out
    uuid = out["spec_uuid"]
    assert post("/api/spec/import", {"name": "x", "spec": "eval('1')"})[0] == 400
    st, out = post("/api/spec/list", {})
    assert st == 200 and [s["uuid"] for s in out["specs"]] == [uuid] and out["specs"][0]["kind"] == "imported"
    assert post("/api/spec/update", {"spec_uuid": uuid, "name": "Renamed"})[0] == 200
    st, out = post("/api/spec/export", {"spec_uuid": uuid})
    assert st == 200 and out["name"] == "Renamed" and out["spec"] == spec.strip()
    st, out = post("/api/spec/duplicate", {"spec_uuid": uuid})
    assert st == 200
    dup = out["spec_uuid"]
    st, out = post("/api/spec/run", {"spec_uuid": uuid})
    assert st == 403 and out["error"] == "runner_unavailable"
    assert post("/api/spec/delete", {"spec_uuid": uuid})[0] == 200
    assert [s["uuid"] for s in post("/api/spec/list", {})[1]["specs"]] == [dup]
    assert [s["uuid"] for s in post("/api/spec/list", {"archived": True})[1]["specs"]] == [uuid]
    assert post("/api/spec/restore", {"spec_uuid": uuid})[0] == 200
    assert post("/api/spec/delete", {"spec_uuid": uuid})[0] == 200
    assert post("/api/spec/purge", {"spec_uuid": uuid})[0] == 200
    assert post("/api/spec/list", {"archived": True})[1]["specs"] == []
    assert post("/api/spec/purge", {"spec_uuid": dup})[0] == 200  # straight from the list
    assert post("/api/spec/list", {})[1]["specs"] == [] and post("/api/spec/purge", {"spec_uuid": dup})[0] == 404


def test_17_database_outage_does_not_sign_out():
    c = Client()
    assert c.login("admin@example.com", "managed-emergency-pass")[0].status == 302
    cookie, pg = c.jar["sqa_dash"], dict(server.PG)
    server.PG["port"] = 1  # nothing listens there
    try:
        r, body = c.req("GET", "/api/config")
        assert r.status == 503 and json.loads(body) == {"error": "db unavailable"}
        assert c.req("POST", "/api/annotation", headers={"X-SQA-CSRF": "1"}, body="{}")[0].status == 503
        r, body = c.req("GET", "/runner")
        assert r.status == 503 and "database" in body and c.jar["sqa_dash"] == cookie
        assert Client().req("GET", "/api/config")[0].status == 401
    finally:
        server.PG.clear()
        server.PG.update(pg)
    assert c.req("GET", "/api/config")[0].status == 200


def test_17b_the_reason_of_an_ended_session_is_logged():
    c, seen, old = Client(), [], server.log_session
    server.log_session = seen.append
    try:
        c.req("GET", "/logout?expired=1")
        assert c.login("admin@example.com", "managed-emergency-pass")[0].status == 302
        uid = server.parse_session(c.jar["sqa_dash"])["uid"]
        for cookie in (c.jar["sqa_dash"], server.sign_session(uid, 1), server.sign_session("local:1:999", 9999999999)):
            c.jar["sqa_dash"] = cookie
            c.req("GET", "/logout?expired=1")
    finally:
        server.log_session = old
    assert seen == ["no_cookie", "still_valid", "expired_or_invalid", "revoked"], seen


def test_18_a_used_local_session_is_renewed_up_to_the_limit():
    c = Client()
    assert c.login("admin@example.com", "managed-emergency-pass")[0].status == 302
    uid, now = server.parse_session(c.jar["sqa_dash"])["uid"], int(time.time())

    def renew(headers=None):
        r, data = c.req("POST", "/api/session/renew", headers=headers or {"X-SQA-CSRF": "1"}, body="{}")
        return r.status, json.loads(data).get("session_expires_in")

    c.jar["sqa_dash"] = server.sign_session(uid, now + 60)  # signed in almost 8 h ago
    assert c.req("POST", "/api/session/renew", body="{}")[0].status == 403  # CSRF header missing
    st, left = renew()
    assert st == 200 and abs(left - server.SESSION_TTL) < 5
    sess = server.parse_session(c.jar["sqa_dash"])
    assert sess["start"] == now + 60 - server.SESSION_TTL  # the sign-in time survives the renewal
    assert c.req("GET", "/api/config")[0].status == 200
    c.jar["sqa_dash"] = server.sign_session(uid, now + 60, start=now + 60 - server.SESSION_MAX)
    st, left = renew()
    assert st == 200 and left <= 60  # the limit is reached
    parts = c.jar["sqa_dash"].split(".")
    parts[3] = str(now)  # a changed sign-in time breaks the signature
    c.jar["sqa_dash"] = ".".join(parts)
    assert renew()[0] == 401


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
            n += 1
    _httpd.shutdown()
    print(f"OK ({n} http tests)")
