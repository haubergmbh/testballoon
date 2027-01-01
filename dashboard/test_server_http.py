#!/usr/bin/env python3
"""HTTP-level smoke tests for the dashboard service (server.py): routing, auth gates, redirects and
cookie handling driven through a REAL in-process http.server. psycopg2 is stubbed (empty result
sets / a RETURNING id), so no DB is needed. The sign-in from outside is a stand-in for the control plugin. Complements the pure-function test_server.py.

Run: `python3 test_server_http.py` → exits 0 and prints OK. Stdlib only; not shipped in the image.
"""

import contextlib
import http.client
import io
import json
import os
import socket
import sys
import threading
import time
import types

# Module-level config is read at import time → set the env BEFORE importing server.
os.environ["SESSION_SECRET"] = "testsecret"


# --- Stub psycopg2: a connection whose cursor returns empty rows (and a RETURNING id) -----------------
class _Cur:
    def __init__(self):
        self.description = []
        self._one = None
        self.rowcount = 0  # write paths (_execute) read this to tally affected rows

    def execute(self, sql, params=None):
        self._one = (1,) if "returning" in sql.lower() else None

    def fetchone(self):
        return self._one

    def fetchall(self):
        return []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class _Conn:
    def __init__(self):
        self.autocommit = False

    def cursor(self):
        return _Cur()

    def commit(self):
        pass

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


_fake = types.ModuleType("psycopg2")
_fake.connect = lambda **kw: _Conn()
sys.modules["psycopg2"] = _fake

from http.server import ThreadingHTTPServer  # noqa: E402

import fakecontrol  # noqa: E402
import server  # noqa: E402

_outside = fakecontrol.managed(server)
_outside.__enter__()
_httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
_PORT = _httpd.server_address[1]
threading.Thread(target=_httpd.serve_forever, daemon=True).start()


def _req(method, path, headers=None, body=None):
    """Return (status, header_list, body_bytes). Redirects are NOT followed."""
    conn = http.client.HTTPConnection("127.0.0.1", _PORT, timeout=5)
    conn.request(method, path, body=body, headers=headers or {})
    resp = conn.getresponse()
    data = resp.read()
    hdrs = resp.getheaders()
    conn.close()
    return resp.status, hdrs, data


def _first(hdrs, name):
    for key, value in hdrs:
        if key.lower() == name.lower():
            return value
    return None


def _all(hdrs, name):
    return [value for key, value in hdrs if key.lower() == name.lower()]


def _cookie(uid="42", ttl=3600):
    return "sqa_dash=" + server.sign_session(uid, int(time.time()) + ttl)


def _op_cookie(uid="7", ttl=3600):
    return "sqa_dash=" + server.sign_session(uid, int(time.time()) + ttl, True)


def test_healthz_open():
    status, _, _ = _req("GET", "/healthz")
    assert status == 200


def test_cold_visit_goes_to_the_sign_in():
    status, hdrs, _ = _req("GET", "/")
    assert status == 302
    assert _first(hdrs, "Location") == "https://panel.example/in"


def test_page_paths():
    for ok in ("/", "/security", "/qa/record", "/security/runs/0a-1b", "/dash/", "/de-de/security"):
        assert server.is_page_path(ok), ok
    for bad in ("", "//evil.example", "/a//b", "/api", "/api/x", "/login", "/wp-login.php", "/.env", "/a\\b", "/a b", "/a\n", "/" + "a" * 200):
        assert not server.is_page_path(bad), bad


def test_cold_visit_remembers_the_page():
    status, hdrs, _ = _req("GET", "/security/runs/run-1")
    assert status == 302 and "panel.example/in" in _first(hdrs, "Location")
    cookie = " ".join(_all(hdrs, "Set-Cookie"))
    assert cookie.startswith("sqa_return=/security/runs/run-1; Path=/; HttpOnly; Secure; SameSite=Lax")
    assert _req("GET", "/wp-login.php")[0] == 404


def test_logout_clears_cookies_and_redirects():
    status, hdrs, _ = _req("GET", "/logout")
    assert status == 302
    assert _first(hdrs, "Location") == "https://panel.example/out"
    setcookies = " ".join(_all(hdrs, "Set-Cookie"))
    assert "sqa_dash=" in setcookies and "Max-Age=0" in setcookies


