#!/usr/bin/env python3
"""Rights of the accounts at every address of the core, with a plugin that knows the accounts (contract v13).
Real in-process server + real Postgres.

Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
"""

import http.client
import json
import os
import re
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

PLUGIN = """
import json, os
PLUGIN = {"name": "tb_rights", "api": 15}
def register(api):
    api.feature("rights")
    if api.service != "dashboard":
        return
    api.access(lambda account: json.loads(os.environ["TEST_RIGHTS"]).get(str(account)))
    ok = lambda h, q: h._send(200, "{}")
    api.route("GET", "/api/rights/closed", ok)
    api.route("GET", "/api/rights/open", ok, need="any")
    api.route("GET", "/api/rights/run", ok, need=("read", "run", "run"))
    api.route("GET", "/api/rights/several", ok, need=[("read", "run", "run"), ("read", "eval", "eval")])
    api.route("POST", "/api/rights/load", ok, need=("execute", "area", "load"))
    api.sign_in_option(lambda: json.loads(os.environ.get("TEST_OPTION", "null")))
    c = api.context
    api.public_route("GET", "/api/public/rights/in", lambda h, q: c["local_sign_in"](h, int(q["id"][0])))
    api.public_route("GET", "/api/public/rights/no", lambda h, q: c["login_page"](h, 403, {"de": "Nein <b>", "en": "No <b>"}))
    api.public_route("GET", "/api/public/rights/seen", lambda h, q: h._send(200, json.dumps(c["account_seen"](int(q["id"][0])))))
"""
_plugins = tempfile.mkdtemp()
os.mkdir(os.path.join(_plugins, "tb_rights"))
with open(os.path.join(_plugins, "tb_rights", "__init__.py"), "w", encoding="utf-8") as fh:
    fh.write(PLUGIN)
os.environ.update(
    {
        "SESSION_SECRET": "access-test-secret",
        "DASH_ADMIN_EMAIL": "admin@example.com",
        "DASH_ADMIN_PASSWORD": "start-password-123",
        "RUNNER_TOKEN": "r" * 40,
        "DASH_PLUGINS_DIR": _plugins,
        "TEST_RIGHTS": "{}",
    }
)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
from http.server import ThreadingHTTPServer  # noqa: E402

import accesslib as al  # noqa: E402
import localauth  # noqa: E402
import server  # noqa: E402

server.EPOCH_CACHE_TTL = 0
server.proof_fetch = lambda *a, **k: ""  # no request leaves the test
PASSWORD = "the-password-of-the-user"
AREA_SUITE = {"smoke": "e2e", "load": "loadtest", "security": "basecheck", "accessibility": "accessibility", "lighthouse": "lighthouse"}
AREA_KIND = {"smoke": "qa", "load": "performance", "security": "security", "accessibility": "accessibility", "lighthouse": "lighthouse"}


def sql(text, args=()):
    conn = psycopg2.connect(**server.PG)
    try:
        with conn, conn.cursor() as cur:
            cur.execute(text, args)
            return cur.fetchall() if cur.description else None
    finally:
        conn.close()


