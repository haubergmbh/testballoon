#!/usr/bin/env python3
"""HTTP tests for run settings + credential library in the dashboard.

Real in-process server + real Postgres. External mode: local only, local validation, passwords never in a
response, key missing = refused, reader only reads. A second copy elsewhere: asked first, stored here only on its ok.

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
SECRET_WORDS = ("qa-secret-pw", "cred-secret-pw")


def no_secret(raw):
    for w in SECRET_WORDS:
        assert w not in raw, f"password leaked: {raw[:200]}"


def wipe():
    with db() as c, c.cursor() as cur:
        cur.execute("TRUNCATE sqa_setting, sqa_cred")


# --- settings ------------------------------------------------------------------------------------------


def test_settings_roundtrip():
    wipe()
    st, body, raw = ADMIN.api("/api/sqa-config/read", {"kind": "qa"})
    assert st == 200 and body["config"]["has_password"] is False and body["meta"]["qa_presets"][0] == "generic"
    st, body, raw = ADMIN.api(
        "/api/sqa-config/write",
        {
            "kind": "qa",
            "config": {
                "preset": "moodle",
                "username": "u",
                "password": "qa-secret-pw",
                "crawler_urls": ["https://a.example/"],
                "target_path": "/?a11y=image-alt",
            },
        },
    )
    assert st == 200 and body == {"status": "ok"}, body
    st, body, raw = ADMIN.api("/api/sqa-config/read", {"kind": "qa"})
    no_secret(raw)
    cfg = body["config"]
    assert cfg["has_password"] and cfg["username"] == "u" and cfg["target_path"] == "/?a11y=image-alt"
    # invalid → field errors inline, nothing stored
    st, body, _ = ADMIN.api("/api/sqa-config/write", {"kind": "qa", "config": {"preset": "joomla"}})
    assert st == 200 and body == {"status": "invalid", "errors": {"preset": "invalid"}}
    st, body, _ = ADMIN.api("/api/sqa-config/write", {"kind": "domain", "config": {"target_domain": "x"}})
    assert st == 400, (st, body)  # not a setting of the core
    st, _, _ = ADMIN.api("/api/sqa-config/write", {"kind": "qa", "config": {}}, csrf=False)
    assert st == 403
    st, _, _ = Client().api("/api/sqa-config/read", {"kind": "qa"})
    assert st == 401


def test_external_paramdimensions():
    wipe()
    st, body, _ = ADMIN.api("/api/sqa-config/read", {"kind": "paramdimensions"})
    assert body["config"]["source"] == "unset"
    ADMIN.api("/api/sqa-config/write", {"kind": "paramdimensions", "config": {"dimensions": [{"param": "lang", "values": ["de", "en"]}]}})
    st, body, _ = ADMIN.api("/api/sqa-config/read", {"kind": "paramdimensions"})
    assert body["config"]["source"] == "override" and body["config"]["dimensions"][0]["param"] == "lang"
    ADMIN.api("/api/sqa-config/write", {"kind": "paramdimensions", "config": {"dimensions": None}})
    st, body, _ = ADMIN.api("/api/sqa-config/read", {"kind": "paramdimensions"})
    assert body["config"]["source"] == "unset"


def test_external_creds():
    wipe()
    st, body, _ = ADMIN.api(
        "/api/sqa-cred/write", {"label": "admin", "username": "a@x", "password": "cred-secret-pw", "target_app": "moodle", "domain": "App.example.com"}
    )
    assert body == {"status": "ok"}, body
    st, body, raw = ADMIN.api("/api/sqa-cred/list")
    no_secret(raw)
    assert body["sets"] == [{"label": "admin", "username": "a@x", "target_app": "moodle", "has_password": True, "domain": "app.example.com"}]
    moved = {"label": "admin", "username": "a@x", "target_app": "moodle", "domain": "other.example.com"}
    assert ADMIN.api("/api/sqa-cred/write", moved)[1] == {"status": "invalid", "errors": {"password": "required"}}  # it never moves by itself
    assert ADMIN.api("/api/sqa-cred/write", {**moved, "domain": "http://x"})[1]["errors"] == {"domain": "invalid"}
    st, body, _ = ADMIN.api("/api/sqa-cred/write", {"label": "x y", "username": "", "target_app": "joomla"})
    assert body["status"] == "invalid" and set(body["errors"]) == {"label", "username", "target_app", "domain"}
    st, body, _ = ADMIN.api("/api/sqa-cred/delete", {"label": "admin"})
    assert body == {"status": "ok"}
    assert ADMIN.api("/api/sqa-cred/list")[1]["sets"] == []
    # the stored ciphertext opens only with the key and only on its row
    ADMIN.api("/api/sqa-cred/write", {"label": "b", "username": "b", "password": "cred-secret-pw", "domain": "app.example.com"})
    with db() as c, c.cursor() as cur:
        cur.execute("SELECT secret FROM sqa_cred WHERE label = 'b'")
        blob = cur.fetchone()[0]
    assert "cred-secret-pw" not in blob
    assert configlib.open_secret(KEY, blob, configlib.cred_aad("b")) == "cred-secret-pw"


def test_time_zone():
    def zone():
        return json.loads(ADMIN.req("GET", "/api/config")[1])["timezone"]

    path = "/api/timezone"
    assert Client().api(path, {"timezone": "UTC"})[0] == 401 and ADMIN.api(path, {"timezone": "UTC"}, csrf=False)[0] == 403
    reader = Client()
    reader.jar["sqa_dash"] = server.sign_session("7", 2**33, True)
    with fakecontrol.managed(server, fakecontrol.Outside()):
        assert reader.api(path, {"timezone": "UTC"})[:2] == (403, {"error": "read_only"})
    for bad in ("Mars/Base", "../etc/passwd", "/etc/localtime", "Europe", None, 5, ["UTC"]):
        assert ADMIN.api(path, {"timezone": bad})[:2] == (400, {"error": "invalid_timezone"}), bad
    assert zone() == ""
    for name in ("Europe/Berlin", "Asia/Calcutta", ""):  # browsers still use old names; '' = automatic
        assert ADMIN.api(path, {"timezone": name})[0] == 200 and zone() == name


def test_key_missing_refuses_passwords():
    wipe()
    saved = server.DASH_CRED_KEY
    server.DASH_CRED_KEY = None
    try:
        st, body, _ = ADMIN.api("/api/sqa-cred/write", {"label": "a", "username": "a", "password": "cred-secret-pw", "domain": "app.example.com"})
        assert body == {"status": "rejected", "reason": "cred_key_missing"}, body
        st, body, _ = ADMIN.api("/api/sqa-cred/write", {"label": "a", "username": "a", "domain": "app.example.com"})
        assert body == {"status": "ok"}  # without a password it still works
        st, body, _ = ADMIN.api("/api/sqa-config/write", {"kind": "qa", "config": {"preset": "generic", "password": "qa-secret-pw"}})
        assert body["reason"] == "cred_key_missing"
    finally:
        server.DASH_CRED_KEY = saved


class Copy:
    """A second copy of the settings, as a control plugin passes it to _config_post()."""

    refuse = None
    away = False

    def __init__(self):
        self.got = []

    def read(self, by, kind, target):
        if self.away:
            return {"error": "away", "offline": True}
        return {"config": {"target_domain": "app.example", "username": "remote-u"}, "meta": {"zones": ["z"]}}

    def write(self, by, kind, config, target):
        self.got.append((kind, target))
        return self.refuse

    def creds(self, by):
        if self.away:
            return {"error": "away", "offline": True}
        return [{"label": "old", "username": "o", "target_app": "", "has_password": True}]

    def cred_write(self, by, label, username, password, target_app):
        self.got.append(label)
        return self.refuse

    def cred_delete(self, by, label):
        return self.refuse


def test_second_copy_is_asked_first():
    wipe()
    copy = Copy()

    class Outside(fakecontrol.Outside):
        def post(self, path):
            return lambda h, body: h._config_post(path, body, copy)

    owner = Client()
    owner.jar["sqa_dash"] = server.sign_session("42", 2**33)
    reader = Client()
    reader.jar["sqa_dash"] = server.sign_session("7", 2**33, True)
    qa = {"kind": "qa", "config": {"preset": "type-of-the-outside", "username": "h"}}
    with fakecontrol.managed(server, Outside()):
        copy.refuse = (200, {"status": "rejected", "reason": "ownership_unverified"})
        assert owner.api("/api/sqa-config/write", qa)[1] == copy.refuse[1] and configlib.get_setting(db(), "", "qa") is None
        assert (
            owner.api("/api/sqa-cred/write", {"label": "a", "username": "x", "domain": "app.example.com"})[1] == copy.refuse[1]
            and configlib.list_creds(db()) == []
        )
        assert owner.api("/api/sqa-config/read", {"kind": "qa"})[1]["config"]["username"] == "remote-u"
        copy.refuse = None
        assert owner.api("/api/sqa-config/write", qa)[1] == {"status": "ok"}
        got = owner.api("/api/sqa-config/read", {"kind": "qa"})[1]
        assert got["config"]["username"] == "h" and got["config"]["target_domain"] == "app.example" and got["meta"] == {"zones": ["z"]}
        assert owner.api("/api/sqa-cred/write", {"label": "a", "username": "x", "domain": "app.example.com"})[1] == {"status": "ok"}
        assert [c["label"] for c in owner.api("/api/sqa-cred/list")[1]["sets"]] == ["a", "old"]
        assert [c["domain"] for c in owner.api("/api/sqa-cred/list")[1]["sets"]] == ["app.example.com", None]  # no website is missing there
        copy.away = True  # Moodle installs an update: what is stored here can still be read
        got = owner.api("/api/sqa-config/read", {"kind": "qa"})[1]
        assert got["offline"] is True and got["config"]["username"] == "h", got
        assert owner.api("/api/sqa-config/read", {"kind": "security"})[:2] == (502, {"error": "away", "offline": True})
        assert owner.api("/api/sqa-config/read", {"kind": "paramdimensions"})[0] == 502
        got = owner.api("/api/sqa-cred/list")[1]
        assert got["offline"] is True and [c["label"] for c in got["sets"]] == ["a"], got
        copy.away = False
        n = len(copy.got)
        assert reader.api("/api/sqa-config/write", qa)[:2] == (403, {"error": "read_only"}) and len(copy.got) == n
    wipe()


if __name__ == "__main__":
    n = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
            print("ok", name)
    print(f"OK ({n} tests)")
    _httpd.shutdown()