def test_expired_session_signs_out_and_explains():
    status, hdrs, _ = _req("GET", "/logout?expired=1&lang=de&return=%2Fsecurity%2Fsettings", {"Cookie": _cookie()})
    cookies = _all(hdrs, "Set-Cookie")
    assert status == 302 and _first(hdrs, "Location") == "/login?expired=1&lang=de"
    assert any(c.startswith("sqa_dash=;") and "Max-Age=0" in c for c in cookies)
    assert any(c.startswith("sqa_return=/security/settings;") for c in cookies)
    # Only pages of this dashboard are remembered.
    for bad in ("//evil.example", "https%3A%2F%2Fevil.example", "%2Flogout", "%2Fqa%0D%0AX%3A1", "%2Fqa%3Bx"):
        _, hdrs, _ = _req("GET", "/logout?expired=1&return=" + bad)
        assert not any(c.startswith("sqa_return") for c in _all(hdrs, "Set-Cookie")), bad
    # With a control plugin the page names the reason and leads back to the sign-in; there is no local form.
    status, hdrs, body = _req("GET", "/login?expired=1&lang=de")
    page = body if isinstance(body, str) else body.decode()
    assert status == 200 and _first(hdrs, "Cache-Control") == "no-store"
    assert "Deine Sitzung ist abgelaufen" in page and "panel.example/in" in page
    assert "<form" not in page and "lokalem Konto" not in page
    assert _req("GET", "/login")[0] == 404


def test_api_runs_requires_auth():
    assert _req("GET", "/api/qa-runs")[0] == 401
    assert _req("GET", "/api/qa-runs", {"Cookie": _cookie()})[0] == 200


def test_api_config_of_a_managed_dashboard():
    status, _, body = _req("GET", "/api/config", {"Cookie": _cookie()})
    assert status == 200
    cfg = json.loads(body)
    assert cfg["managed"] is True and "moodle_url" not in cfg
    # The SPA goes here when the session is over, like the cold visit.
    assert cfg["login_url"] == "https://panel.example/in"


def test_control_methods_replace_the_core():
    """What a control plugin brings wins; everything else stays as self-hosted."""

    class Outside(fakecontrol.Outside):
        def sign_in(self, handler, token):
            handler._send(401, json.dumps({"got": token}))

        def config(self, _handler):
            return {"extra": 1}

        def post(self, path):
            return (lambda h, body: h._send(200, json.dumps({"mine": body}))) if path == "/api/run/start" else None

    with fakecontrol.managed(server, Outside()) as control:
        assert _req("GET", "/?auth_token=a.b.c")[2] == b'{"got": "a.b.c"}'
        assert json.loads(_req("GET", "/api/config", {"Cookie": _cookie()})[2])["extra"] == 1
        assert _post_json("/api/run/start", '{"a":1}', cookie=False)[0] == 401
        assert _req("POST", "/api/run/start", {"Cookie": _cookie(), "Content-Type": "application/json"}, "{}")[0] == 403
        assert json.loads(_post_json("/api/run/start", '{"a":1}')[2]) == {"mine": {"a": 1}}
        st, _, data = _post_json("/api/run/cancel", '{"task_uuid":"t1"}')
        assert st == 403 and json.loads(data)["error"] == "runner_unavailable"
        assert control.runner_ready() is False and control.unattended_allow(None, True) == ""


def test_request_cookie_ends_with_the_request():
    seen = []
    undo = _with_plugins(_FakePlugins(post_routes={"/api/x/do": lambda h, body: (seen.append(server.request_cookie("from_plugin")), h._send(200, "{}"))}))
    try:
        headers = {"Content-Type": "application/json", "X-SQA-CSRF": "1", "Cookie": _cookie() + "; from_plugin=aaa.bbb.ccc"}
        assert _req("POST", "/api/x/do", headers, "{}")[0] == 200 and _post_json("/api/x/do", "{}")[0] == 200
        assert seen == ["aaa.bbb.ccc", ""] and server.request_cookie("from_plugin") == ""
    finally:
        undo()