sql("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
server.load_plugins()
server.run_migrations(retries=1)
assert server.bootstrap_local_admin() == "created"
FIRST = sql("UPDATE dash_local_account SET must_change = FALSE RETURNING id")[0][0]
USER = sql(
    "INSERT INTO dash_local_account (email, pw_hash, must_change) VALUES ('user@example.com', %s, FALSE) RETURNING id", [localauth.hash_password(PASSWORD)]
)[0][0]

IDS = {}
for _area, _suite in AREA_SUITE.items():
    _run = f"run-{_area}"
    sql(
        "INSERT INTO qa_runs (run_uuid, target, suite, status, created_at) VALUES (%s, %s, %s, 'passed', now())", [_run, f"https://{_area}.example.com", _suite]
    )
    IDS[_area] = {
        "run": _run,
        "finding": sql("INSERT INTO sqa_findings (run_uuid, tool, name, severity) VALUES (%s, 't', 'n', 'low') RETURNING id", [_run])[0][0],
        "shot": sql("INSERT INTO sqa_screenshot (run_uuid, s3_key) VALUES (%s, 'x.png') RETURNING id", [_run])[0][0],
        "trace": sql("INSERT INTO sqa_trace (run_uuid, path) VALUES (%s, 'x.zip') RETURNING id", [_run])[0][0],
    }
    sql("INSERT INTO sqa_compare (uuid, section, name, run_uuids) VALUES (%s, %s, 'c', %s)", [f"cmp-{_area}", _area, json.dumps([_run])])
    sql("INSERT INTO sqa_ignore (uuid, section, site, tool, name, severity) VALUES (%s, %s, 's', 't', 'n', 'low')", [f"ign-{_area}", _area])
    sql(
        "INSERT INTO runner_job (uuid, kind, target_url, run_uuid) VALUES (%s, %s, 'https://a.example.com', %s)",
        [f"job-{_area}", _suite if _suite in ("lighthouse", "basecheck", "loadtest") else {"e2e": "qa"}.get(_suite, "a11y"), f"open-{_area}"],
    )
for _uuid, _kind in (("spec-load", "load"), ("spec-smoke", "recorded")):
    sql("INSERT INTO sqa_spec (uuid, name, kind, spec_content) VALUES (%s, 'n', %s, 'x')", [_uuid, _kind])

_httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
PORT = _httpd.server_address[1]
threading.Thread(target=_httpd.serve_forever, daemon=True).start()


def rights(value):
    os.environ["TEST_RIGHTS"] = json.dumps({str(USER): value} if value is not None else {})


def req(method, path, body=None, account=None):
    cookie = server.sign_session(localauth.session_uid(account or USER, 0), int(time.time()) + 600)
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=30)
    c.request(method, path, body=json.dumps(body or {}) if method == "POST" else None, headers={"Cookie": f"sqa_dash={cookie}", "X-SQA-CSRF": "1"})
    r = c.getresponse()
    text = r.read().decode("utf-8", "replace")
    c.close()
    try:
        return r.status, json.loads(text)
    except ValueError:
        return r.status, text


def refused(method, path, body=None):
    code, out = req(method, path, body)
    assert code != 401, path
    return code == 403 and out == {"error": "no_right"}


def reads(area):
    i, run = IDS[area], IDS[area]["run"]
    yield from (
        ("GET", f"/api/{name}?run={run}")
        for name in ("findings", "checks", "ai_eval", "screenshots", "traces", "annotations", "load/live", "run/steps", "rights/run")
    )
    yield "GET", f"/api/annotation?run={run}&group=g"
    yield "GET", f"/api/compare?runs={run}"
    yield "GET", f"/api/screenshots/compare?runs={run}"
    yield "GET", f"/api/compare/list?section={area}"
    yield "GET", f"/api/compare/saved?uuid=cmp-{area}"
    yield "GET", f"/api/ignore/list?section={area}"
    yield "GET", f"/api/screenshot/{i['shot']}"
    yield "GET", f"/api/trace/{i['trace']}"
    yield "POST", "/api/run/status", {"task_uuid": f"open-{area}"}


def writes(area):
    i, run = IDS[area], IDS[area]["run"]
    for path in ("/api/hide", "/api/unhide"):
        yield "POST", path, {"scope": "run", "ids": [run]}
        yield "POST", path, {"scope": "finding", "ids": [i["finding"]]}
        yield "POST", path, {"scope": "screenshot", "ids": [i["shot"]]}
        yield "POST", path, {"scope": "compare", "ids": [f"cmp-{area}"]}
    yield "POST", "/api/annotation", {"run": run, "group": "g", "note_html": "x"}
    yield "POST", "/api/compare/save", {"section": area, "name": "c", "runs": [run], "uuid": f"cmp-{area}"}
    yield "POST", "/api/run/delete", {"runs": [run]}
    yield "POST", "/api/ignore", {"ids": [i["finding"]]}
    yield "POST", "/api/ignore/undo", {"uuid": "ign-" + area}
    yield "POST", "/api/ai/evaluate", {"run": run}
    yield "POST", "/api/load/place", {"run": f"open-{area}"}
    yield "POST", "/api/load/continue", {"run": f"open-{area}", "sources": {"nbg1": 1}}
    yield "POST", "/api/run/start", {"kind": AREA_KIND[area], "target_url": "https://not-proven.example.com"}
    yield "POST", "/api/runner/start", {"kind": AREA_KIND[area], "target_url": "https://not-proven.example.com"}
    yield "POST", "/api/run/cancel", {"task_uuid": f"open-{area}"}


