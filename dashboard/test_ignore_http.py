#!/usr/bin/env python3
"""HTTP tests for findings that are ignored from now on.

Real in-process server + real Postgres; new runs are written by the ingest's own code path (apply_to_runs).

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

import fakecontrol  # noqa: E402
import ignorelib  # noqa: E402
import server  # noqa: E402

server.EPOCH_CACHE_TTL = 0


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


def sql(query, *params):
    with db() as c, c.cursor() as cur:
        cur.execute(query, params)
        return cur.fetchall() if cur.description else None


def run(uuid, findings, suite="security", target="https://a.example/", passed=1, failed=0, status="passed", kpis=None):
    """Store a run the way the ingest does; findings = (tool, severity, name, url, reference)."""
    with db() as c, c.cursor() as cur:
        cur.execute(
            "INSERT INTO qa_runs (run_uuid, suite, target, status, passed, failed, kpis) VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (uuid, suite, target, status, passed, failed, json.dumps(kpis or {})),
        )
        for f in findings:
            cur.execute("INSERT INTO sqa_findings (run_uuid, tool, severity, name, url, reference) VALUES (%s, %s, %s, %s, %s, %s)", (uuid, *f))
        ignorelib.apply_to_runs(cur, [uuid])


def reset():
    sql("TRUNCATE qa_runs, sqa_findings, sqa_ignore")


def ids(uuid):
    return [r[0] for r in sql("SELECT id FROM sqa_findings WHERE run_uuid = %s ORDER BY id", uuid)]


def seen(uuid):
    return [f["name"] for f in json.loads(ADMIN.req("GET", "/api/findings?run=" + uuid)[1])]


def ignore(finding_ids, who=None, **more):
    return (who or ADMIN).api("/api/ignore", {"ids": finding_ids, **more})[1]


def rules(section="security"):
    return json.loads(ADMIN.req("GET", "/api/ignore/list?section=" + section)[1])


def runs(suite="security", query=""):
    return {r["run_uuid"]: r for r in json.loads(ADMIN.req("GET", f"/api/qa-runs?suite={suite}{query}")[1])}


CSP = ("zap", "medium", "CSP missing", "https://a.example/shop?x=1", "693")


def test_pages_and_whole_site():
    reset()
    run("old", [CSP])
    run("now", [CSP, ("zap", "medium", "Other", "https://a.example/shop", "1")])
    assert ignore([ids("now")[0]], reason="  known,  accepted ") == {"status": "ok", "result": 1}
    assert seen("now") == ["Other"] and seen("old") == []  # stored runs too, so comparisons stay fair
    run("next", [("zap", "medium", "CSP missing", "https://a.example/shop/?x=2", "693"), ("zap", "medium", "CSP missing", "https://a.example/new", "693")])
    assert seen("next") == ["CSP missing"]  # a new page is reported
    rule = rules()["result"][0]
    assert (rule["site"], rule["pages"], rule["reason"]) == ("a.example", ["a.example/shop"], "known, accepted")
    # The same finding again, now everywhere: still one entry, the reason stays.
    assert ignore([ids("next")[1]], whole_site=True)["status"] == "ok"
    assert [(r["pages"], r["reason"]) for r in rules()["result"]] == [(None, "known, accepted")]
    run("later", [("zap", "medium", "CSP missing", "https://a.example/newest", "693")])
    assert seen("later") == [] and seen("next") == []


def test_other_site_section_and_worse():
    reset()
    run("r1", [CSP])
    ignore(ids("r1"), whole_site=True)
    run("site", [CSP], target="https://b.example")
    run("section", [CSP], suite="accessibility")
    run("host", [CSP], target="a.example", suite="basecheck")  # same section, stored without a scheme
    run("worse", [("zap", "high", *CSP[2:])])
    run("milder", [("zap", "low", *CSP[2:])])
    assert seen("site") and seen("section") and seen("worse")
    assert not seen("host") and not seen("milder")


def test_undo():
    reset()
    run("r1", [CSP, ("zap", "low", "Once", "https://a.example/", "2")])
    run("r2", [CSP])
    a, b = ids("r1")
    ADMIN.api("/api/hide", {"scope": "finding", "ids": [b]})  # only in this run
    ignore([a])
    rule = rules()["result"][0]["uuid"]
    # Restoring the finding alone does not get around the rule.
    ADMIN.api("/api/unhide", {"scope": "finding", "ids": [a]})
    assert seen("r1") == []
    ADMIN.api("/api/hide", {"scope": "run", "ids": ["r2"]})
    assert ADMIN.api("/api/ignore/undo", {"uuid": rule})[1]["status"] == "ok"
    assert seen("r1") == ["CSP missing"] and seen("r2") == [] and rules()["result"] == []
    ADMIN.api("/api/unhide", {"scope": "run", "ids": ["r2"]})
    assert seen("r2") == ["CSP missing"]
    assert ADMIN.api("/api/ignore/undo", {"uuid": rule})[1] == {"status": "failed", "reason": "ignore_not_found"}


def test_restored_run_follows_rules():
    reset()
    run("r1", [CSP])
    run("r2", [CSP])
    ADMIN.api("/api/hide", {"scope": "run", "ids": ["r2"]})
    ignore(ids("r1"))
    ADMIN.api("/api/unhide", {"scope": "run", "ids": ["r2"]})
    assert seen("r2") == [] and "r2" in runs()


def test_numbers():
    reset()
    run("s", [("zap", "high", "A", "", ""), ("zap", "low", "B", "", "")], failed=1, status="failed", kpis={"severity_counts": {"high": 1, "low": 1}})
    ignore([ids("s")[0]])
    r = runs()["s"]
    assert (r["failed"], r["status"], r["ignored"], r["kpis"]["severity_counts"]) == (0, "passed", 1, {"high": 0, "low": 1})
    assert sql("SELECT status, failed FROM qa_runs") == [("failed", 1)]  # the stored result stays
    # QA: one failed test ignored, one left. Its browser findings do not count as tests.
    run(
        "q",
        [
            ("playwright", "high", "Test failed: Login", "", ""),
            ("playwright", "high", "Test failed: Order", "", ""),
            ("console", "high", "HTTP 500", "https://a.example/x", ""),
        ],
        suite="smoke",
        passed=2,
        failed=2,
        status="failed",
        kpis={"pass_rate": 0.5},
    )
    first, second, client = ids("q")
    ignore([first, client])
    r = runs("smoke")["q"]
    assert (r["failed"], r["status"], r["kpis"]["pass_rate"]) == (1, "failed", 0.6667)
    ignore([second])
    r = runs("smoke")["q"]
    assert (r["failed"], r["status"], r["ignored"]) == (0, "passed", 3)
    # Nothing passed: ignoring the only test never makes the run green.
    run("n", [("playwright", "high", "Test failed: Login", "", "")], suite="smoke", passed=0, failed=1, status="failed")
    assert runs("smoke")["n"]["status"] == "failed"


def test_deciding_findings():
    reset()
    page = "https://a.example/x"
    run(
        "q",
        [
            ("network", "medium", "HTTP 404", page, ""),
            ("network", "medium", "HTTP 403", page, ""),
            ("console", "medium", "Console error \u00b7 third-party", page, ""),
        ],
        suite="smoke",
    )
    kinds = [{"tool": "console", "name": "third-party"}, {"tool": "network", "name": ""}]
    rest = {"severity": "medium", "reference": "", "url": None}
    got = runs("smoke")["q"]["deciding"]
    assert sorted(got, key=lambda k: k["tool"]) == [{**k, **rest} for k in kinds]  # one entry per kind, no texts
    ignore([i for i in ids("q")[:2]])
    assert [k["tool"] for k in runs("smoke")["q"]["deciding"]] == ["console"]  # a hidden finding decides nothing
    run("l", [("lighthouse", "medium", "No HTTPS", page, "audit:is-on-https"), ("lighthouse", "low", "Fonts", page, "audit:font-size")], suite="lighthouse")
    assert {(k["reference"], k["url"]) for k in runs("lighthouse")["l"]["deciding"]} == {("audit:is-on-https", page), ("", None)}
    run("none", [], suite="lighthouse")
    assert runs("lighthouse")["none"]["deciding"] is None


def test_hidden_once_counts_too():
    reset()
    run("s", [("zap", "high", "A", "", "")], failed=1, status="failed", kpis={"severity_counts": {"high": 1}})
    ADMIN.api("/api/hide", {"scope": "finding", "ids": ids("s")})
    assert (runs()["s"]["status"], runs()["s"]["ignored"]) == ("passed", 1)
    ADMIN.api("/api/hide", {"scope": "run", "ids": ["s"]})
    r = runs(query="&include_hidden=1")["s"]  # the run is out as a whole, its result is not rewritten
    assert (r["status"], r["failed"], r["ignored"]) == ("failed", 1, 0)


def test_seo_score():
    reset()
    parts = {"seo": {"weight": 10, "points": 6, "audits": {"is-crawlable": [4, 0]}}, "best-practices": {"weight": 5, "points": 5, "audits": {}}}
    scores = {"seo": 60, "best-practices": 100, "performance": 72}
    found = [("lighthouse", "low", "Blocked", "https://a.example/", "audit:is-crawlable")]
    run("new", found, suite="lighthouse", kpis={"scores": scores, "score_parts": parts})
    run("old", found, suite="lighthouse", kpis={"scores": scores})
    ignore([ids("new")[0]])
    got = runs("lighthouse")
    assert got["new"]["kpis"]["scores"] == {"seo": 100, "best-practices": 100, "performance": 72}
    assert got["old"]["kpis"]["scores"] == scores and seen("old") == []
    # Hidden on another page of the run: the score of the start page stays.
    other = [("lighthouse", "low", "Blocked", "https://a.example/imprint", "audit:is-crawlable")]
    run("pages", other, suite="lighthouse", kpis={"scores": scores, "score_parts": parts, "pages": [{"url": other[0][3], "scores": scores}]})
    ADMIN.api("/api/hide", {"scope": "finding", "ids": ids("pages")})
    got = runs("lighthouse")["pages"]
    assert (got["ignored"], got["kpis"]["scores"]) == (1, scores)


def test_visual_change_and_failed_scan():
    reset()
    run("v1", [("visual", "low", "Visual change", "https://a.example/", "\u039412")], suite="smoke")
    ignore(ids("v1"))
    run("v2", [("visual", "low", "Visual change", "https://a.example/", "\u039415")], suite="smoke")
    assert seen("v2") == []
    # A check that did not run must never look clean.
    run("e", [("zap", "high", "Page could not be audited", "", "error:HTTP_500"), ("nuclei", "info", "Scan incomplete", "", "scan-incomplete")])
    assert ignore(ids("e"))["reason"] == "ignore_not_possible" and len(seen("e")) == 2


def test_bad_input_and_rights():
    reset()
    run("r1", [CSP])
    for bad in (None, [], ["1"], [True], [0], [2**70], list(range(1, 1002)), "1"):
        assert ignore(bad)["reason"] == "ignore_bad_findings", bad
    assert ignore([10**9])["reason"] == "ignore_not_possible"
    assert rules("load")["reason"] == "ignore_bad_section"
    run("x", [("zap", "low", "'; DROP TABLE sqa_ignore; -- %s", "", "")])
    assert ignore(ids("x"), reason="'; %s")["status"] == "ok" and seen("x") == []
    anon, op = Client(), Client()
    assert anon.api("/api/ignore", {})[0] == 401 and anon.req("GET", "/api/ignore/list?section=security")[0].status == 401
    assert ADMIN.api("/api/ignore", {"ids": ids("r1")}, csrf=False)[0] == 403
    op.jar["sqa_dash"] = server.sign_session("7", 2**33, True)
    with fakecontrol.managed(server):
        assert op.api("/api/ignore", {"ids": ids("r1")})[:2] == (403, {"error": "read_only"})
        assert op.api("/api/ignore/undo", {"uuid": "x"})[0] == 403
        assert OWNER.api("/api/ignore", {"ids": ids("r1")})[1]["status"] == "ok"


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("ok", name)