def test_api_ai_eval_requires_auth_and_run():
    # Session-gated + ?run= required, mirroring /api/findings.
    assert _req("GET", "/api/ai_eval?run=r1")[0] == 401
    assert _req("GET", "/api/ai_eval", {"Cookie": _cookie()})[0] == 400
    assert _req("GET", "/api/ai_eval?run=r1", {"Cookie": _cookie()})[0] == 200


def test_hide_requires_csrf_header():
    # Authenticated but no X-SQA-CSRF header → 403 (a cross-site form cannot set it).
    status, _, _ = _req("POST", "/api/hide", {"Cookie": _cookie(), "Content-Type": "application/json"}, '{"scope":"run","ids":["u1"]}')
    assert status == 403


def test_expired_cookie_rejected():
    assert _req("GET", "/api/config", {"Cookie": _cookie(ttl=-10)})[0] == 401


def test_unknown_path_404():
    assert _req("GET", "/api/nope", {"Cookie": _cookie()})[0] == 404


def test_session_roundtrip():
    import hashlib as _hh
    import hmac as _h

    now = int(time.time())
    opsess = server.parse_session(server.sign_session("5", now + 100, True))
    assert opsess and opsess["uid"] == "5" and opsess["read_only"] is True
    assert server.parse_session(server.sign_session("5", now + 100))["read_only"] is False
    # A cookie without the mark for reading is none.
    base = f"6.{now + 100}"
    sig = _h.new(b"testsecret", base.encode(), _hh.sha256).hexdigest()
    assert server.parse_session(f"{base}.{sig}") is None
    assert server.parse_session("6.0.999.deadbeef") is None  # tampered/expired → reject


def test_api_config_says_who_may_only_read():
    import json as _json

    cfg = _json.loads(_req("GET", "/api/config", {"Cookie": _cookie()})[2])
    assert cfg["read_only"] is False and "version" in cfg
    cfg_op = _json.loads(_req("GET", "/api/config", {"Cookie": _op_cookie()})[2])
    assert cfg_op["read_only"] is True


# --- Plugin routes and the WebSocket tunnel ---------------------------------


def test_build_upgrade_request_forwards_ws_headers_and_extra():
    raw = server.build_upgrade_request(
        {"upgrade": "websocket", "connection": "Upgrade", "sec-websocket-key": "KEY==", "sec-websocket-version": "13", "cookie": "sqa_dash=secret"},
        "/session",
        (("X-TB-Ticket", "t.sig"),),
    ).decode()
    assert raw.startswith("GET /session HTTP/1.1\r\n")
    assert "Sec-WebSocket-Key: KEY==" in raw and "X-TB-Ticket: t.sig" in raw
    # The dashboard cookie is never forwarded upstream.
    assert "secret" not in raw
    try:
        server.build_upgrade_request({}, "/", (("X-A", "a\r\nX-Evil: 1"),))
        raise AssertionError("header injection accepted")
    except ValueError:
        pass


class _FakePlugins:
    edition = "enterprise"
    cli = {}

    def __init__(self, routes=None, post_routes=None):
        self.routes = routes or {}
        self.post_routes = post_routes or {}

    @staticmethod
    def public():
        return {"edition": "enterprise", "features": ["x"]}


def _with_plugins(fake):
    prev = server.PLUGINS
    server.PLUGINS = fake

    def undo():
        server.PLUGINS = prev

    return undo