FIXED = {
    "smoke": {
        "read": [
            ("POST", "/api/spec/list", {}),
            ("POST", "/api/spec/templates", {}),
            ("POST", "/api/spec/export", {"spec_uuid": "spec-smoke"}),
            ("POST", "/api/sqa-config/read", {"kind": "paramdimensions"}),
        ],
        "execute": [],
    },
    "load": {
        "read": [
            ("GET", "/api/load/zones"),
            ("POST", "/api/spec/list", {"kind": "load"}),
            ("POST", "/api/spec/export", {"spec_uuid": "spec-load"}),
            ("POST", "/api/sqa-config/read", {"kind": "performance"}),
        ],
        "execute": [("POST", "/api/rights/load", {})],
    },
    "monitoring": {
        "read": [("GET", "/api/monitor"), ("GET", "/api/monitor/history?uuid=x"), ("GET", "/api/versions")],
        "execute": [("POST", "/api/monitor/save", {}), ("POST", "/api/monitor/pause", {}), ("POST", "/api/monitor/delete", {})],
    },
}


def cases(area):
    """(level, request) of an area."""
    extra = FIXED.get(area, {"read": [], "execute": []})
    own = (reads(area), writes(area)) if area in IDS else ((), ())
    yield from (("read", r) for r in [*own[0], *extra["read"]])
    yield from (("execute", r) for r in [*own[1], *extra["execute"]])


def test_01_every_right_opens_its_own_area_only():
    for right in [None, *((a, level) for a in al.AREAS for level in al.LEVELS)]:
        rights({"admin": False, "areas": dict([right]) if right else {}})
        for area in al.AREAS:
            for level, request in cases(area):
                want = bool(right) and right[0] == area and (level == "read" or right[1] == "execute")
                assert refused(*request) is not want, (right, area, level, request)


def test_02_what_nobody_released_is_for_admins():
    """Every address of the core that has no rule, and every rule, is covered: a new address must not slip through."""
    with open(server.__file__, encoding="utf-8") as fh:
        paths = set(re.findall(r'path == "(/api/[a-z_/-]+)"', fh.read())) | set(server.CORE_POST_PATHS)
    paths |= {server.noticelib.SETTINGS_PATH, server.pairlib.LIST_PATH, "/api/rights/closed", "/api/unknown"}
    rights({"admin": False, "areas": dict.fromkeys(al.AREAS, "execute")})
    ruled = {p for _, p in al.RULES}
    closed = paths - ruled
    assert {
        "/api/sqa-cred/write",
        "/api/spec/import",
        "/api/registration",
        "/api/pairing",
        "/api/timezone",
        "/api/engine",
        *server.cloudlib.POST_PATHS,
        "/api/ai/connection",
        "/api/target/remove",
        "/api/notify/server",
    } <= closed, closed
    for path in closed:
        assert refused("GET", path), path
        if path in server.CORE_POST_PATHS:
            assert refused("POST", path), path
    for kind in ("qa", "security", "accessibility", "lighthouse", "ai", ["performance"], None):
        assert refused("POST", "/api/sqa-config/read", {"kind": kind}), kind
    known = {(r[0], re.sub(r"\?.*", "", r[1])) for a in al.AREAS for _, r in cases(a)}
    known |= {(m, p + "1") for m, p in al.RULES if p.endswith("/")}
    by_id = {re.sub(r"[0-9]+$", "", p) for _, p in known}
    untested = {p for (_, p), rule in al.RULES.items() if rule != al.ANY and p not in by_id}
    assert untested == {"/api/run-set/start", "/api/spec/run"}, untested  # test_04, and one that only exists managed


