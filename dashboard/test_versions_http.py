#!/usr/bin/env python3
"""HTTP tests for the pairing with a Moodle and its versions, open source edition.

The requests are built as the Moodle plugin local_testballoon builds them. Drops the `public` schema of the scratch DB. Skips
without PGHOST unless REQUIRE_PG=1.
"""

import base64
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

import hashlib  # noqa: E402
import hmac  # noqa: E402
import http.client  # noqa: E402
import json  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402
from http.server import ThreadingHTTPServer  # noqa: E402

import psycopg2  # noqa: E402

import fakecontrol  # noqa: E402
import server  # noqa: E402

server.DASH_CRED_KEY = bytes(32)
PROVED = []
server.PAIRINGS._paired = PROVED.append
SITE, CORE = "moodle.example.com", {"version": "2025100601.00", "release": "5.1.1 (Build: 20251208)", "branch": "5.1"}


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
_httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
threading.Thread(target=_httpd.serve_forever, daemon=True).start()


def call(path, body=None, who=None, headers=None):
    headers = {**(headers or {}), **({"Cookie": "sqa_dash=" + who} if who else {})}
    raw = body if isinstance(body, bytes) or body is None else json.dumps(body)
    c = http.client.HTTPConnection("127.0.0.1", _httpd.server_address[1], timeout=30)
    c.request("GET" if body is None else "POST", path, body=raw, headers=headers)
    r = c.getresponse()
    data = json.loads(r.read())
    c.close()
    return r.status, data


class Outside(fakecontrol.Outside):
    def targets(self, handler):
        return [{"domain": d, "target_uuid": ""} for d in (SITE, "two.example.com")]

    def domain_proof(self, handler, domain):
        return "proof-of-" + domain


OWNER, READER = (server.sign_session(u, 2**33, op) for u, op in (("42", False), ("7", True)))
CSRF = {"X-SQA-CSRF": "1"}


def post(path, body, who=OWNER):
    return call(path, body, who, CSRF)


def mac(key, text):
    return hmac.new(key.encode(), text.encode(), hashlib.sha256).hexdigest()


def pid(code):
    return hashlib.sha256(code.encode()).hexdigest()


def handshake(code, wwwroot="https://" + SITE, nonce=None, **more):
    nonce = nonce or call("/api/public/companion/nonce?pid=" + pid(code))[1]["nonce"]
    return call("/api/public/companion/confirm", {"pid": pid(code), "nonce": nonce, "proof": mac(code, nonce), "wwwroot": wwwroot, **more}), nonce


def report(code, core=CORE, plugins=(), label="tb-versions-v1", ts=None):
    raw = json.dumps({"v": 1, "pid": pid(code), "ts": ts or int(time.time()), "core": core, "plugins": list(plugins)}).encode()
    return call("/api/public/companion/versions", raw, headers={"X-TB-Signature": "sha256=" + mac(mac(code, label), raw.decode())})


def paired(**more):
    sql("DELETE FROM site_pairing")
    code = post("/api/pairing/create", {"domain": SITE})[1]["code"]
    assert handshake(code, **more)[0][0] == 200
    return code


def sites():
    code, got = call("/api/versions", who=OWNER)
    assert code == 200 and got["now"]
    return got["sites"]