def test_plugin_ws_route_tunnels_to_upstream():
    got = {}
    up = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    up.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    up.bind(("127.0.0.1", 0))
    up.listen(1)
    up_port = up.getsockname()[1]

    def fake_upstream():
        conn, _ = up.accept()
        req = b""
        while b"\r\n\r\n" not in req:
            chunk = conn.recv(4096)
            if not chunk:
                break
            req += chunk
        got["req"] = req.decode(errors="replace")
        conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
        while True:
            data = conn.recv(4096)
            if not data:
                break
            conn.sendall(data)  # echo
        conn.close()

    def route(h, query):
        if not h._session():
            h._send(401, "{}")
            return
        h.ws_tunnel(("127.0.0.1", up_port), "/session", (("X-TB-Ticket", "tick"),))

    threading.Thread(target=fake_upstream, daemon=True).start()
    undo = _with_plugins(_FakePlugins(routes={"/api/x/ws": route}))
    try:
        assert _req("GET", "/api/x/ws")[0] == 401
        assert _req("GET", "/api/x/ws", {"Cookie": _cookie()})[0] == 400  # no upgrade
        cli = socket.create_connection(("127.0.0.1", _PORT), timeout=5)
        cli.sendall(
            (
                "GET /api/x/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                "Sec-WebSocket-Key: dGhlIHNhbXBsZQ==\r\nSec-WebSocket-Version: 13\r\n"  # gitleaks:allow (sample key from RFC 6455)
                "Cookie: " + _cookie() + "\r\n\r\n"
            ).encode()
        )
        assert b"101 Switching Protocols" in cli.recv(4096)
        cli.sendall(b"ping-through-tunnel")
        assert cli.recv(4096) == b"ping-through-tunnel"
        cli.close()
        time.sleep(0.05)
        assert "GET /session HTTP/1.1" in got["req"] and "X-TB-Ticket: tick" in got["req"]
        assert "sqa_dash" not in got["req"]
    finally:
        undo()
        up.close()


def test_plugin_post_route_gets_body_after_core_checks():
    seen = []

    def route(h, body):
        seen.append(body)
        h._send(200, json.dumps({"ok": True}))

    undo = _with_plugins(_FakePlugins(post_routes={"/api/x/do": route, "/api/hide": route}))
    try:
        assert _post_json("/api/x/do", '{"a":1}', cookie=False)[0] == 401
        assert _req("POST", "/api/x/do", {"Cookie": _cookie(), "Content-Type": "application/json"}, "{}")[0] == 403
        st, _, data = _post_json("/api/x/do", '{"a":1}')
        assert st == 200 and seen == [{"a": 1}], data
        # A plugin can never take a core POST path.
        seen.clear()
        _post_json("/api/hide", '{"run":"r1"}')
        assert seen == []
        assert _post_json("/api/x/unknown", "{}")[0] == 404
    finally:
        undo()


def _post_json(path, body, cookie=True):
    headers = {"Content-Type": "application/json", "X-SQA-CSRF": "1"}
    if cookie:
        headers["Cookie"] = _cookie()
    return _req("POST", path, headers, body)


# --- read endpoints: auth gate, required-param gate + JSON contract ---------------------------------
# These API paths back the trend chart, target filter, findings table, run-compare, and the screenshot
# gallery/compare/stream + traces/annotations/tags. Each gates on the SSO session; the
# ones keyed off a run/runs reject a missing param with 400. The DB is stubbed to empty rows, so a happy
# call returns an empty-but-valid payload — enough to prove routing, the auth gate and the JSON contract
# don't silently regress on deploy.


def test_api_trend_requires_auth_and_is_json_list():
    assert _req("GET", "/api/trend")[0] == 401
    status, _, data = _req("GET", "/api/trend?suite=qa&limit=50", {"Cookie": _cookie()})
    assert status == 200
    assert isinstance(json.loads(data), list)


def test_api_qa_runs_authed_returns_list_and_accepts_filters():
    status, _, data = _req("GET", "/api/qa-runs?include_hidden=1&target=a,b&limit=5", {"Cookie": _cookie()})
    assert status == 200
    assert isinstance(json.loads(data), list)


def test_api_sites_requires_auth_and_is_list():
    assert _req("GET", "/api/sites")[0] == 401
    status, _, data = _req("GET", "/api/sites?suite=smoke", {"Cookie": _cookie()})
    assert status == 200 and isinstance(json.loads(data), list)


def test_api_findings_requires_auth_and_run():
    assert _req("GET", "/api/findings")[0] == 401
    assert _req("GET", "/api/findings", {"Cookie": _cookie()})[0] == 400  # missing run
    assert _req("GET", "/api/findings?run=r1", {"Cookie": _cookie()})[0] == 200


def test_api_compare_requires_auth_and_caps_at_five():
    assert _req("GET", "/api/compare")[0] == 401
    status, _, data = _req("GET", "/api/compare?runs=a,b,c,d,e,f,g", {"Cookie": _cookie()})
    assert status == 200
    out = json.loads(data)
    assert isinstance(out.get("runs"), list) and len(out["runs"]) <= 5  # ≤5 runs