def test_03_lists_show_only_the_own_areas():
    rights({"areas": {"security": "read"}})
    assert {r["suite"] for r in req("GET", "/api/qa-runs")[1]} == {"basecheck"}
    assert req("GET", "/api/qa-runs?suite=smoke")[1] == [] and len(req("GET", "/api/trend?suite=security")[1]) == 1
    assert [s["site"] for s in req("GET", "/api/sites")[1]] == ["security.example.com"]
    assert req("GET", "/api/sites?suite=load")[1] == []  # not readable for this account
    assert [r["kind"] for r in req("POST", "/api/run/list")[1]["runs"]] == ["security"]
    rights({"areas": {}})
    assert req("GET", "/api/qa-runs")[1] == [] and req("GET", "/api/sites")[1] == []
    assert not refused("GET", "/api/rights/open") and not refused("POST", "/api/target/list")
    assert len(req("GET", "/api/qa-runs", account=FIRST)[1]) == len(AREA_SUITE)


def test_03_checks_and_test_name():
    sql("UPDATE qa_runs SET checks = %s WHERE run_uuid = 'run-smoke'", [json.dumps([{"name": "Login", "state": "ok"}])])
    sql(
        "INSERT INTO runner_job (uuid, kind, target_url, run_uuid, params) VALUES ('job-named', 'qa', 'https://a.example.com', 'run-smoke', %s)",
        [json.dumps({"name": "Checkout"})],
    )
    rights({"areas": {"smoke": "read", "load": "read"}})
    assert req("GET", "/api/checks?run=run-smoke")[1] == {"checks": [{"name": "Login", "state": "ok"}]}
    assert req("GET", "/api/checks?run=run-load")[1] == {"checks": None}
    assert {r["run_uuid"]: r["test_name"] for r in req("GET", "/api/qa-runs")[1]} == {"run-smoke": "Checkout", "run-load": None}
    sql("DELETE FROM runner_job WHERE uuid = 'job-named'")


def test_04_mixed_and_unknown_ids_are_refused():
    rights({"areas": {"smoke": "execute"}})
    assert refused("GET", "/api/compare?runs=run-smoke,run-load") and refused("GET", "/api/compare?runs=")
    assert refused("GET", "/api/findings?run=nobody") and refused("GET", "/api/findings")
    assert refused("GET", "/api/findings?run=run-load&run=run-smoke")
    assert refused("POST", "/api/hide", {"scope": "run", "ids": ["run-smoke", "run-load"]})
    assert refused("POST", "/api/hide", {"scope": "run", "ids": "run-smoke,run-load"})
    assert refused("POST", "/api/hide", {"scope": "other", "ids": ["run-smoke"]})
    assert refused("POST", "/api/compare/save", {"section": "smoke", "runs": ["run-load"]})
    assert refused("POST", "/api/compare/save", {"section": "smoke", "runs": ["run-smoke"], "uuid": "cmp-load"})
    assert refused("POST", "/api/run/start", {"kind": ["qa"]}) and refused("POST", "/api/run/start", [])
    assert refused("POST", "/api/run-set/start")
    # Every id that is given counts, whatever the address does with it.
    ids = {}
    for name, run, compare in (("own", "run-smoke", None), ("compare", None, "cmp-smoke"), ("other", "run-load", None), ("lost", None, None)):
        ids[name] = sql("INSERT INTO sqa_ai_eval (run_uuid, compare_uuid) VALUES (%s, %s) RETURNING id", [run, compare])[0][0]
    several = "/api/rights/several?"
    for query in ("run=run-smoke", f"eval={ids['own']}", f"eval={ids['compare']}", f"run=run-smoke&eval={ids['own']}"):
        assert not refused("GET", several + query), query
    for query in ("", "run=", f"eval={ids['other']}", f"eval={ids['lost']}", f"run=run-smoke&eval={ids['other']}", "eval=x", "run=run-load"):
        assert refused("GET", several + query), query
    rights({"areas": dict.fromkeys(("smoke", "security", "accessibility", "lighthouse"), "execute")})
    assert not refused("POST", "/api/run-set/start", {"target_url": "https://not-proven.example.com"})


def test_05_admins_and_the_first_account():
    for value in ({"admin": True}, {"admin": True, "areas": {"load": "read"}}):
        rights(value)
        assert not refused("GET", "/api/rights/closed") and not refused("GET", "/api/pairing")
        assert req("GET", "/api/config")[1]["access"]["admin"] is True
    rights(None)
    assert req("GET", "/api/config", account=FIRST)[1]["access"] == {"admin": True, "areas": {}}
    rights({"admin": "yes", "areas": {"load": "read", "smoke": "all", "other": "execute"}})
    assert req("GET", "/api/config")[1]["access"] == {"admin": False, "areas": {"load": "read"}}