def test_pairing():
    assert call("/api/pairing")[0] == 401 and call("/api/versions")[0] == 401 and call("/api/pairing/create", {"domain": SITE}, None, CSRF)[0] == 401
    assert call("/api/pairing/create", {"domain": SITE}, OWNER)[0] == 403  # CSRF header missing
    for path in server.pairlib.POST_PATHS:
        assert post(path, {"domain": SITE}, READER) == (403, {"error": "read_only"})
    for bad in ("other.example.com", [SITE]):
        assert post("/api/pairing/create", {"domain": bad}) == (400, {"error": "invalid_domain"})
    # Self-managed, a new domain is added with the code; it stays unproven until the website has paired.
    keep, server.PLUGINS.control = server.PLUGINS.control, None
    try:
        for bad in ([SITE], "localhost", ""):
            assert post("/api/pairing/create", {"domain": bad}) == (200, {"status": "rejected", "reason": "invalid_domain"})
        status, got = post("/api/pairing/create", {"domain": "Other.example.com"})
        assert (status, got["domain"]) == (200, "other.example.com")
        assert sql("SELECT verified_at FROM dash_target WHERE domain = 'other.example.com'") == [(None,)]
    finally:
        server.PLUGINS.control = keep
    sql("DELETE FROM site_pairing")
    code = post("/api/pairing/create", {"domain": SITE})[1]["code"]
    assert len(code) == 40 and code not in json.dumps(call("/api/pairing", who=OWNER)[1])
    assert code not in str(sql("SELECT * FROM site_pairing"))
    assert call("/api/public/companion/nonce?pid=" + "0" * 64)[0] == 404 and call("/api/public/companion/nonce")[0] == 404
    assert report(code)[0] == 403 and sites() == []  # nothing works before the confirmation
    for bad in ("https://evil.example.com", "http://" + SITE, f"https://{SITE}@evil.example.com", f"https://{SITE}:8443", "", "https://["):
        assert handshake(code, bad)[0][0] == 403, bad
    for raw in (b"", b"[]", b"{", b'{"pid": 1, "nonce": [], "proof": {}}', '{"proof": "\u00e4"}'.encode()):
        assert call("/api/public/companion/confirm", raw)[0] in (400, 403), raw
    (status, answer), nonce = handshake(code, f"https://{SITE}/moodle/")
    assert status == 200 and answer == {"confirmed": True, "proof": "proof-of-" + SITE, "features": ["updates", "versions"]}
    assert handshake(code, nonce=nonce)[0][0] == 403  # used up
    assert sql("SELECT wwwroot FROM site_pairing") == [(f"https://{SITE}/moodle",)]
    got = call("/api/pairing", who=READER)[1]
    assert got["pairings"][0]["since"] > 0 and got["domains"] == [SITE, "two.example.com"]
    new = post("/api/pairing/create", {"domain": SITE})[1]["code"]  # ends the old pairing
    assert new != code and call("/api/public/companion/nonce?pid=" + pid(code))[0] == 404
    assert post("/api/pairing/remove", {"domain": SITE}) == (200, {"status": "ok"})
    assert post("/api/pairing/remove", {"domain": SITE}) == (404, {"error": "not_found"})


def test_the_first_contact_checks_the_domain():
    code = paired()
    PROVED.clear()
    assert sync(code, label="tb-areas-v1")[0] == 403 and PROVED == []
    assert sync(code)[0] == 200
    until = time.time() + 5  # it runs after the answer was sent
    while not PROVED and time.time() < until:
        time.sleep(0.01)
    assert PROVED == [SITE]
    assert sync(code, rev=1)[0] == 200 and PROVED == [SITE]

    asked, done, before = [], threading.Event(), (server.domain_verified, server.PLUGINS.control)

    def refuse(domain):
        asked.append(domain)
        done.set()
        raise server.runnerq.JobError("domain_limit")

    try:
        server.domain_verified = refuse
        server.PLUGINS.control = fakecontrol.Outside()
        server.prove_paired(SITE)
        assert not done.wait(0.2) and asked == []
        server.PLUGINS.control = None
        server.prove_paired(SITE)
        assert done.wait(5) and asked == [SITE]
    finally:
        server.domain_verified, server.PLUGINS.control = before


def test_consent_of_a_plugin():
    asked, before = [], server.PLUGINS

    class Plugins(type(before)):
        pairing_features = ("runs",)
        pairing_consents = (lambda h, on: asked.append(on) or ("" if len(asked) > 1 else "no_owner"),)

        def __getattr__(self, name):
            return getattr(before, name)

    server.PLUGINS = Plugins()
    try:
        sql("DELETE FROM site_pairing")
        assert post("/api/pairing/create", {"domain": SITE}) == (200, {"status": "rejected", "reason": "no_owner"})
        code = post("/api/pairing/create", {"domain": SITE})[1]["code"]
        assert handshake(code)[0][1]["features"] == ["runs", "updates", "versions"]
        post("/api/pairing/remove", {"domain": SITE})
        assert asked == [True, True, False]
    finally:
        server.PLUGINS = before