def test_api_screenshots_requires_auth_and_run():
    assert _req("GET", "/api/screenshots")[0] == 401
    assert _req("GET", "/api/screenshots", {"Cookie": _cookie()})[0] == 400  # missing run
    assert _req("GET", "/api/traces?run=%00", {"Cookie": _cookie()})[0] == 400  # never reaches the database
    status, _, data = _req("GET", "/api/screenshots?run=r1&kind=full", {"Cookie": _cookie()})
    assert status == 200 and isinstance(json.loads(data), list)


def test_api_screenshots_compare_requires_auth_and_shape():
    assert _req("GET", "/api/screenshots/compare")[0] == 401
    status, _, data = _req("GET", "/api/screenshots/compare?runs=a,b", {"Cookie": _cookie()})
    assert status == 200
    out = json.loads(data)
    assert out["runs"] == ["a", "b"] and "groups" in out


def test_api_screenshot_stream_requires_auth_and_404s_unknown():
    assert _req("GET", "/api/screenshot/1")[0] == 401
    # Authed but no such row (stubbed empty DB) AND a non-numeric id both resolve to 404 — never a 500.
    assert _req("GET", "/api/screenshot/1", {"Cookie": _cookie()})[0] == 404
    assert _req("GET", "/api/screenshot/not-a-number", {"Cookie": _cookie()})[0] == 404


def test_api_traces_requires_auth_and_run():
    assert _req("GET", "/api/traces")[0] == 401
    assert _req("GET", "/api/traces", {"Cookie": _cookie()})[0] == 400
    assert _req("GET", "/api/traces?run=r1", {"Cookie": _cookie()})[0] == 200


def test_api_annotations_requires_auth_and_run():
    assert _req("GET", "/api/annotations")[0] == 401
    assert _req("GET", "/api/annotations", {"Cookie": _cookie()})[0] == 400
    assert _req("GET", "/api/annotations?run=r1", {"Cookie": _cookie()})[0] == 200


def test_api_annotation_get_requires_auth_run_and_group():
    assert _req("GET", "/api/annotation")[0] == 401
    assert _req("GET", "/api/annotation?run=r1", {"Cookie": _cookie()})[0] == 400  # group missing
    assert _req("GET", "/api/annotation?run=r1&group=g1", {"Cookie": _cookie()})[0] == 200


def test_open_source_has_no_tags_and_no_areas():
    """Tags and the companion test live in plugins; a note never carries stored tags."""
    row = {"group_key": "g1", "note_html": "<b>n</b>", "markup": [], "author": "", "updated_at": ""}
    asked, select = [], server.Handler._select
    server.Handler._select = lambda self, sql, *a: asked.append(sql) or [dict(row)]
    try:
        assert _req("GET", "/api/tags", {"Cookie": _cookie()})[0] == 404
        for path in ("/api/screen-tags", "/api/tags-delete", "/api/run/areas"):
            assert _post_json(path, "{}")[0] == 404, path
        for path in ("/api/annotation?run=r1&group=g1", "/api/annotations?run=r1"):
            assert _req("GET", path, {"Cookie": _cookie()})[0] == 200
        assert len(asked) == 2 and not any("tags" in sql for sql in asked)
    finally:
        server.Handler._select = select


# --- POST /api/unhide: the reversible restore mirror of /api/hide --------------------
def test_api_unhide_requires_auth_csrf_and_valid_scope():
    body = '{"scope":"run","ids":["u1"]}'
    assert _req("POST", "/api/unhide", {"Content-Type": "application/json"}, body)[0] == 401
    # Authed but no X-SQA-CSRF header → 403 (same shared do_POST gate as /api/hide).
    assert _req("POST", "/api/unhide", {"Cookie": _cookie(), "Content-Type": "application/json"}, body)[0] == 403
    # Authed + CSRF but a bad scope / empty ids → 400.
    assert _post_json("/api/unhide", '{"scope":"bogus","ids":[]}')[0] == 400
    # Valid restore → 200 {status: ok}.
    status, _, data = _post_json("/api/unhide", body)
    assert status == 200 and json.loads(data)["status"] == "ok"