def test_06_an_account_without_access_is_out():
    rights(None)
    assert req("GET", "/api/config")[0] == 401 and req("POST", "/api/session/renew")[0] == 401
    os.environ["TEST_RIGHTS"] = "broken"  # the plugin cannot say: nobody is let in, nobody is signed out for good
    assert req("GET", "/api/config")[0] == 503
    assert req("GET", "/api/config", account=FIRST)[0] == 200
    rights({"areas": {}})
    assert req("GET", "/api/config")[0] == 200
    allowed, server.PLUGINS.allowed = server.PLUGINS.allowed, lambda plugin: False
    try:
        assert req("GET", "/api/config")[0] == 401  # without a license only the first account
    finally:
        server.PLUGINS.allowed = allowed


def login():
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=30)
    c.request("POST", "/login", body=f"csrf=x&email=user%40example.com&password={PASSWORD}", headers={"Cookie": "sqa_csrf=x"})
    r = c.getresponse()
    text = r.read().decode()
    return r.status, r.getheader("Set-Cookie") or "", text


def test_07_the_login_says_why():
    rights(None)
    code, cookie, text = login()
    assert code == 403 and "sqa_dash" not in cookie and "no access right now" in text
    rights({"areas": {}})
    code, cookie, _ = login()
    assert code == 302 and "sqa_dash" in cookie


def plain(path, cookie=""):
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=30)
    c.request("GET", path, headers={"Cookie": cookie, "Accept-Language": "en"})
    r = c.getresponse()
    text, cookies, location = r.read().decode(), r.headers.get_all("Set-Cookie") or [], r.headers.get("Location")
    c.close()
    return r.status, text, cookies, location


def test_09_sign_in_through_a_plugin():
    assert "Sign in with" not in plain("/login")[1]
    os.environ["TEST_OPTION"] = json.dumps({"name": "Our company", "path": "/api/public/rights/in"})
    page = plain("/login")[1]
    assert 'href="/api/public/rights/in">Sign in with Our company<' in page and 'name="password"' in page
    code, page, _, _ = plain("/api/public/rights/no")
    assert code == 403 and "No &lt;b&gt;" in page and "Sign in with Our company" in page and 'href="/login?lang=de"' in page
    rights(None)
    code, page, cookies, _ = plain(f"/api/public/rights/in?id={USER}")
    assert code == 403 and "no access right now" in page and not any(c.startswith("sqa_dash") for c in cookies)
    assert plain("/api/public/rights/in?id=9999")[0] == 403  # no such account
    rights({"areas": {"load": "read"}})
    server._SEEN.clear()
    assert plain(f"/api/public/rights/seen?id={USER}")[1] == "0"
    code, _, cookies, location = plain(f"/api/public/rights/in?id={USER}", "sqa_return=/load")
    session = next(c for c in cookies if c.startswith("sqa_dash="))
    assert code == 302 and location == "/load" and "HttpOnly" in session and "Secure" in session
    assert plain("/api/config", session.split(";")[0])[0] == 200
    assert time.time() - float(plain(f"/api/public/rights/seen?id={USER}")[1]) < 60
    os.environ["TEST_OPTION"] = "[broken"
    assert plain("/login")[0] == 200  # the password form stays reachable
    os.environ.pop("TEST_OPTION")


def test_08_needs_of_plugins_are_checked_at_the_start():
    for need in (
        "all",
        ("read", "run"),
        ("see", "run", "run"),
        ("read", "area", "shop"),
        ("read", "user", "id"),
        ["read", "run", "run"],
        [],
        [("read", "area", "load")],
        [("read", "run", "run"), ("execute", "eval", "eval")],
    ):
        try:
            al.plugin_rules({("GET", "/api/x"): need})
        except ValueError:
            continue
        raise AssertionError(need)


if __name__ == "__main__":
    for name, fn in sorted((n, f) for n, f in globals().items() if n.startswith("test_")):
        fn()
        print("ok", name)
    print("ALL PASSED")
    os._exit(0)
