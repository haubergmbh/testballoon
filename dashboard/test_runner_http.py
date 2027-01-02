#!/usr/bin/env python3
"""HTTP tests for the local runner through a real in-process server + real Postgres.

Covers: domain proof (token, verify, fail-closed), job start gated by the proof, the internal runner API
(bearer, claim limit, heartbeat cancel, finish revokes the token), cancel, interrupted jobs at start,
qa jobs snapshot the library spec, and that the runner API is off without RUNNER_TOKEN.

Needs psycopg2, argon2-cffi and a scratch DB (PGHOST…); drops the `public` schema. Skips without
PGHOST unless REQUIRE_PG=1.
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

RTOKEN = "r" * 40
os.environ.update(
    {
        "SESSION_SECRET": "runner-test-secret",
        "DASH_ADMIN_EMAIL": "admin@example.com",
        "DASH_ADMIN_PASSWORD": "start-password-123",
        "RUNNER_TOKEN": RTOKEN,
        "RUNNER_PORT": "0",
    }
)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
from http.server import ThreadingHTTPServer  # noqa: E402

import resultqueries  # noqa: E402
import runnerq  # noqa: E402
import server  # noqa: E402
import speclib  # noqa: E402

server.EPOCH_CACHE_TTL = 0
PROOFS = {}  # url -> body served by the fake fetch


def fake_fetch(url):
    return (200, PROOFS[url]) if url in PROOFS else (404, "")


real_fetch = server.proof_fetch
server.proof_fetch = fake_fetch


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
_rapi = ThreadingHTTPServer(("127.0.0.1", 0), server.RunnerHandler)
RPORT = _rapi.server_address[1]
threading.Thread(target=_rapi.serve_forever, daemon=True).start()


class Client:
    def __init__(self):
        self.jar = {}

    def req(self, method, path, form=None, headers=None, body=None, port=None):
        h = dict(headers or {})
        if self.jar:
            h["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.jar.items())
        if form is not None:
            body = urlencode(form)
            h["Content-Type"] = "application/x-www-form-urlencoded"
        c = http.client.HTTPConnection("127.0.0.1", port or PORT, timeout=30)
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

    def api(self, path, body=None):
        r, data = self.req("POST", path, body=json.dumps(body or {}), headers={"Content-Type": "application/json", "X-SQA-CSRF": "1"})
        return r.status, (json.loads(data) if data.startswith("{") else data)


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


def runner(path, body=None, token=RTOKEN):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    r, data = Client().req("POST", path, body=json.dumps(body or {}), headers=h, port=RPORT)
    return r.status, json.loads(data)


def verify(domain):
    _, tok = ADMIN.api("/api/target/token", {"domain": domain})
    PROOFS[f"https://{domain}/tb-uuid.txt"] = tok["token"] + "\n"
    return ADMIN.api("/api/target/verify", {"domain": domain})


def drain():
    with db() as c, c.cursor() as cur:
        cur.execute("UPDATE runner_job SET status = 'done', token_hash = NULL WHERE status IN ('queued', 'running')")


def test_01_anonymous_and_csrf():
    r, _ = Client().req("POST", "/api/runner/jobs", body="{}", headers={"X-SQA-CSRF": "1"})
    assert r.status == 401
    r, _ = ADMIN.req("POST", "/api/runner/jobs", body="{}")
    assert r.status == 403


def test_02_proof_fail_closed_then_ok():
    _, tok = ADMIN.api("/api/target/token", {"domain": "App.Example.com"})
    assert tok["domain"] == "app.example.com" and re.fullmatch(r"[0-9a-f]{40}", tok["token"])
    assert ADMIN.api("/api/target/verify", {"domain": "app.example.com"}) == (200, {"domain": "app.example.com", "verified": False})
    PROOFS["https://app.example.com/tb-uuid.txt"] = "wrong"
    assert ADMIN.api("/api/target/verify", {"domain": "app.example.com"})[1]["verified"] is False
    assert verify("app.example.com")[1]["verified"] is True
    assert ADMIN.api("/api/target/verify", {"domain": "10.0.0.1"})[0] == 400
    _, lst = ADMIN.api("/api/target/list")
    assert [t["domain"] for t in lst["targets"]] == ["app.example.com"] and lst["targets"][0]["verified_at"]
    assert lst["targets"][0]["token"] == tok["token"]  # stays readable after the check


def test_02a_status_of_the_proof():
    """An error page is an answer with its status, no answer at all is 0: runnerq.check_proof() treats them differently."""
    opener = server._PROOF_OPENER

    class Site:
        def open(self, request, timeout):
            if isinstance(self.answer, int):
                raise server.urllib.error.HTTPError(request.full_url, self.answer, "", {}, None)
            raise self.answer

    server._PROOF_OPENER = site = Site()
    try:
        for site.answer, status in ((404, 404), (500, 500), (302, 302), (TimeoutError(), 0), (server.urllib.error.URLError(OSError()), 0)):
            assert real_fetch("https://app.example.com/tb-uuid.txt") == (status, ""), site.answer
    finally:
        server._PROOF_OPENER = opener


def test_02b_domains_are_filterable_before_the_first_run():
    with db() as c, c.cursor() as cur:
        cur.execute("INSERT INTO dash_target (domain) VALUES ('unproven.example')")
    r, data = ADMIN.req("GET", "/api/sites")
    assert r.status == 200 and json.loads(data) == [{"site": s, "runs": 0, "hidden": 0, "last": None} for s in ("app.example.com", "unproven.example")], data
    with db() as c, c.cursor() as cur:
        cur.execute("DELETE FROM dash_target WHERE domain = 'unproven.example'")


def test_02b1_outage_has_its_own_reason():
    """A start during an outage is refused, but not with "not proven": the proof is still there."""
    start = {"kind": "a11y", "target_url": "https://app.example.com/"}
    with db() as c, c.cursor() as cur:
        cur.execute("UPDATE dash_target SET verified_at = now() - interval '1 hour', checked_at = now() - interval '1 hour'")
    server.proof_fetch = lambda url: (500, "")
    try:
        assert ADMIN.api("/api/runner/start", start) == (400, {"error": "proof_silent"})
        assert ADMIN.api("/api/target/verify", {"domain": "app.example.com"})[1] == {"domain": "app.example.com", "verified": False, "silent": True}
        row = ADMIN.api("/api/target/list")[1]["targets"][0]
        assert row["verified_at"] and row["silent"] is True
        # The start dialog asks for a fresh state: an outage nobody has met yet shows there already.
        with db() as c, c.cursor() as cur:
            cur.execute("UPDATE dash_target SET checked_at = verified_at")
        assert "silent" not in ADMIN.api("/api/target/list")[1]["targets"][0]
        assert ADMIN.api("/api/target/list", {"fresh": True})[1]["targets"][0]["silent"] is True
        server.proof_fetch = lambda url: (404, "")
        assert ADMIN.api("/api/runner/start", start) == (400, {"error": "ownership_unverified"})
        assert ADMIN.api("/api/target/verify", {"domain": "app.example.com"})[1] == {"domain": "app.example.com", "verified": False}
    finally:
        server.proof_fetch = fake_fetch
    assert verify("app.example.com")[1]["verified"] is True
    assert "silent" not in ADMIN.api("/api/target/list")[1]["targets"][0]


def test_02b2_open_source_has_one_domain():
    assert ADMIN.api("/api/target/list")[1]["limit"] == 1
    assert verify("second.example") == (400, {"error": "domain_limit"})
    body = {"kind": "a11y", "target_url": "https://second.example/"}
    assert ADMIN.api("/api/runner/start", body) == (400, {"error": "domain_limit"})
    assert [t["domain"] for t in ADMIN.api("/api/target/list")[1]["targets"]] == ["app.example.com"]  # nothing stored
    # Changing the domain: remove, then prove the other one. The first may come back the same way.
    assert ADMIN.api("/api/target/remove", {"domain": "app.example.com"}) == (200, {"status": "ok"})
    assert ADMIN.api("/api/target/remove", {"domain": "app.example.com"})[0] == 404
    third = {**body, "target_url": "https://third.example/"}
    assert ADMIN.api("/api/runner/start", third) == (400, {"error": "ownership_unverified"})
    assert verify("second.example")[1]["verified"] is True
    assert ADMIN.api("/api/target/remove", {"domain": "second.example"})[0] == 200
    ADMIN.api("/api/target/remove", {"domain": "third.example"})
    assert verify("app.example.com")[1]["verified"] is True
    # Without the limit (a plugin raised it): any number.
    with db() as c:
        assert runnerq.check_proof(c, "second.example", fake_fetch, 0, None) is True
        runnerq.remove_target(c, "second.example")


def test_02c_news():
    assert Client().req("GET", "/api/news")[0].status == 401
    seen = []
    body = json.dumps({"version": 1, "items": [{"id": "1", "published": "2026-12-26T08:00:00Z", "title": {"en": "Hi"}, "body": {}, "link": ""}]})
    server.NEWS = server.newsfeed.Feed(lambda url, limit: (seen.append(url), (200, body))[1])
    server.DASH_NEWS_URL = "off"
    assert json.loads(ADMIN.req("GET", "/api/news")[1]) == {"items": []} and not seen
    server.DASH_NEWS_URL = ""
    assert json.loads(ADMIN.req("GET", "/api/news")[1])["items"][0]["title"]["de"] == "Hi"
    assert seen == ["https://app.testballoon.com/local/tbnews/feed.php/os.json"]


def test_03_start_needs_proven_domain():
    st, res = ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "https://other.example/"})
    assert (st, res["error"]) == (400, "domain_limit")
    st, res = ADMIN.api("/api/runner/start", {"kind": "zap", "target_url": "https://app.example.com/"})
    assert (st, res["error"]) == (400, "invalid_kind")
    st, res = ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "http://app.example.com/"})
    assert (st, res["error"]) == (400, "invalid_url")
    st, res = ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "https://app.example.com/"})
    assert st == 200 and res["status"] == "queued", res
    drain()


def test_04_runner_api_bearer():
    assert runner("/internal/runner/claim", token="")[0] == 401
    assert runner("/internal/runner/claim", token="x" * 40)[0] == 401
    r, _ = Client().req("GET", "/internal/runner/claim", port=RPORT)
    assert r.status == 404
    # The public listener never serves the internal API.
    r, _ = Client().req("POST", "/internal/runner/claim", body="{}", headers={"Authorization": "Bearer " + RTOKEN}, port=PORT)
    assert r.status == 404


def test_05_claim_limit_heartbeat_finish():
    a = ADMIN.api("/api/runner/start", {"kind": "basecheck", "target_url": "https://app.example.com/"})[1]
    b = ADMIN.api("/api/runner/start", {"kind": "lighthouse", "target_url": "https://app.example.com/x"})[1]
    st, out = runner("/internal/runner/claim")
    assert st == 200 and out["job"]["uuid"] == a["uuid"] and out["job"]["run_uuid"] == a["run_uuid"]
    assert out["write_token"] and out["heartbeat_s"] == runnerq.HEARTBEAT_S
    # OS: one at a time.
    assert runner("/internal/runner/claim") == (200, {"job": None})
    with db() as c:
        assert runnerq.token_job(c, out["write_token"])["run_uuid"] == a["run_uuid"]
    assert runner("/internal/runner/heartbeat", {"uuid": a["uuid"]}) == (200, {"cancel": False})
    assert ADMIN.api("/api/runner/cancel", {"uuid": a["uuid"]}) == (200, {"status": "cancelling"})
    assert runner("/internal/runner/heartbeat", {"uuid": a["uuid"]}) == (200, {"cancel": True})
    assert runner("/internal/runner/finish", {"uuid": a["uuid"], "ok": False, "error_code": "cancelled"})[0] == 200
    with db() as c:
        assert runnerq.token_job(c, out["write_token"]) is None
    assert runner("/internal/runner/heartbeat", {"uuid": a["uuid"]})[0] == 409
    assert runner("/internal/runner/finish", {"uuid": a["uuid"], "ok": True})[0] == 409
    # Queued job: cancel at once.
    assert ADMIN.api("/api/runner/cancel", {"uuid": b["uuid"]}) == (200, {"status": "cancelled"})
    _, jobs = ADMIN.api("/api/runner/jobs")
    states = {j["uuid"]: (j["status"], j["error_code"]) for j in jobs["jobs"]}
    assert states[a["uuid"]] == ("cancelled", "cancelled") and states[b["uuid"]] == ("cancelled", "cancelled")
    assert jobs["concurrency"] == 1 and "token_hash" not in json.dumps(jobs)
    assert all("params" not in j for j in jobs["jobs"])


def test_06_limits_raised_one_by_one():
    prev = server.PLUGINS

    class _Ent(server._NoPlugins):
        edition = "enterprise"
        raised = {}

        def limit(self, name, licensed=True):
            return self.raised.get(name, server._NoPlugins.limit(name))

    server.PLUGINS = _Ent()
    try:
        for _ in range(5):
            ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "https://app.example.com/"})
        got = [runner("/internal/runner/claim")[1]["job"] for _ in range(5)]
        assert sum(1 for j in got if j) == 1  # some plugin alone raises nothing
        _Ent.raised = {"parallel_runs": 9}
        got += [runner("/internal/runner/claim")[1]["job"] for _ in range(5)]
        assert sum(1 for j in got if j) == runnerq.MAX_CONCURRENCY
        assert verify("second.example") == (400, {"error": "domain_limit"})
        _Ent.raised = {"domains": None}
        assert ADMIN.api("/api/target/list")[1]["limit"] is None and verify("second.example")[1]["verified"] is True
        assert ADMIN.api("/api/target/remove", {"domain": "second.example"})[0] == 200
    finally:
        server.PLUGINS = prev
        drain()


def test_07_qa_snapshots_library_spec():
    with db() as c:
        spec = speclib.save(
            c,
            "Login",
            "import { test } from '@playwright/test';\ntest('x', async ({ page }) => { await page.goto('/'); });\n",
            "custom",
            "local:1",
            target="app.example.com",
        )
    st, res = ADMIN.api("/api/runner/start", {"kind": "qa", "spec_uuid": spec})
    assert st == 200, res
    with db() as c:
        speclib.archive(c, spec)
    _, out = runner("/internal/runner/claim")
    assert out["job"]["kind"] == "qa" and out["job"]["target_url"] == "https://app.example.com"
    assert out["job"]["params"]["spec_uuid"] == spec and "page.goto" in out["job"]["params"]["spec"]
    assert (out["job"]["params"]["capture"], out["job"]["params"]["max_urls"]) == (True, 50)
    st, res = ADMIN.api("/api/runner/start", {"kind": "qa", "spec_uuid": spec})
    assert (st, res["error"]) == (400, "sqaspec_notfound")
    drain()
    # An explicit https target keeps the spec snapshot too.
    with db() as c:
        spec2 = speclib.save(c, "Home", "import { test } from '@playwright/test';\ntest('h', async () => {});\n", "custom", "local:1")
    st, res = ADMIN.api("/api/spec/update", {"spec_uuid": spec2, "screenshots": False})
    assert st == 200, res
    ADMIN.api("/api/runner/start", {"kind": "qa", "spec_uuid": spec2, "target_url": "https://app.example.com/shop"})
    _, out = runner("/internal/runner/claim")
    assert out["job"]["target_url"] == "https://app.example.com/shop" and out["job"]["params"]["spec_uuid"] == spec2
    assert out["job"]["params"]["capture"] is False
    with db() as c, c.cursor() as cur:
        cur.execute("INSERT INTO qa_runs (run_uuid, suite, status) VALUES (%s, 'custom', 'passed')", (out["job"]["run_uuid"],))
        cur.execute(f"SELECT capture FROM (SELECT {resultqueries.RUN_COLS} FROM qa_runs WHERE run_uuid = %s) r", (out["job"]["run_uuid"],))
        assert cur.fetchone() == ("false",)
        cur.execute(f"SELECT choice FROM (SELECT {resultqueries.RUN_COLS} FROM qa_runs WHERE run_uuid = %s) r", (out["job"]["run_uuid"],))
        assert cur.fetchone() == (f"saved:{spec2}",)
        for kind, params, choice in (
            ("scan", {"mode": "active"}, "active"),
            ("scan", {"mode": "gentle"}, "gentle"),
            ("qa", {"suite": "scope", "urls": []}, "pages"),
            ("qa", {"suite": "scope", "roles": ["student"]}, "released"),
            ("qa", {"suite": "scope", "roles": ["student", "teacher"]}, "roles"),
            ("qa", {"crawl": True}, "follow"),
            ("qa", {"crawl": True, "shots": True}, "shots"),
            ("qa", {"suite": "smoke"}, "standard"),
            ("qa", {}, None),
            ("a11y", {}, None),
            ("a11y", {"roles": ["student"]}, "area"),
        ):
            cur.execute(f"SELECT {resultqueries.STARTED_SQL} FROM (SELECT %s AS kind, %s::jsonb AS params) j", (kind, json.dumps(params)))
            assert cur.fetchone() == (choice,), (kind, params)
        cur.execute("DELETE FROM qa_runs WHERE run_uuid = %s", (out["job"]["run_uuid"],))
    drain()


def test_07b_qa_claim_carries_identity_not_stored():
    import configlib

    saved = server.DASH_CRED_KEY
    server.DASH_CRED_KEY = bytes(32)
    try:
        with db() as c:
            configlib.put_cred(c, "shopper", "s@x", "", "pw-123", server.DASH_CRED_KEY, "1", "app.example.com")
            spec = speclib.save(
                c,
                "Login",
                "import { test } from '@playwright/test';\ntest('l', async () => {});\n",
                "custom",
                "local:1",
                target="app.example.com",
                source_meta={"default_identities": ["role:teacher", "cred:shopper"]},
            )
        st, res = ADMIN.api("/api/runner/start", {"kind": "qa", "spec_uuid": spec})
        assert st == 200, res
        with db() as c, c.cursor() as cur:
            cur.execute("SELECT params::text FROM runner_job WHERE uuid = %s", (res["uuid"],))
            assert "pw-123" not in cur.fetchone()[0]
        _, out = runner("/internal/runner/claim")
        assert out["job"]["identity"] == {
            "username": "s@x",
            "password": "pw-123",
            "identities": [{"label": "teacher"}, {"label": "shopper", "username": "s@x", "password": "pw-123", "target_app": ""}],
        }
        st, jobs = ADMIN.api("/api/runner/jobs", {})
        assert "pw-123" not in json.dumps(jobs)
        drain()
    finally:
        server.DASH_CRED_KEY = saved


def test_07c_section_buttons_use_the_local_runner():
    with db() as c, c.cursor() as cur:
        cur.execute("UPDATE sqa_spec SET status = 'archived'")
    start = {"target_url": "https://app.example.com/"}
    for kind, job_kind in (("accessibility", "a11y"), ("lighthouse", "lighthouse"), ("security", "basecheck")):
        st, res = ADMIN.api("/api/run/start", {"kind": kind, **start})
        assert st == 200 and res["status"] == "queued" and res["kind"] == kind, res
        job = runner("/internal/runner/claim")[1]["job"]
        assert (job["kind"], job["run_uuid"]) == (job_kind, res["task_uuid"])
        st, poll = ADMIN.api("/api/run/status", {"task_uuid": res["task_uuid"]})
        assert (st, poll["task_status"], poll["terminal"]) == (200, "running", False)
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": kind != "security", "error_code": "timeout"})
        poll = ADMIN.api("/api/run/status", {"task_uuid": res["task_uuid"]})[1]
        assert poll["terminal"] and poll["ok"] is (kind != "security")
    row = ADMIN.api("/api/run/list")[1]["runs"][0]
    assert (row["kind"], row["status"], row["error_code"]) == ("security", "failed", "timeout")
    # A test that waits behind another one says so.
    first, second = (ADMIN.api("/api/run/start", {"kind": k, **start})[1]["task_uuid"] for k in ("accessibility", "security"))
    lines = lambda: {r["task_uuid"]: r["line"] for r in ADMIN.api("/api/run/list")[1]["runs"]}  # noqa: E731
    assert lines()[second] is None
    jobs = [runner("/internal/runner/claim")[1]["job"]]
    saved, server.runnerq.MAX_CONCURRENCY = server.runnerq.MAX_CONCURRENCY, 1
    try:
        assert (lines()[first], lines()[second]) == (None, {"place": 1, "behind": "accessibility"})
    finally:
        server.runnerq.MAX_CONCURRENCY = saved
    for _ in range(2):
        runner("/internal/runner/finish", {"uuid": jobs[-1]["uuid"], "ok": True})
        jobs.append(runner("/internal/runner/claim")[1]["job"])
    # The domain proof and the kinds are enforced here too.
    for body, reason in (
        ({"kind": "accessibility", "target_url": "https://other.example/"}, "domain_limit"),
        ({"kind": "scope", **start}, "invalid_kind"),
        ({"kind": "performance", **start, "load": {"threads": 5, "duration": 60}}, "confirm_missing"),
        ({"kind": "performance", **start, "confirm": True}, "bad_load"),
        ({"kind": "performance", **start, "confirm": True, "load": {"threads": 101, "duration": 60}}, "bad_load"),
        ({"kind": "performance", **start, "confirm": True, "load": {"threads": 5, "duration": 601}}, "bad_load"),
        ({"kind": "performance", "target_url": "https://other.example/", "confirm": True, "load": {"threads": 5, "duration": 60}}, "domain_limit"),
        ({"kind": "qa", **start, "spec_uuid": "nope"}, "sqaspec_notfound"),
    ):
        assert ADMIN.api("/api/run/start", body) == (200, {"status": "rejected", "reason": reason})
    res = ADMIN.api("/api/run/start", {"kind": "lighthouse", **start})[1]
    assert ADMIN.api("/api/run/cancel", {"task_uuid": res["task_uuid"]})[1]["status"] == "cancelled"
    assert ADMIN.api("/api/run/cancel", {"task_uuid": res["task_uuid"]})[1]["reason"] == "not_cancellable"
    assert ADMIN.api("/api/run/status", {"task_uuid": "nope"})[0] == 404
    assert Client().api("/api/run/start", {"kind": "lighthouse", **start})[0] == 401


def test_07c2_local_runs_apply_the_stored_settings():
    start = {"target_url": "https://app.example.com/"}
    drain()
    lh = {"form_factor": "desktop", "categories": ["seo"], "budgets": {"seo": 90, "cls": None}}
    for kind, config in (("accessibility", {"preset": "wcag22aa"}), ("lighthouse", lh)):
        assert ADMIN.api("/api/sqa-config/write", {"kind": kind, "config": config})[1] == {"status": "ok"}
    want = {
        "accessibility": {"preset": "wcag22aa", "max_urls": 20, "limit_s": 1020},
        "lighthouse": {"form_factor": "desktop", "categories": ["seo"], "budgets": {"seo": 90}, "max_urls": 10, "limit_s": 1020},
        "security": {},
    }
    try:
        for kind, params in want.items():
            res = ADMIN.api("/api/run/start", {"kind": kind, **start})[1]
            assert res["status"] == "queued", res
            job = runner("/internal/runner/claim")[1]["job"]
            assert (job["run_uuid"], job["params"]) == (res["task_uuid"], params)
            runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
    finally:
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM sqa_setting")


def test_07c2b_pages_found_by_the_run():
    start = {"target_url": "https://app.example.com/"}
    assert ADMIN.api("/api/sqa-config/read", {"kind": "lighthouse"})[1]["meta"]["max_pages"] == 50
    drain()
    limit, server.PLUGINS.limit = server.PLUGINS.limit, lambda name, *a: 200 if name == "crawl_pages" else limit(name, *a)
    try:
        assert ADMIN.api("/api/sqa-config/read", {"kind": "lighthouse"})[1]["meta"]["max_pages"] == 200
        assert ADMIN.api("/api/sqa-config/write", {"kind": "accessibility", "config": {"max_pages": 5, "max_depth": 2}})[1] == {"status": "ok"}
        exclude = lambda text, domain="app.example.com": ADMIN.api("/api/pages/exclude", {"domain": domain, "text": text})  # noqa: E731
        assert exclude("/old/*\nhttps://app.example.com/print\nintern/*\n/*\nhttps://other.example/x")[1] == {
            "status": "ok",
            "exclude": ["/old/*", "/print", "/intern/*"],
            "refused": ["/*", "https://other.example/x"],
        }
        assert exclude("/x", "other.example")[0] == 400 and Client().api("/api/pages/exclude", {"domain": "app.example.com", "text": ""})[0] == 401
        assert exclude("/old/*")[1]["exclude"] == ["/old/*"]
        data = json.loads(ADMIN.req("GET", "/api/pages")[1])
        assert (data["exclude"]["app.example.com"], data["finds"]) == (["/old/*"], True)
        for kind, most in (("lighthouse", 10), ("accessibility", 5)):
            ADMIN.api("/api/run/start", {"kind": kind, **start})
            job = runner("/internal/runner/claim")[1]["job"]
            assert (job["params"]["max_urls"], job["params"]["limit_s"]) == (
                most,
                max(server.RUNNER_TIMEOUT_S, 120 + most * server.pagelib.PAGE_S[job["kind"]]),
            )
            assert (job["params"]["exclude"], job["params"].get("max_depth")) == (["/old/*"], 2 if kind == "accessibility" else None)
            runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        crawl = server.area_params(
            "qa", "https://app.example.com", {"urls": ["https://app.example.com/a"], "roles": ["student"], "crawl": {"max_urls": 50, "max_depth": 1}}
        )
        assert (crawl["max_urls"], crawl["max_depth"], crawl["exclude"]) == (50, 1, ["/old/*"])
    finally:
        server.PLUGINS.limit = limit
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM site_exclude")
            cur.execute("DELETE FROM sqa_setting")


def test_07c3_small_load_test_on_the_own_runner():
    drain()
    start = {"kind": "performance", "target_url": "https://app.example.com/kurse?id=2", "confirm": True, "load": {"threads": 5, "duration": 60}}
    res = ADMIN.api("/api/run/start", start)[1]
    assert res["status"] == "queued" and res["kind"] == "performance", res
    out = runner("/internal/runner/claim")[1]
    job = out["job"]
    assert job["kind"] == "loadtest" and job["params"] == {
        "threads": 5,
        "duration": 60,
        "rampup": 10,
        "zones": ["local"],
        "zone": "local",
        "path": "/kurse?id=2",
        "plan": "",
    }
    sample = {"t": 2, "span_ms": 2000, "users": 5, "requests": 9, "errors": 0, "avg_ms": 40, "codes": {"2xx": 9}}
    with db() as c:
        assert server.loadlib.save_live(c, job["run_uuid"], "local", [sample], job["params"]) == 1
    r, data = ADMIN.req("GET", "/api/load/live?run=" + job["run_uuid"])
    live = json.loads(data)
    assert (r.status, live["status"], live["target"], [s["requests"] for s in live["samples"]]) == (200, "running", "app.example.com", [9])
    row = ADMIN.api("/api/run/list")[1]["runs"][0]
    assert (row["kind"], row["status"]) == ("performance", "running")
    assert ADMIN.api("/api/run/cancel", {"task_uuid": job["run_uuid"]})[1]["status"] == "cancelling"  # it runs, so it ends soon
    assert ADMIN.api("/api/run/list")[1]["runs"][0]["cancelling"] is True
    runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})


def test_07c4_load_test_from_zones_goes_to_the_engine():
    drain()
    start = {
        "kind": "performance",
        "target_url": "https://app.example.com/kurse?id=2",
        "confirm": True,
        "load": {"threads": 40, "rampup": 0, "duration": 60, "zones": ["ash", "nbg1"], "path": "/kurse?id=2"},
    }
    assert ADMIN.api("/api/run/start", start)[1] == {"status": "rejected", "reason": "zone_unavailable"}  # no engine
    assert ADMIN.api("/api/run/start", {**start, "confirm": "yes"})[1] == {"status": "rejected", "reason": "confirm_missing"}
    assert json.loads(ADMIN.req("GET", "/api/load/zones")[1])["zones"] == []
    asked = []

    class Engine:
        refuse = ""

        def start_choice(self):
            return {"zones": [{"zone": "ash", "ready": True, "on_demand": False}], "max_sources": 3, "max_sources_zone": 1}

        def start_load(self, userid, load, domain):
            asked.append((load["zones"], domain))
            if self.refuse:
                raise server.loadlib.LoadError(self.refuse)
            return "run-z"

    class Plugins(type(server.PLUGINS)):
        control = object()
        one = Engine()

        @staticmethod
        def engine():
            return Plugins.one

    keep = server.PLUGINS, server.ENGINE
    server.ENGINE = Plugins.one
    try:
        assert json.loads(ADMIN.req("GET", "/api/load/zones")[1])["zones"]
        server.PLUGINS, server.ENGINE = Plugins(), None  # managed: that of the plugin
        assert json.loads(ADMIN.req("GET", "/api/load/zones")[1])["zones"][0]["zone"] == "ash"
        server.PLUGINS, server.ENGINE = keep[0], Plugins.one
        res = ADMIN.api("/api/run/start", start)[1]
        assert (res["status"], res["task_uuid"], asked) == ("queued", "run-z", [(["ash", "nbg1"], "app.example.com")]), res
        Plugins.one.refuse = "no_credit"
        assert ADMIN.api("/api/run/start", start)[1] == {"status": "rejected", "reason": "no_credit"}
        # A small one stays on the own runner.
        assert ADMIN.api("/api/run/start", {**start, "load": {"threads": 5, "duration": 60}})[1]["status"] == "queued" and len(asked) == 2
    finally:
        server.PLUGINS, server.ENGINE = keep
    drain()


def test_07c5_connection_to_the_engine_is_set_by_the_admin():
    state = {"available": True, "url": "https://engine.testballoon.com", "connected": False, "unreadable": False}
    assert json.loads(ADMIN.req("GET", "/api/engine")[1]) == state
    assert ADMIN.api("/api/engine/save", {"url": state["url"], "token": "x"}) == (400, {"error": "bad_token"})
    assert ADMIN.api("/api/engine/save", ["x"])[0] == 400
    assert ADMIN.api("/api/engine/delete", {}) == (200, {k: v for k, v in state.items() if k != "available"})
    assert Client().req("GET", "/api/engine")[0].status == 401 and Client().api("/api/engine/delete")[0] == 401
    server.PLUGINS.control = object()  # managed: the plugin brings the engine
    try:
        assert json.loads(ADMIN.req("GET", "/api/engine")[1]) == {"available": False}
        assert ADMIN.api("/api/engine/save", {"url": state["url"], "token": "tbe_" + "a" * 43})[0] == 404
    finally:
        server.PLUGINS.control = None


def test_07d_run_set_queues_checks_and_saved_tests_once():
    code = "import { test } from '@playwright/test';\ntest('x', async () => {});\n"
    with db() as c, c.cursor() as cur:
        cur.execute("UPDATE sqa_spec SET status = 'archived'")
        own = speclib.save(c, "Own", code, "custom", "local:1", target="app.example.com")
        free = speclib.save(c, "Free", code, "custom", "local:1")
        other = speclib.save(c, "Other", code, "custom", "local:1", target="other.example")
        begins = code.replace("async () => {}", "async ({ page }) => { await page.goto('https://other.example/x'); }")
        elsewhere = speclib.save(c, "Starts elsewhere", begins, "imported", "local:1")
    url = {"target_url": "https://app.example.com/"}
    res = ADMIN.api("/api/run-set/start", url)[1]
    kinds = ["security", "accessibility", "lighthouse", "qa", "qa"]
    assert res["status"] == "queued" and [t["kind"] for t in res["tasks"]] == kinds and res["skipped"] == [], res
    with db() as c:
        assert {j["params"]["spec_uuid"] for j in runnerq.list_jobs(c, 5) if j["kind"] == "qa"} == {own, free}
    for spec in (other, elsewhere):  # never against another website, whoever asks
        refused = {"status": "rejected", "reason": "test_other_site"}
        assert ADMIN.api("/api/run/start", {**url, "kind": "qa", "spec_uuid": spec})[1] == refused
        assert server.start_unattended("qa", url["target_url"], "scheduled", spec_uuid=spec) == {"runs": [], "reason": "test_other_site"}
    again = ADMIN.api("/api/run-set/start", url)[1]
    assert again["tasks"] == [] and [s["reason"] for s in again["skipped"]] == ["duplicate"] * 5
    drain()
    assert ADMIN.api("/api/run-set/start", {"target_url": "https://other.example/"})[1] == {"status": "rejected", "reason": "domain_limit"}
    assert ADMIN.api("/api/run-set/start", {})[1] == {"status": "rejected", "reason": "invalid_url"}


def test_07d2_entered_pages_in_every_section():
    saved, server.DASH_CRED_KEY = server.DASH_CRED_KEY, bytes(32)
    home, course, shop = ("https://app.example.com" + p for p in ("/", "/course/view.php?id=2", "/shop"))

    def claimed(body):
        res = ADMIN.api("/api/run/start", {"target_url": home, **body})[1]
        assert res["status"] == "queued", res
        job = runner("/internal/runner/claim")[1]["job"]
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        return job

    try:
        drain()
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM site_page")
            cur.execute("DELETE FROM sqa_cred")
        assert claimed({"kind": "qa", "suite": "pages"})["params"]["urls"] == [home]  # the start page always belongs to the list
        text = f"{course}#section-1\n{shop} {shop}\nhttp://app.example.com/a\nhttps://other.example/\njavascript:alert(1)\nhttps://u:p@app.example.com/"
        res = ADMIN.api("/api/pages/add", {"text": text})[1]
        assert (res["added"], len(res["refused"])) == (2, 4), res
        assert ADMIN.api("/api/pages/add", {"text": shop})[1]["added"] == 0
        r, data = ADMIN.req("GET", "/api/pages")
        assert r.status == 200 and [p["url"] for p in json.loads(data)["pages"]] == [course, shop]
        for kind in ("accessibility", "lighthouse", "security"):
            assert claimed({"kind": kind})["params"]["urls"] == [course, shop]
            assert "urls" not in claimed({"kind": kind, "pages": False})["params"]
        # One account signs in by itself, open source stores no second one.
        job = claimed({"kind": "qa", "suite": "pages"})
        assert (job["params"]["suite"], job["params"]["urls"], job.get("identity")) == ("scope", [home, course, shop], None)
        account = {"label": "tester", "username": "t@x", "password": "pw-456", "target_app": "moodle", "domain": "app.example.com"}
        assert ADMIN.api("/api/sqa-cred/write", account)[1]["status"] == "ok"
        assert ADMIN.api("/api/sqa-cred/write", {**account, "username": "t2@x"})[1]["status"] == "ok"  # editing stays possible
        assert ADMIN.api("/api/sqa-cred/write", {**account, "label": "second"})[1]["reason"] == "cred_limit"
        assert ADMIN.api("/api/sqa-cred/list", {})[1]["limit"] == 1
        job = claimed({"kind": "qa", "suite": "pages"})
        assert job["params"]["app"] == "moodle" and "pw-456" not in json.dumps(job["params"])
        assert (job["identity"]["identities"][0]["username"], job["identity"]["identities"][0]["password"]) == ("t2@x", "pw-456")
        assert "app" not in claimed({"kind": "qa", "suite": "pages", "cred": ""})["params"]
        assert claimed({"kind": "qa", "suite": "pages"})["params"]["capture"] is True
        assert claimed({"kind": "qa", "suite": "pages", "shots": False})["params"]["capture"] is False
        job = claimed({"kind": "accessibility"})  # opens the entered pages with the account too
        assert job["params"]["app"] == "moodle" and job["identity"]["identities"][0]["password"] == "pw-456"
        assert "identity" not in claimed({"kind": "accessibility", "pages": False}) and "identity" not in claimed({"kind": "lighthouse"})
        # The set of all checks tests the pages too, once.
        tasks = ADMIN.api("/api/run-set/start", {"target_url": home})[1]
        assert [t["kind"] for t in tasks["tasks"]].count("qa") >= 1
        assert ADMIN.api("/api/run-set/start", {"target_url": home})[1]["tasks"] == []
        drain()
        # Pages that runs found are offered, never taken over: no start page, no entered, failed, closed or foreign one.
        new, menu = "https://app.example.com/new", "https://app.example.com/menu?a=1"
        scores = {"seo": 90}
        kpis = {
            "pages": [
                {"url": new, "scores": scores},
                {"url": shop, "scores": scores},
                {"url": home, "scores": scores},
                {"url": "https://other.example/x", "scores": scores},
                {"url": new + "2", "scores": {}},
                {"url": new + "3", "scores": scores, "error": True},
                "x",
            ]
        }
        checks = [
            {"url": menu, "role": "", "state": "ok"},
            {"url": new + "4", "role": "student", "state": "ok"},
            {"url": new + "5", "role": "", "state": "closed"},
        ]
        capture = {
            "roles": {
                "pages": [
                    {"url": menu, "title": "Menu", "states": {"guest": "open"}},
                    {"url": new + "7", "title": "Course", "states": {"guest": "closed", "student": "open"}},
                    {"url": new + "8", "title": "No", "states": {"student": "closed"}},
                    {"url": "https://other.example/y", "title": "Foreign", "states": {"guest": "open"}},
                    {"url": new + "9", "states": 5},
                ]
            }
        }
        with db() as c, c.cursor() as cur:
            for uuid, suite, k, ch, hidden in (
                ("fp5", "scope", capture, None, False),
                ("fp1", "lighthouse", kpis, None, False),
                ("fp2", "accessibility", None, checks, False),
                ("fp3", "lighthouse", {"pages": [{"url": new + "6", "scores": scores}]}, None, True),
                ("fp4", "lighthouse", {"pages": 5}, {}, False),
            ):
                cur.execute(
                    "INSERT INTO qa_runs (run_uuid, suite, status, kpis, checks, hidden) VALUES (%s, %s, 'passed', %s, %s, %s)",
                    (uuid, suite, json.dumps(k), json.dumps(ch), hidden),
                )
        listed = lambda: json.loads(ADMIN.req("GET", "/api/pages")[1])  # noqa: E731
        urls = lambda key: [p["url"] for p in listed()[key]]  # noqa: E731
        assert [(p["url"], p.get("login")) for p in listed()["found"]] == [(menu, None), (new, None), (new + "7", True)]
        assert listed()["titles"] == {menu: "Menu", new + "7": "Course"}
        # Switches: a found page joins the list, a page switched off stays on it but is not checked.
        active = lambda pages, on: ADMIN.api("/api/pages/active", {"urls": pages, "active": on})  # noqa: E731
        assert active([menu, "https://other.example/x", 5], True)[1] == {"status": "ok", "changed": 1}
        assert active([shop], False)[1]["changed"] == 1 and active([shop], False)[1]["changed"] == 0
        assert urls("pages") == [course, menu] and urls("off") == [shop] and menu not in urls("found")
        assert [p.get("found") for p in listed()["pages"]] == [None, True]
        assert claimed({"kind": "security"})["params"]["urls"] == [course, menu]
        assert ADMIN.api("/api/pages/add", {"text": shop})[1]["added"] == 1 and urls("off") == []  # entered again = on again
        assert active("x", True)[0] == 400 and active([shop], "yes")[0] == 400
        assert Client().api("/api/pages/active", {"urls": [shop], "active": False})[0] == 401
        # For one website a path is enough, other websites are refused.
        res = ADMIN.api("/api/pages/add", {"text": "/a b.example.com/x //evil.example/", "domain": "app.example.com"})[1]
        assert (res["added"], res["refused"]) == (1, ["b.example.com/x", "//evil.example/"]), res
        assert ADMIN.api("/api/pages/add", {"text": "/a", "domain": "other.example"})[0] == 400
        assert ADMIN.api("/api/pages/remove", {"urls": [menu, "https://app.example.com/a"]})[1]["removed"] == 2
        assert ADMIN.api("/api/pages/remove", {"urls": [course, shop]})[1]["removed"] == 2
        # A removed page stays away although a run found it, until it is entered again. The start page cannot be removed.
        remove = lambda pages: ADMIN.api("/api/pages/remove", {"urls": pages})[1]["removed"]  # noqa: E731
        assert remove([new + "7", "https://other.example/x", home, 5]) == 1 and remove([new + "7"]) == 0
        assert urls("found") == [new] and urls("pages") == [] and urls("off") == []
        assert "urls" not in claimed({"kind": "security"})["params"]
        assert ADMIN.api("/api/pages/add", {"text": menu})[1]["added"] == 1 and urls("pages") == [menu]
        anonymous = Client()
        assert anonymous.req("GET", "/api/pages")[0].status == 401 and anonymous.api("/api/pages/add", {"text": shop})[0] == 401
    finally:
        server.DASH_CRED_KEY = saved
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM qa_runs WHERE run_uuid LIKE 'fp_'")
            cur.execute("DELETE FROM site_page")
            cur.execute("DELETE FROM sqa_cred")


def test_07d5_saved_test_once_per_identity():
    import configlib

    prev, saved = server.PLUGINS, server.DASH_CRED_KEY

    class _Ent(server._NoPlugins):
        edition = "enterprise"
        login_providers = (lambda domain, role: "otl-" + role if role == "student" else None,)
        context = {"login_endpoint": lambda domain: f"https://{domain}/local/testballoon/otl.php"}

    server.PLUGINS, server.DASH_CRED_KEY = _Ent(), os.urandom(32)
    try:
        drain()
        with db() as c:
            configlib.put_cred(c, "anna", "a@x", "moodle", "pw-789", server.DASH_CRED_KEY, domain="app.example.com")
            spec = speclib.save(
                c, "Who", "import { test } from '@playwright/test';\ntest('w', async () => {});\n", "custom", "local:1", target="app.example.com"
            )
        for ids, labels in ((["role:student", "cred:anna"], ["student", "anna"]), (["role:trainer"], ["trainer"]), ([], None)):
            assert ADMIN.api("/api/spec/update", {"spec_uuid": spec, "name": "Who", "identities": ids})[0] == 200
            assert ADMIN.api("/api/runner/start", {"kind": "qa", "spec_uuid": spec})[0] == 200
            job = runner("/internal/runner/claim")[1]["job"]
            identity = job.get("identity") or {}
            assert [i["label"] for i in identity.get("identities", [])] == (labels or []), identity
            if "cred:anna" in ids:
                assert identity["identities"][0]["otl_token"] == "otl-student" and identity["identities"][1]["password"] == "pw-789"
                assert (identity["username"], identity["password"]) == ("a@x", "pw-789")
            elif ids:
                assert identity == {"identities": [{"label": "trainer"}]}  # no login: the runner refuses
            assert "pw-789" not in json.dumps(job["params"])
            runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
    finally:
        server.PLUGINS, server.DASH_CRED_KEY = prev, saved
        with db() as c:
            configlib.delete_cred(c, "anna")


def test_07d4_released_area_once_per_role():
    prev, asked = server.PLUGINS, []

    class _Ent(server._NoPlugins):
        edition = "enterprise"
        login_providers = (lambda domain, role: asked.append((domain, role)) or "otl-" + role,)
        context = {"login_endpoint": lambda domain: f"https://{domain}/local/testballoon/otl.php"}

    urls = ["https://app.example.com/a", "https://evil.example.com/b", "https://app.example.com/c"]
    server.PLUGINS = _Ent()
    try:
        drain()
        res = server.start_unattended("qa", "https://app.example.com", "manual", urls=urls, max_urls=9, roles=["guest", "student", "trainer"])
        assert len(res["runs"]) == 1 and asked == []  # logins are short-lived: issued when the runner takes the job
        job = runner("/internal/runner/claim")[1]["job"]
        assert (job["params"]["urls"], job["params"]["roles"], job["params"]["suite"]) == ([urls[0], urls[2]], ["guest", "student", "trainer"], "scope")
        assert asked == [("app.example.com", "student"), ("app.example.com", "trainer")]
        assert job["identity"]["identities"][1] == {
            "label": "trainer",
            "otl_token": "otl-trainer",
            "otl_endpoint": "https://app.example.com/local/testballoon/otl.php",
        }
        assert "otl-" not in json.dumps(ADMIN.api("/api/runner/jobs", {})[1])
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        # Accessibility per role, and following links from the area.
        assert (
            len(server.start_unattended("accessibility", "https://app.example.com", "manual", urls=urls, max_urls=9, roles=["guest", "student"])["runs"]) == 1
        )
        job = runner("/internal/runner/claim")[1]["job"]
        assert (job["kind"], job["params"]["urls"], job["params"]["roles"]) == ("a11y", [urls[0], urls[2]], ["guest", "student"])
        assert [i["label"] for i in job["identity"]["identities"]] == ["student"] and job["timeout_s"] >= job["params"]["limit_s"]
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        crawl = {"max_urls": 200}
        assert (
            len(server.start_unattended("qa", "https://app.example.com", "manual", urls=urls, roles=["guest", "student", "trainer"], crawl=crawl)["runs"]) == 1
        )
        job = runner("/internal/runner/claim")[1]["job"]
        assert (job["params"]["crawl"], job["params"]["max_urls"], job["params"]["suite"], "capture" in job["params"]) == (True, 200, "scope", False)
        assert job["timeout_s"] == job["params"]["limit_s"] == 120 + 200 * 12 * 3
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        # After an update of the website: every check and its area, as a student.
        pairing = {"domain": "app.example.com", "target_uuid": ""}
        with db() as c, c.cursor() as cur:
            cur.execute("UPDATE sqa_spec SET status = 'archived'")
        assert len(server.start_for_website(pairing, "event:app_update", urls, "", 9)) == 4
        drain()
        # A request can never name pages or roles itself.
        body = {"kind": "qa", "target_url": "https://app.example.com/", "urls": urls, "roles": ["trainer"], "area": {"urls": urls}}
        assert ADMIN.api("/api/runner/start", body)[0] == 400
        server.PLUGINS = prev
        assert len(server.start_for_website(pairing, "event:app_update", urls, "", 9)) == 3  # open source: no logins, no area
    finally:
        server.PLUGINS = prev
        drain()


def test_07d5_crawl_with_a_stored_account():
    prev, saved = server.PLUGINS, server.DASH_CRED_KEY

    class _Ent(server._NoPlugins):
        edition = "enterprise"
        context = {"rights_endpoint": lambda domain: f"https://{domain}/local/testballoon/account.php"}

    server.PLUGINS, server.DASH_CRED_KEY = _Ent(), bytes(32)

    def start(cred):
        return server.start_unattended(
            "qa", "https://app.example.com", "manual", urls=["https://app.example.com/", "https://evil.example.com/"], crawl={"max_urls": 200, "cred": cred}
        )

    try:
        drain()
        assert start("tester") == {"runs": [], "reason": "no_login"}
        assert (
            ADMIN.api("/api/sqa-cred/write", {"label": "tester", "username": "t@x", "password": "pw-456", "target_app": "moodle", "domain": "app.example.com"})[
                1
            ]["status"]
            == "ok"
        )
        assert start("other")["reason"] == "no_login" and start("")["reason"] == "no_login"
        assert len(start("tester")["runs"]) == 1
        job = runner("/internal/runner/claim")[1]["job"]
        assert (job["params"]["urls"], job["params"]["app"], "roles" in job["params"]) == (["https://app.example.com/"], "moodle", False)
        account = job["identity"]["identities"][0]
        assert (account["password"], account["rights_endpoint"]) == ("pw-456", "https://app.example.com/local/testballoon/account.php")
        assert "pw-456" not in json.dumps(ADMIN.api("/api/runner/jobs", {})[1])
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        # A request can start no crawl itself.
        assert ADMIN.api("/api/runner/start", {"kind": "qa", "target_url": "https://app.example.com/", "crawl": {"max_urls": 9}})[0] == 400
    finally:
        server.PLUGINS, server.DASH_CRED_KEY = prev, saved
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM sqa_cred")
        drain()


def test_07d6_an_account_signs_in_on_its_own_website_only():
    import configlib

    prev, saved = server.PLUGINS, server.DASH_CRED_KEY

    class _Ent(server._NoPlugins):
        edition = "enterprise"

        def limit(self, name):
            return None if name in ("domains", "accounts") else super().limit(name)

    own, other = "app.example.com", "shop.example.com"
    server.PLUGINS, server.DASH_CRED_KEY = _Ent(), bytes(32)

    def start(domain, **body):
        res = ADMIN.api("/api/runner/start", {"target_url": f"https://{domain}/", **body})[1]
        if res.get("status") != "queued":
            return res.get("error") or res.get("reason")
        job = runner("/internal/runner/claim")[1]["job"]
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": True})
        return "pw-456" in json.dumps(job), "app" in job["params"]

    try:
        drain()
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM sqa_cred")
            cur.execute("INSERT INTO dash_target (domain, verified_at, checked_at) VALUES (%s, now(), now()) ON CONFLICT (domain) DO NOTHING", (other,))
            for domain in (own, other):
                cur.execute("INSERT INTO site_page (domain, url) VALUES (%s, %s)", (domain, f"https://{domain}/page"))
        account = {"label": "tester", "username": "t@x", "password": "pw-456", "target_app": "moodle", "domain": own}
        assert ADMIN.api("/api/sqa-cred/write", account)[1]["status"] == "ok"
        with db() as c:
            code = "import { test } from '@playwright/test';\ntest('w', async () => {});\n"
            spec = speclib.save(c, "Any site", code, "custom", "local:1", source_meta={"default_identities": ["cred:tester"]})
        for body in ({"kind": "qa", "suite": "pages"}, {"kind": "a11y"}):
            assert start(own, **body) == (True, True) and start(other, **body) == (False, False), body
        assert start(own, kind="lighthouse") == start(other, kind="lighthouse") == (False, False)
        assert start(own, kind="qa", suite="pages", cred="tester")[0] and start(other, kind="qa", suite="pages", cred="tester") == "account_other_site"
        assert start(own, kind="qa", spec_uuid=spec)[0] and start(other, kind="qa", spec_uuid=spec) == "account_other_site"
        crawl = {"urls": [f"https://{other}/"], "crawl": {"max_urls": 9, "cred": "tester"}}
        assert server.start_unattended("qa", f"https://{other}", "manual", **crawl) == {"runs": [], "reason": "account_other_site"}
        crawl["crawl"]["cred"] = None
        assert server.start_unattended("qa", f"https://{other}", "manual", **crawl) == {"runs": [], "reason": "no_login"}
        # A job that waited while the account changed hands over nothing either.
        with db() as c:
            for params in ({"cred": "tester", "app": "moodle"}, {"spec_uuid": spec}):
                assert "pw-456" not in json.dumps(server.job_identity(c, "qa", params, f"https://{other}/"))
                assert "pw-456" in json.dumps(server.job_identity(c, "qa", params, f"https://{own}/"))
                for kind in ("load", "lighthouse"):  # these never sign in with a stored account
                    assert server.job_identity(c, kind, params, f"https://{own}/") is None
            configlib.put_cred(c, "tester", "t@x", "moodle", "", None, "", "")  # its website is not known
        assert start(own, kind="qa", suite="pages") == (False, False) and start(own, kind="qa", spec_uuid=spec) == "account_other_site"
    finally:
        server.PLUGINS, server.DASH_CRED_KEY = prev, saved
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM sqa_cred")
            cur.execute("DELETE FROM site_page")
            cur.execute("DELETE FROM sqa_spec WHERE name = 'Any site'")
            cur.execute("DELETE FROM dash_target WHERE domain = %s", (other,))
        drain()


def test_07d3_a_long_list_gets_more_time():
    import pagelib

    urls = [f"https://app.example.com/{n}" for n in range(300)]
    assert pagelib.timeout("a11y", {"urls": urls}, 900) == 120 + 300 * 45
    assert pagelib.timeout("lighthouse", {"urls": urls[:2], "max_urls": 20}, 900) == pagelib.needed("lighthouse", {"max_urls": 20}) == 120 + 20 * 90
    assert pagelib.needed("a11y", {"max_urls": 1}) == 0 and pagelib.timeout("qa", {"max_urls": 20}, 900) == 900
    assert pagelib.timeout("loadtest", {"duration": 600}, 300) == 780 and pagelib.timeout("loadtest", {"duration": 60}, 900) == 900
    assert pagelib.timeout("a11y", {"urls": urls[:2]}, 900) == 900 and pagelib.timeout("loadtest", {}, 900) == 900


def test_07e_runner_status_card():
    drain()
    saved = dict(server.RUNNER_CONTACT)
    try:
        server.RUNNER_CONTACT["seen"] = None
        runner("/internal/runner/claim", token="x" * 40)  # a refused call is no sign of life
        assert ADMIN.api("/api/runner/jobs")[1]["runner"]["state"] == "down"
        ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "https://app.example.com/"})
        ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "https://app.example.com/"})
        job = runner("/internal/runner/claim")[1]["job"]
        card = ADMIN.api("/api/runner/jobs")[1]["runner"]
        assert (card["type"], card["state"], card["running"], card["queued"]) == ("local", "ok", 1, 1) and card["seen"]
        before = card["failed_24h"]
        runner("/internal/runner/finish", {"uuid": job["uuid"], "ok": False, "error_code": "timeout"})
        assert ADMIN.api("/api/runner/jobs")[1]["runner"]["failed_24h"] == before + 1
        assert [runnerq.contact_state(s) for s in (None, 0, 60, 61, 300, 301)] == ["down", "ok", "ok", "warn", "warn", "down"]
    finally:
        server.RUNNER_CONTACT.update(saved)
        drain()


def test_07f_service_status():
    def status():
        server._STATUS["body"] = None
        r, data = ADMIN.req("GET", "/api/status")
        assert r.status == 200, data
        doc = json.loads(data)
        return doc, {s["name"]: s for s in doc["services"]}

    assert Client().req("GET", "/api/status")[0].status == 401
    saved = dict(server.RUNNER_CONTACT)
    try:
        server.RUNNER_CONTACT.update(seen=None, stats={})
        server.STATUS_PROBES = {"web": "tcp://127.0.0.1:%d" % PORT, "runner": "tcp://127.0.0.1:1"}
        doc, svc = status()
        assert list(svc) == ["dashboard", "postgres", "ingest", "runner", "web"]
        assert svc["dashboard"]["state"] == svc["postgres"]["state"] == svc["web"]["state"] == "ok"
        assert svc["postgres"]["db_size"] > 0 and svc["postgres"]["connections"] >= 1 and svc["postgres"]["version"]
        assert svc["runner"] == {"name": "runner", "state": "down", "seen": None}  # it reports itself, never probed
        assert svc["ingest"] == {"name": "ingest", "state": "down", "seen": None}
        runner("/internal/runner/claim", {"stats": {"mem_used": 5, "cpu_pct": -1, "host": "10.0.0.5"}}, token="x" * 40)
        assert status()[1]["runner"]["state"] == "down"
        runner("/internal/runner/claim", {"stats": {"mem_used": 5, "cpu_pct": -1, "host": "10.0.0.5"}})
        now = server.time.time()
        with db() as c:
            server.servicestats.store(c, "ingest", {"mem_used": 7, "version": "v1"}, now)
        svc = status()[1]
        assert {k: v for k, v in svc["runner"].items() if k != "seen"} == {"name": "runner", "state": "ok", "mem_used": 5}
        assert (svc["ingest"]["state"], svc["ingest"]["mem_used"], svc["ingest"]["version"]) == ("ok", 7, "v1")
        with db() as c:
            server.servicestats.store(c, "ingest", {"mem_used": 7}, now - 120)
        svc = status()[1]
        assert svc["ingest"] == {"name": "ingest", "state": "warn", "seen": int(now - 120)}  # no old values
        # Database gone: still an answer, without any detail of the error.
        real, server.PG["port"] = server.PG["port"], 1
        try:
            doc = server._collect_status(now)
        finally:
            server.PG["port"] = real
        assert [(s["name"], s["state"]) for s in doc["services"][1:3]] == [("postgres", "down"), ("ingest", "unknown")]
        assert "127.0.0.1" not in json.dumps(doc) and "refused" not in json.dumps(doc)
    finally:
        server.RUNNER_CONTACT.update(saved)
        server.STATUS_PROBES = {}
        server._STATUS["body"] = None
        with db() as c, c.cursor() as cur:
            cur.execute("DELETE FROM dash_kv WHERE k = 'status:ingest'")


def test_08_restart_fails_running_jobs():
    ADMIN.api("/api/runner/start", {"kind": "a11y", "target_url": "https://app.example.com/"})
    job = runner("/internal/runner/claim")[1]["job"]
    with db() as c:
        assert runnerq.fail_interrupted(c) == 1
    _, jobs = ADMIN.api("/api/runner/jobs")
    assert [(j["status"], j["error_code"]) for j in jobs["jobs"] if j["uuid"] == job["uuid"]] == [("failed", "interrupted")]


def test_09_off_without_token_or_outside_external():
    prev = server.RUNNER_TOKEN
    server.RUNNER_TOKEN = ""
    try:
        assert ADMIN.api("/api/runner/jobs")[0] == 404
        assert runner("/internal/runner/claim", token="")[0] == 401
    finally:
        server.RUNNER_TOKEN = prev
    assert server.config_problem() is None


def test_10_live_log():
    with db() as c:
        run = runnerq.create(c, "a11y", "https://shop.example.com/", {}, "42", lambda d: True)["run_uuid"]
        server.steplib.save(c, run, [{"n": 1, "step": "login", "role": "trainer"}, {"n": 2, "step": "page", "page": "/", "i": 1, "of": 3}])
    ask = lambda q: ADMIN.req("GET", "/api/run/steps?run=" + q)  # noqa: E731
    r, data = ask(run)
    log = json.loads(data)
    assert (r.status, log["status"], [s["step"] for s in log["steps"]]) == (200, "queued", ["login", "page"])
    assert [s["n"] for s in json.loads(ask(run + "&after=1")[1])["steps"]] == [2]
    assert len(json.loads(ask(run + "&after=x")[1])["steps"]) == 2
    assert ask("unknown")[0].status == 404 and ask("%27")[0].status == 404
    # Stopped before it began: when and why stays readable, a query of the address does not.
    with db() as c:
        gone = runnerq.create(c, "a11y", "https://shop.example.com/a?token=x", {}, "42", lambda d: True)
        runnerq.cancel(c, gone["uuid"])
    log = json.loads(ask(gone["run_uuid"])[1])
    assert (log["status"], log["kind"], log["target"], log["error_code"], log["started"]) == (
        "cancelled",
        "accessibility",
        "https://shop.example.com/a",
        "cancelled",
        None,
    )
    assert log["created"] <= log["finished"]
    with db() as c:
        params = server.loadlib.start_params({"threads": 5, "rampup": 0, "duration": 60, "zones": ["nbg1"], "path": "/kurse?key=x"})
        load = runnerq.create(c, "loadtest", "https://shop.example.com/", params, "42", lambda d: True)
        named = runnerq.create(c, "qa", "https://shop.example.com/", {"name": "Checkout"}, "42", lambda d: True)
    log = json.loads(ask(load["run_uuid"])[1])
    assert (log["kind"], log["target"], log["name"]) == ("performance", "https://shop.example.com/kurse", "")
    assert json.loads(ask(named["run_uuid"])[1])["name"] == "Checkout"


def test_10_live_view_and_place_of_a_load_test():
    c = db()
    params = server.loadlib.start_params({"threads": 10, "rampup": 0, "duration": 90, "zones": ["ash", "nbg1"], "path": "/kurse"})
    run = runnerq.create(c, "loadtest", "https://shop.example.com/", params, "42", lambda d: True)["run_uuid"]
    other = runnerq.create(c, "a11y", "https://shop.example.com/", {}, "42", lambda d: True)["run_uuid"]
    live = server.load_live(run, -1)
    assert (live["status"], live["target"], live["samples"]) == ("queued", "shop.example.com", [])
    assert server.load_live(other, -1) is None  # not a load test
    # The user corrects where the site is; it belongs to the domain, not to the run.
    assert live["place"] is None and live["found_place"] is None
    server.loadlib.save_place(c, "shop.example.com", {"lat": 52.52, "lon": 13.4})
    assert server.load_live(run, -1)["place"] == {"lat": 52.52, "lon": 13.4}
    server.loadlib.save_place(c, "shop.example.com", None)
    assert server.load_live(run, -1)["place"] is None
    # The own runner has one place for the whole dashboard.
    assert live["runner_place"] is None
    call = lambda **b: ADMIN.api("/api/load/place", {"run": run, **b})[0]  # noqa: E731
    assert call(of="runner", place={"lat": 50.111, "lon": 8.68}) == 200
    assert (server.load_live(run, -1)["runner_place"], server.load_live(run, -1)["place"]) == ({"lat": 50.11, "lon": 8.68}, None)
    assert call(of="runner", place={"lat": 91, "lon": 0}) == 400
    assert call(of="runner", place=None) == 200 and server.load_live(run, -1)["runner_place"] is None
    for bad in ({}, {"lat": 91, "lon": 0}, {"lat": 1, "lon": "x"}, {"lat": True, "lon": 0}, {"lat": float("nan"), "lon": 0}, "Berlin"):
        try:
            server.loadlib.save_place(c, "shop.example.com", bad)
            raise AssertionError(bad)
        except server.loadlib.LoadError as exc:
            assert str(exc) == "bad_place"
    c.close()


def test_11_a_stopped_load_test_keeps_its_values_and_says_how_long_it_ran():
    c = db()
    params = server.loadlib.start_params({"threads": 200, "rampup": 0, "duration": 300, "zones": ["nbg1"], "path": "/"})
    job = runnerq.create(c, "loadtest", "https://shop.example.com/", params, "42", lambda d: True)
    with c.cursor() as cur:
        cur.execute("UPDATE runner_job SET status = 'running', started_at = now() WHERE uuid = %s", (job["uuid"],))
    c.commit()
    assert server.run_log(job["run_uuid"], -1)["measured"] is None
    sample = {"span_ms": 2000, "users": 200, "requests": 10, "errors": 0, "avg_ms": 90, "p95_ms": 120, "connect_ms": 9, "codes": {"200": 10}}
    assert server.loadlib.save_live(c, job["run_uuid"], "nbg1", [{**sample, "t": t} for t in (2, 130)], params) == 2
    runnerq.finish(c, job["uuid"], False, "cancelled", 3)
    log = server.run_log(job["run_uuid"], -1)
    assert (log["status"], log["minutes"], log["measured"]) == ("cancelled", 3, [130, 300])
    assert len(server.load_live(job["run_uuid"], -1)["samples"]) == 2
    c.close()


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    try:
        for fn in fns:
            fn()
    finally:
        _httpd.shutdown()
        _rapi.shutdown()
    print(f"OK ({len(fns)} runner http tests)")