# --- write endpoints: annotation (DB-backed) --------------------------
# These share the do_POST auth + CSRF gate and persist via _execute. They were untested; a routing/validation
# regression (e.g. a dropped required-field check letting a bad write through) would only surface at deploy.


def test_api_annotation_post_requires_auth_csrf_and_fields():
    body = '{"run":"r1","group":"g1","note_html":"<b>ok</b>"}'
    assert _req("POST", "/api/annotation", {"Content-Type": "application/json"}, body)[0] == 401
    assert _req("POST", "/api/annotation", {"Cookie": _cookie(), "Content-Type": "application/json"}, body)[0] == 403  # no CSRF
    assert _post_json("/api/annotation", '{"run":"r1"}')[0] == 400  # group missing
    status, _, data = _post_json("/api/annotation", body)
    assert status == 200 and json.loads(data)["status"] == "ok"


# --- Test library: local, without the outside -----------------

_VALID = "import { test } from '@playwright/test';\ntest('a', async () => {});\n"


def _fake_speclib(**over):
    """Swap the speclib functions the handler calls for in-memory fakes; return (calls, restore)."""
    calls = []
    rec = {
        "uuid": "s1",
        "name": "Login",
        "kind": "recorded",
        "target": "app.example.com",
        "spec": _VALID,
        "default_identities": ["role:trainer", "cred:admin"],
        "description": "",
    }
    fakes = {
        "list_specs": lambda conn, archived=False, load=False: calls.append(("list", archived, load)) or [{"uuid": "s1"}],
        "get_spec": lambda conn, u, status="active": calls.append(("get", u)) or (dict(rec) if u == "s1" else None),
        "save": lambda conn, name, spec, kind="recorded", created_by="", **k: calls.append(("save", name, kind, created_by)) or "new1",
        "save_recorded": lambda conn, spec, created_by="", name="", target="": calls.append(("save_recorded", name, created_by)) or "s1",
        "update": lambda conn, u, name=None, description=None, ids=None, screenshots=None: calls.append(("update", u, name, ids)) or u == "s1",
        "duplicate": lambda conn, u, created_by="", lang="en": calls.append(("duplicate", u)) or ("d1" if u == "s1" else None),
        "archive": lambda conn, u: calls.append(("archive", u)) or u == "s1",
        "restore": lambda conn, u: calls.append(("restore", u)) or u == "s1",
        "purge": lambda conn, u: calls.append(("purge", u)) or u == "s1",
        "mark_run": lambda conn, u, t: calls.append(("mark_run", u, t)),
    }
    fakes.update(over)
    prev = {k: getattr(server.speclib, k) for k in fakes}
    for k, v in fakes.items():
        setattr(server.speclib, k, v)

    def restore():
        for k, v in prev.items():
            setattr(server.speclib, k, v)

    return calls, restore


def test_spec_local_ops():
    calls, undo = _fake_speclib()
    try:
        st, _, data = _post_json("/api/spec/list", '{"archived":true}')
        assert st == 200 and json.loads(data)["specs"][0]["uuid"] == "s1"
        assert ("list", True, False) in calls
        assert _post_json("/api/spec/list", '{"kind":"load"}')[0] == 200 and ("list", False, True) in calls
        st, _, data = _post_json("/api/spec/import", json.dumps({"name": "Imp", "spec": _VALID}))
        assert st == 200 and json.loads(data)["spec_uuid"] == "new1"
        assert ("save", "Imp", "imported", "42") in calls
        st, _, data = _post_json("/api/spec/export", '{"spec_uuid":"s1"}')
        assert st == 200 and json.loads(data)["spec"] == _VALID
        assert _post_json("/api/spec/export", '{"spec_uuid":"nope"}')[0] == 404
        st, _, data = _post_json("/api/spec/duplicate", '{"spec_uuid":"s1"}')
        assert st == 200 and json.loads(data)["spec_uuid"] == "d1"
        st, _, _ = _post_json("/api/spec/update", '{"spec_uuid":"s1","name":"N","identities":["role:student"]}')
        assert st == 200 and ("update", "s1", "N", ["role:student"]) in calls
        for op in ("delete", "restore", "purge"):
            assert _post_json(f"/api/spec/{op}", '{"spec_uuid":"s1"}')[0] == 200
            assert _post_json(f"/api/spec/{op}", '{"spec_uuid":"nope"}')[0] == 404
        assert ("archive", "s1") in calls and ("restore", "s1") in calls and ("purge", "s1") in calls
        assert _post_json("/api/spec/delete", "{}")[0] == 400
    finally:
        undo()