def test_report_and_check():
    code, now = paired(), int(time.time())
    assert sites()[0]["problem"] == "off"
    plugins = [{"component": "mod_a", "name": "A", "version": "2026010100", "release": "1"}, {"component": "local_own", "name": "Own", "version": "1"}]
    assert report(code, plugins=plugins, label="tb-areas-v1")[0] == 403 and report(code, ts=now - 400) == (400, {"error": "stale"})
    assert report(code, {"version": "1"})[0] == 400
    assert report(code, plugins=plugins, ts=now - 20) == (200, {"accepted": True, "features": ["updates", "versions"]})
    assert report(code, plugins=[], ts=now - 20) == (400, {"error": "stale"})  # replay
    assert (sites()[0]["problem"], sites()[0]["state"]) == ("waiting", "unknown")

    asked, down = [], True

    def ask(name, params):
        asked.append(params)
        if down:
            raise OSError
        if name == "updates.php":
            return {"updates": {"core": []}}
        return {"pluginfo": {"version": {"version": 2026060100, "release": "2", "maturity": 200}}} if params["plugin"] == "mod_a" else None

    server.VERSIONS._ask = ask
    server.VERSIONS.look()
    server.VERSIONS.look()  # the second one waits for an hour
    assert len(asked) == 1 and sites()[0]["problem"] == "failed"
    down = False
    sql("UPDATE site_versions SET tried_at = now() - interval '2 hours'")
    server.VERSIONS.look()
    server.VERSIONS.look()
    assert len(asked) == 4 and SITE not in str(asked)
    site = sites()[0]
    assert (site["state"], site["problem"], site["core"]["state"]) == ("warn", "", "ok")
    assert [(p["component"], p["state"], p["why"]) for p in site["plugins"]] == [("local_own", "unknown", "unlisted"), ("mod_a", "warn", "")]
    assert site["plugins"][1]["updates"] == [{"version": "2026060100", "release": "2"}]
    assert server.VERSIONS.sites(now, "two.example.com") == [] and len(server.VERSIONS.sites(now, SITE)) == 1
    # A new report is compared again; the switch in Moodle takes everything back, for good.
    assert report(code, plugins=[], ts=now - 10)[0] == 200
    server.VERSIONS.look()
    assert sites()[0]["state"] == "ok"
    assert report(code, None, ts=now - 5)[0] == 200 and report(code, plugins=plugins, ts=now - 8)[0] == 400
    assert sql("SELECT core, plugins, found, checked_at FROM site_versions") == [(None, [], {}, None)] and sites()[0]["problem"] == "off"
    post("/api/pairing/remove", {"domain": SITE})
    assert sql("SELECT count(*) FROM site_versions") == [(0,)] and report(code)[0] == 403


def test_wordpress():
    sql("DELETE FROM site_pairing")
    code = post("/api/pairing/create", {"domain": SITE})[1]["code"]
    for bad in ("drupal", "", None, ["moodle"], {}):
        assert handshake(code, app=bad)[0] == (400, {"error": "bad request"}), bad
    code, now = paired(app="wordpress"), int(time.time())
    assert call("/api/pairing", who=OWNER)[1]["pairings"][0]["app"] == "wordpress"
    assert report(code)[0] == 200 and report(code, {"version": "x"})[0] == 400  # a version of its own format
    core, asked = {"version": "6.7.1", "php": "8.3"}, []
    assert report(code, core, [{"type": "plugin", "component": "seo", "name": "SEO", "version": "1.9"}], ts=now + 5)[0] == 200

    def ask(name, params):
        asked.append(name)
        return {"version": "1.10"} if params else {"6.7.1": "insecure", "6.7.2": "outdated", "7.2": "latest"}

    server.VERSIONS._ask = ask
    server.VERSIONS.look()
    site = sites()[0]
    assert (site["app"], site["state"], site["problem"]) == ("wordpress", "down", "") and asked == ["core/stable-check/1.0/", "plugins/info/1.2/"]
    assert site["plugins"][0]["component"] == "plugin/seo" and site["plugins"][0]["updates"] == [{"version": "1.10", "release": ""}]
    code = paired()  # the same domain with a Moodle again: nothing of the old report is left
    assert sites()[0]["app"] == "moodle" and sites()[0]["problem"] == "off"


def signed(path, code, label, **body):
    """(status, answer, signature header, our signature) of a signed POST."""
    raw = json.dumps({"v": 1, "pid": pid(code), "ts": int(time.time()), **body}).encode()
    sig = "sha256=" + mac(mac(code, label), raw.decode())
    c = http.client.HTTPConnection("127.0.0.1", _httpd.server_address[1], timeout=30)
    c.request("POST", "/api/public/companion/" + path, body=raw, headers={"X-TB-Signature": sig})
    r = c.getresponse()
    text = r.read().decode()
    c.close()
    return r.status, text, r.headers.get("X-TB-Signature"), sig


def sync(code, rev=0, plugin="0.7.0", label="tb-sync-v1", **more):
    return signed("sync", code, label, rev=rev, plugin=plugin, **more)


def setting(name, value, domain=SITE, who=OWNER):
    return post("/api/pairing/settings", {"domain": domain, "name": name, "value": value}, who)


