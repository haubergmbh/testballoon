#!/usr/bin/env python3
"""HTTP tests for the website monitoring: rights, proof, limits of the open source edition, both modes.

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
    {"SESSION_SECRET": "config-test-secret", "DASH_ADMIN_EMAIL": "admin@example.com", "DASH_ADMIN_PASSWORD": "start-password-123", "RUNNER_TOKEN": "r" * 40}
)

import http.client  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import threading  # noqa: E402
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

served = {}  # domain -> proof
real_proof_fetch = server.proof_fetch
server.proof_fetch = lambda url: (200, served.get(url.split("/")[2], "")) if url.endswith("tb-uuid.txt") else (404, "")
probed = []


def check_proof(domain, token, public_only):
    probed.append((domain, public_only))
    return bool(token) and served.get(domain) == token


server.monitorprobe.check_proof = check_proof
CHECK = {"path": "/", "interval_s": 300, "slow_ms": 2000}


def serve(domain):
    served[domain] = server._runner_db(server.runnerq.proof_token, domain)


def test_open_source():
    code, got = ADMIN.get("/api/monitor?domains=1")
    assert (
        code == 200
        and got.pop("now")
        and [c["uuid"] for c in got.pop("checks")] == ["self"]
        and got == {"max": 3, "intervals": [300, 600, 900, 1800, 3600], "domains": []}
    ), got
    assert "domains" not in ADMIN.get("/api/monitor")[1]
    refused = {"error": "ownership_unverified"}
    assert ADMIN.post("/api/monitor/save", {**CHECK, "domain": "a.example"}) == (400, refused)  # unknown domain
    serve("a.example")
    ADMIN.post("/api/target/verify", {"domain": "a.example"})
    for _ in range(3):
        code, made = ADMIN.post("/api/monitor/save", {**CHECK, "domain": "a.example"})
        assert code == 200 and probed[-1] == ("a.example", False), made
    assert ADMIN.post("/api/monitor/save", {**CHECK, "domain": "a.example"}) == (400, {"error": "monitor_limit"})
    ADMIN.post("/api/monitor/delete", {"uuid": made["uuid"]})
    assert ADMIN.post("/api/monitor/save", {**CHECK, "domain": "a.example", "interval_s": 60}) == (400, {"error": "monitor_bad_interval"})
    # One proven domain, here too; also when the second one is already in the list.
    serve("b.example")
    assert ADMIN.post("/api/monitor/save", {**CHECK, "domain": "b.example"}) == (400, refused)
    sql("INSERT INTO dash_target (domain) VALUES ('b.example')")
    assert ADMIN.post("/api/monitor/save", {**CHECK, "domain": "b.example"}) == (400, {"error": "domain_limit"})
    del served["a.example"]
    assert ADMIN.post("/api/monitor/save", {**CHECK, "domain": "a.example"}) == (400, refused)  # looked for right now
    serve("a.example")


def test_change_and_history():
    uuid = ADMIN.get("/api/monitor")[1]["checks"][0]["uuid"]
    assert ADMIN.post("/api/monitor/save", {**CHECK, "uuid": uuid, "name": "Shop", "contains": "Hi"})[0] == 200
    assert ADMIN.post("/api/monitor/pause", {"uuid": uuid, "paused": True})[0] == 200
    got = ADMIN.get("/api/monitor")[1]["checks"][0]
    assert (got["name"], got["contains"], got["paused"], got["proven"], got["limited"]) == ("Shop", "Hi", True, True, False)
    assert ADMIN.post("/api/monitor/pause", {"uuid": uuid, "paused": False})[0] == 200
    code, h = ADMIN.get(f"/api/monitor/history?uuid={uuid}&range=week")
    assert code == 200 and h["up"] == {"day": None, "week": None, "month": None} and len(h["points"]) == 84 and h["outages"] == []
    assert len(ADMIN.get(f"/api/monitor/history?uuid={uuid}&range=month")[1]["points"]) == 30
    assert ADMIN.get(f"/api/monitor/history?uuid={uuid}&range=year") == (400, {"error": "monitor_bad_range"})
    assert ADMIN.get("/api/monitor/history?uuid=x") == (400, {"error": "monitor_not_found"})
    assert ADMIN.post("/api/monitor/pause", {"uuid": "x"}) == (400, {"error": "monitor_not_found"})
    # Taking the domain out ends its monitoring, proving it again starts it.
    ADMIN.post("/api/target/remove", {"domain": "a.example"})
    assert not ADMIN.get("/api/monitor")[1]["checks"][0]["proven"]
    sql("DELETE FROM dash_target")
    ADMIN.post("/api/target/verify", {"domain": "a.example"})
    assert ADMIN.get("/api/monitor")[1]["checks"][0]["proven"]


def test_own_dashboard():
    own = ADMIN.get("/api/monitor")[1]["checks"][-1]
    assert (own["uuid"], own["kind"], own["proven"], own["limited"], own["resting"]) == ("self", "self", True, False, False)
    assert ADMIN.post("/api/monitor/delete", {"uuid": "self"}) == (400, {"error": "monitor_fixed"})
    for paused in (True, False):  # it has no domain to prove
        assert ADMIN.post("/api/monitor/pause", {"uuid": "self", "paused": paused})[0] == 200
    look = server.SELF_CHECK
    look.port = _httpd.server_address[1]
    before, state = server.service_status, "up"
    server.service_status = lambda: {"services": [{"state": state}, {"state": "off"}]}
    try:
        got = look.ask({}, False, True)
        assert got["ok"] and got["status"] == 200 and got["ms"] is not None, got
        state = "down"
        look._started = server.time.monotonic()
        assert look.ask({}, False, True)["ok"]  # right after the start the services may still be coming up
        look._started -= look.START_S
        assert look.ask({}, False, True)["reason"] == "service"
    finally:
        server.service_status = before
    look.port = 1
    assert look.ask({}, False, True)["reason"] == "connect"


def test_new_password_is_tried_right_away():
    server.DASH_CRED_KEY = bytes(32)
    sql("UPDATE monitor_check SET next_at = now() + interval '1 hour', config = '{\"cred\": \"probe\"}' WHERE id > 0")
    cred = {"label": "probe", "username": "tester", "password": "s3cret-pw", "target_app": "moodle", "domain": "app.example.com"}
    assert ADMIN.post("/api/sqa-cred/write", cred) == (200, {"status": "ok"})
    assert sql("SELECT bool_and(next_at <= now()) FROM monitor_check WHERE id > 0")[0][0]


def test_mail_server():
    typed = {"host": "mail.example.com", "user": "dash", "password": "mail-secret-1", "from": "dash@example.com"}
    for path in server.noticelib.SERVER_PATHS:
        assert Client().post(path, typed)[0] == 401 and ADMIN.post(path, typed, csrf=False)[0] == 403
    assert ADMIN.get("/api/notify/settings")[1]["missing"] == "smtp_missing"
    if server.DASH_CRED_KEY is None:
        assert ADMIN.post("/api/notify/server", typed) == (409, {"error": "cred_key_missing"})
        server.DASH_CRED_KEY = b"k" * 32
    assert ADMIN.post("/api/notify/server", typed) == (200, {"status": "ok"})
    code, raw = ADMIN.req("GET", "/api/notify/settings")
    assert code == 200 and "mail-secret-1" not in raw and json.loads(raw)["server"]["has_password"]
    assert ADMIN.post("/api/notify/server/test", {**typed, "host": "localhost", "to": "a@example.com"})[1]["reason"] == "mail_blocked"
    with fakecontrol.managed(server, fakecontrol.Outside()):
        reader = Client(server.sign_session("7", 2**33, True))
        for path in server.noticelib.SERVER_PATHS:
            assert reader.post(path, typed) == (403, {"error": "read_only"})
    assert ADMIN.post("/api/notify/server/delete") == (200, {"status": "ok"})
    assert ADMIN.get("/api/notify/settings")[1]["server"]["source"] == ""


def test_managed_proof_asks_public_addresses_only():
    lookup, connect = server.monitorprobe._lookup, server.monitorprobe.socket.create_connection
    asked = []

    def connecting(address, timeout):
        asked.append(address)
        raise OSError

    server.monitorprobe.socket.create_connection = connecting
    try:
        with fakecontrol.managed(server, fakecontrol.Outside()):
            for ip in ("127.0.0.1", "10.0.0.5", "169.254.169.254", "::1", "::ffff:10.0.0.5", "93.184.215.14"):
                server.monitorprobe._lookup = lambda host, ip=ip: [ip]
                assert real_proof_fetch("https://inside.example/tb-uuid.txt") == (0, "")
    finally:
        server.monitorprobe._lookup, server.monitorprobe.socket.create_connection = lookup, connect
    assert asked == [("93.184.215.14", 443)]


def test_rights_and_managed():
    uuid = ADMIN.get("/api/monitor")[1]["checks"][0]["uuid"]
    assert Client().get("/api/monitor")[0] == 401 and Client().get("/api/monitor/history")[0] == 401
    assert Client().post("/api/monitor/delete", {"uuid": uuid})[0] == 401
    assert ADMIN.post("/api/monitor/delete", {"uuid": uuid}, csrf=False)[0] == 403

    class Outside(fakecontrol.Outside):
        proofs = {"h.example": "outside-proof", "own.example": ""}

        def targets(self, handler):
            return [{"domain": d, "target_uuid": ""} for d in self.proofs]

        def monitor_token(self, handler, domain):
            return self.proofs[domain]

    with fakecontrol.managed(server, Outside()):
        reader, owner = (Client(server.sign_session(u, 2**33, op)) for u, op in (("7", True), ("42", False)))
        assert reader.get("/api/monitor")[0] == 200
        for path in server.MONITOR_PATHS:
            assert reader.post(path, {"uuid": uuid}) == (403, {"error": "read_only"})
        assert owner.get("/api/monitor?domains=1")[1]["domains"] == ["h.example", "own.example"]
        assert owner.post("/api/monitor/save", {**CHECK, "domain": "h.example"}) == (400, {"error": "ownership_unverified"})
        served["h.example"] = "outside-proof"
        assert owner.post("/api/monitor/save", {**CHECK, "domain": "h.example"})[0] == 200 and probed[-1] == ("h.example", True)
        assert sql("SELECT token FROM monitor_domain WHERE domain = 'h.example'") == [("outside-proof",)]
        # An address without a proof of its own is not asked for one, now and later.
        asked = len(probed)
        assert owner.post("/api/monitor/delete", {"uuid": uuid})[0] == 200
        got = owner.post("/api/monitor/save", {**CHECK, "domain": "own.example"})
        assert got[0] == 200, got
        assert len(probed) == asked
        assert sql("SELECT token FROM monitor_domain WHERE domain = 'own.example'") == [("",)]


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("ok", name)