def test_load_plan_upload():
    """An uploaded JMeter plan is stored sealed; the names of refused parts reach the browser as plain data."""
    calls, undo = _fake_speclib(get_spec=lambda conn, u, status="active": {"uuid": u, "name": "P", "kind": "jmx", "target": "a.example.com", "spec": "v1:a:b"})
    key, server.DASH_CRED_KEY = server.DASH_CRED_KEY, b"k" * 32

    def plan(body):
        return (
            '<jmeterTestPlan><hashTree><TestPlan/><hashTree><ThreadGroup/><hashTree><HTTPSamplerProxy testname="R"><stringProp name="HTTPSampler.domain">'
            f'a.example.com</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree/>{body}</hashTree></hashTree></hashTree></jmeterTestPlan>'
        )

    try:
        st, _, data = _post_json("/api/spec/plan", json.dumps({"name": "Shop", "jmx": plan(""), "files": []}))
        assert (st, json.loads(data)) == (200, {"status": "ok", "spec_uuid": "new1", "target": "a.example.com", "notes": []}), data
        assert ("save", "Shop", "jmx", "42") in calls
        st, _, data = _post_json("/api/spec/plan", json.dumps({"jmx": plan('<JSR223Sampler testname="&lt;b&gt;"/><hashTree/>')}))
        assert (st, json.loads(data)) == (200, {"status": "rejected", "reason": "unsupported", "names": ["<b>"]})
        assert json.loads(_post_json("/api/spec/plan", "{}")[2])["reason"] == "not_a_plan"
        assert _post_json("/api/spec/export", '{"spec_uuid":"s1"}')[0] == 404  # never leaves the dashboard again
        server.DASH_CRED_KEY = b""
        assert json.loads(_post_json("/api/spec/plan", json.dumps({"jmx": plan("")}))[2])["reason"] == "cred_key_missing"
    finally:
        server.DASH_CRED_KEY = key
        undo()


def test_spec_read_only_session():
    calls, undo = _fake_speclib()
    op = {"Content-Type": "application/json", "X-SQA-CSRF": "1", "Cookie": _op_cookie()}
    try:
        assert _req("POST", "/api/spec/list", op, "{}")[0] == 200
        assert _req("POST", "/api/spec/export", op, '{"spec_uuid":"s1"}')[0] == 200
        for p in ("import", "plan", "update", "delete", "restore", "purge", "duplicate"):
            st, _, data = _req("POST", f"/api/spec/{p}", op, json.dumps({"spec_uuid": "s1", "name": "x", "spec": _VALID}))
            assert st == 403 and json.loads(data)["error"] == "read_only", p
        assert [c for c in calls if c[0] not in ("list", "get")] == []
    finally:
        undo()


def test_spec_templates_are_listed():
    calls, undo = _fake_speclib()
    op = {"Content-Type": "application/json", "X-SQA-CSRF": "1", "Cookie": _op_cookie()}
    try:
        st, _, data = _post_json("/api/spec/templates", '{"lang":"en"}')
        tpl = json.loads(data)["templates"]
        assert st == 200 and len(tpl) == 6 and tpl[0]["name"] == "Page is reachable" and "@playwright/test" in tpl[0]["spec"]
        # A read-only session may look at the templates (read-only like the list).
        assert _req("POST", "/api/spec/templates", op, "{}")[0] == 200
        assert calls == []
    finally:
        undo()


def test_spec_import_rejects_invalid_spec():
    # Real speclib: validation runs before any DB access.
    st, _, data = _post_json("/api/spec/import", json.dumps({"name": "x", "spec": "const a = require('fs')"}))
    assert st == 400 and json.loads(data)["error"] == "customspec_invalid"