def test_settings():
    code = paired()
    # A new pairing starts with everything off, whatever was set on the website before.
    assert not any(json.loads(sync(code, current={"versions": True, "run_on_update": True})[1])["settings"].values())
    code = paired()
    sql("UPDATE site_pairing SET confirmed_at = now() - interval '1 day'")  # the plugin is updated later
    assert call("/api/pairing", who=OWNER)[1]["pairings"][0]["settings"] is None  # an old plugin never asks
    # Which test accounts can sign in there: known roles only, nothing from a plugin that does not say.
    mixed = {"accounts": ["trainer", "admin", 7, "student"]}
    for sent, kept in (({}, None), (mixed, ["student", "trainer"]), ({"accounts": []}, []), ({"accounts": "x"}, None)):
        assert sync(code, rev=1, **sent)[0] == 200 and sql("SELECT accounts FROM site_pairing")[0][0] == kept, sent
    sql("UPDATE site_pairing SET settings_rev = 0, synced_at = NULL")
    assert setting("versions", True) == (200, {"status": "rejected", "reason": "not_synced"})
    # The first request brings the values of the website, only known names with the right type.
    current = {"versions": True, "run_on_update": 1, "run_every_hours": 24, "domain": "evil.example.com"}
    status, text, answered, sent = sync(code, current=current)
    got = json.loads(text)
    assert status == 200 and answered == "sha256=" + mac(mac(code, "tb-sync-answer-v1"), text)
    assert got == {
        "v": 1,
        "re": hashlib.sha256(sent.encode()).hexdigest(),
        "rev": 1,
        "features": ["updates", "versions"],
        "settings": {"versions": True, "run_on_update": False},
    }
    assert json.loads(sync(code, current={"versions": False})[1])["settings"]["versions"] is True  # only the first time
    row = call("/api/pairing", who=OWNER)[1]
    assert row["choices"] == {"versions": [False, True], "run_on_update": [False, True]} and row["pairings"][0]["applied"] is False
    assert sync(code, rev=1)[0] == 200 and call("/api/pairing", who=OWNER)[1]["pairings"][0]["applied"] is True
    assert setting("run_on_update", True) == (200, {"status": "ok"})
    assert call("/api/pairing", who=OWNER)[1]["pairings"][0]["applied"] is False
    got = json.loads(sync(code, rev=1)[1])
    assert got["rev"] == 2 and got["settings"] == {"versions": True, "run_on_update": True}
    for name, value in (("versions", 1), ("versions", None), ("run_every_hours", 24), ("pid", True), (["versions"], True)):
        assert setting(name, value) == (200, {"status": "rejected", "reason": "invalid_setting"}), name
    assert setting("versions", False, who=READER)[0] == 403 and setting("versions", False, "two.example.com")[1]["reason"] == "not_synced"
    assert call("/api/pairing/settings", {"domain": SITE, "name": "versions", "value": False}, OWNER)[0] == 403  # CSRF header missing
    for bad in ({"rev": -1}, {"rev": "1"}, {"rev": True}, {"plugin": ""}, {"plugin": "<b>"}, {"plugin": None}):
        assert sync(code, **bad)[0] == 400, bad
    status, text, answered, _ = sync(code, label="tb-versions-v1")
    assert status == 403 and answered is None and "settings" not in text
    assert sync(code, ts=int(time.time()) - 400)[0] == 400 and sync("0" * 40)[0] == 403


def test_run_after_an_update():
    code, started = paired(), []
    before, server.PAIRINGS._start = server.PAIRINGS._start, lambda *a: started.append(a[1:]) or ["run-1"]
    try:

        def trigger(event, reason="app_update", **more):
            status, text, _, _ = signed("trigger", code, "tb-trigger-v1", event_id=event, reason=reason, **more)
            return status, json.loads(text)

        assert trigger("e1") == (200, {"accepted": True}) and started == [("event:app_update", [], "", 0)]
        assert trigger("e1") == (200, {"accepted": True, "duplicate": True}) and len(started) == 1
        for reason in ("plugin_update", "scheduled", "manual", "other", None, ["app_update"]):  # not in this edition
            assert trigger("e2", reason) == (403, {"error": "not available"}), reason
        assert trigger("e2", seed_urls=["https://evil.example.com/"])[0] == 400 and trigger("bad id")[0] == 400
        assert trigger("e2", seed_urls=[f"https://{SITE}/a", "https://evil.example.com/"], scope_prefix=f"https://{SITE}/", max_urls=9999)[0] == 200
        assert started[1] == ("event:app_update", [f"https://{SITE}/a"], f"https://{SITE}/", 500)
        server.PAIRINGS._start = lambda *a: []
        assert trigger("e3") == (200, {"accepted": False}) and sql("SELECT count(*) FROM site_event") == [(2,)]  # may ask again
        assert signed("trigger", code, "tb-sync-v1", event_id="e4", reason="app_update")[0] == 403
    finally:
        server.PAIRINGS._start = before


def test_adopt():
    row = {
        "domain": SITE,
        "target_uuid": "t",
        "proof": "p",
        "wwwroot": "https://" + SITE,
        "confirmed_at": "2026-12-01",
        "created_by": "42",
        "created_at": "2026-12-01",
    }
    sql("DELETE FROM site_pairing")
    code = base64.b16encode(bytes(20)).decode().lower()
    for _ in range(2):
        server.PAIRINGS.adopt(code, row)
    assert report(code)[0] == 200 and server.PAIRINGS.of_domain(SITE)["code"] == code


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    with fakecontrol.managed(server, Outside()):
        for t in tests:
            t()
    print(f"OK ({len(tests)} tests)")