def test_spec_ops_need_auth_and_csrf():
    assert _post_json("/api/spec/list", "{}", cookie=False)[0] == 401
    st, _, _ = _req("POST", "/api/spec/purge", {"Cookie": _cookie(), "Content-Type": "application/json"}, '{"spec_uuid":"s1"}')
    assert st == 403


def _limited(**limits):
    """A server of its own with other limits: (server, connect(bytes) -> socket, read(socket) -> answer, restore)."""
    old = {k: getattr(server, k) for k in limits}
    for k, v in limits.items():
        setattr(server, k, v)
    httpd = server.DashboardServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def connect(data):
        sock = socket.create_connection(httpd.server_address, timeout=8)
        sock.sendall(data)
        return sock

    def read(sock):
        with sock, contextlib.suppress(ConnectionError):
            return b"".join(iter(lambda: sock.recv(65536), b""))
        return b""

    def restore():
        httpd.shutdown()
        httpd.server_close()
        for k, v in old.items():
            setattr(server, k, v)

    return httpd, connect, read, restore


def test_a_slow_request_ends_and_a_slow_line_may_finish():
    _, connect, read, restore = _limited(REQUEST_WAIT_S=0.6, SLOWEST_LINE=100)
    form = b"POST /api/spec/import HTTP/1.1\r\nCookie: " + _cookie().encode() + b"\r\nX-SQA-CSRF: 1\r\nContent-Length: %d\r\n\r\n"
    try:
        for start in (b"", b"GET /healthz HTTP/1.1\r\nHost:", form % 40):
            sock, began = connect(start), time.monotonic()
            with contextlib.suppress(OSError):  # a byte now and then does not help
                for _ in range(12):
                    time.sleep(0.1)
                    sock.sendall(b"a" if start else b"\r")
            assert read(sock) == b"" and time.monotonic() - began < 3, start
        sock = connect(form % 200)  # may take 2.6 s
        for _ in range(10):
            time.sleep(0.1)
            sock.sendall(b"a" * 20)
        assert b" 400 " in read(sock)  # complete, but no JSON
    finally:
        restore()


def test_only_so_many_requests_at_a_time():
    httpd, connect, read, restore = _limited(MAX_REQUESTS=3)

    def all_free():  # the client sees the end of a request a moment before its place is free
        end = time.monotonic() + 5
        while httpd._free._value < 3:
            assert time.monotonic() < end
            time.sleep(0.01)

    try:
        ok = b"GET /healthz HTTP/1.0\r\n\r\n"
        for _ in range(5):  # a finished request frees its place
            assert read(connect(ok)).split()[1] == b"200"
            all_free()
        waiting = [connect(b"GET ") for _ in range(3)]
        while httpd._free._value:
            time.sleep(0.01)
        answer = read(connect(ok))
        assert answer == b"" or b" 503 " in answer
        for sock in waiting:
            sock.close()
        all_free()
        assert read(connect(ok)).split()[1] == b"200"
    finally:
        restore()


def test_an_answer_nobody_reads_ends():
    a, b = socket.socketpair()
    old, server.REQUEST_WAIT_S = server.REQUEST_WAIT_S, 0.2
    try:
        out, began = server._TimedWriter(a), time.monotonic()
        assert out.write(b"x" * 10) == 10 and b.recv(20) == b"x" * 10
        try:
            out.write(bytes(4 * 1024 * 1024 // 32))  # fits
            while True:
                out.write(b"x" * 1024)
        except TimeoutError:
            pass
        assert time.monotonic() - began < 6 and a.gettimeout() is None
    finally:
        server.REQUEST_WAIT_S = old
        a.close()
        b.close()


def test_closed_page_leaves_no_stack_trace():
    httpd = server.DashboardServer(("127.0.0.1", 0), server.Handler)
    for error, traced in ((BrokenPipeError(), False), (TimeoutError(), False), (ConnectionResetError(), False), (ValueError("real"), True)):
        out = io.StringIO()
        with contextlib.redirect_stderr(out):
            try:
                raise error
            except Exception:
                httpd.handle_error(None, ("127.0.0.1", 1))
        assert bool(out.getvalue()) is traced, error
    httpd.server_close()


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    try:
        for fn in fns:
            fn()
    finally:
        _httpd.shutdown()
    print(f"OK ({len(fns)} http tests)")
