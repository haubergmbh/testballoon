#!/usr/bin/env python3
"""HTTP tests for the user's AI provider.

Real in-process server + real Postgres, the provider is a fake on loopback. The key is sealed, never in a response and
bound to provider + address; the reader changes nothing; managed works without Moodle and refuses internal addresses;
an evaluation is stored for its run and carries no test password.

Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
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

KEY_HEX = "11" * 32
os.environ.update(
    {"SESSION_SECRET": "config-test-secret", "DASH_ADMIN_EMAIL": "admin@example.com", "DASH_ADMIN_PASSWORD": "start-password-123", "DASH_CRED_KEY": KEY_HEX}
)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402

import ailib  # noqa: E402
import configlib  # noqa: E402
import dataexport  # noqa: E402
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
SECRET_WORDS = ("ai-secret-key", "ai-second-key")


def no_secret(raw):
    for w in SECRET_WORDS:
        assert w not in raw, f"key leaked: {raw[:200]}"


def wipe():
    with db() as c, c.cursor() as cur:
        cur.execute("TRUNCATE sqa_setting, sqa_cred, qa_runs, sqa_findings, sqa_ai_eval, sqa_ai_message")


SEEN = []
GATE = threading.Event()  # closed = the provider thinks
GATE.set()
DEFAULT_ANSWER = "VERDICT: critical\nLogin is broken."
ANSWER = {"text": DEFAULT_ANSWER}


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        GATE.wait(10)
        SEEN.append((self.headers.get("Authorization"), json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
        data = json.dumps({"choices": [{"message": {"content": ANSWER["text"]}}], "usage": {"prompt_tokens": 50, "completion_tokens": 9}}).encode()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


_provider = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
threading.Thread(target=_provider.serve_forever, daemon=True).start()
ADDRESS = f"http://127.0.0.1:{_provider.server_address[1]}/v1"
CHECK = ailib.check_address
CUSTOM = {"provider": "custom", "address": ADDRESS, "model": "m1", "key": "ai-secret-key"}


def connection():
    r, raw = ADMIN.req("GET", "/api/ai/connection")
    assert r.status == 200, r.status
    no_secret(raw)
    return json.loads(raw)


def ai_flag():
    return json.loads(ADMIN.req("GET", "/api/config")[1])["ai"]


def sealed():
    with db() as c, c.cursor() as cur:
        cur.execute("SELECT config::text, secret FROM sqa_setting WHERE kind = 'ai'")
        return cur.fetchone()


def add_run():
    with db() as c, c.cursor() as cur:
        cur.execute("INSERT INTO qa_runs (run_uuid, suite, status, passed, failed) VALUES ('run-1', 'e2e', 'failed', 1, 1)")
        cur.execute(
            "INSERT INTO sqa_findings (run_uuid, tool, severity, name, detail) VALUES ('run-1', 'playwright', 'high', 'Login fails', 'typed testpass-77')"
        )
        configlib.put_cred(c, "admin", "u", "", "testpass-77", KEY)


def test_connection_roundtrip():
    wipe()
    c = connection()
    assert c["connection"] == {"provider": "", "address": "", "model": "", "has_key": False, "works": False, "failed": False} and "openai" in c["providers"]
    assert ai_flag() is False
    st, body, raw = ADMIN.api("/api/ai/connection", {"provider": "openai", "model": "m"})
    assert (st, body) == (200, {"status": "invalid", "errors": {"key": "required"}})
    st, body, raw = ADMIN.api("/api/ai/connection", {"provider": "openai", "model": "m", "key": "ai-secret-key"})
    assert (st, body) == (200, {"status": "ok"})
    cfg, blob = sealed()
    no_secret(cfg + blob)
    assert configlib.open_secret(KEY, blob, configlib.setting_aad("", "ai")) == "ai-secret-key"
    assert connection()["connection"]["has_key"] is True and ai_flag() is True
    # same server: the key stays
    assert ADMIN.api("/api/ai/connection", {"provider": "openai", "model": "m2"})[1] == {"status": "ok"}
    assert sealed()[1] == blob and connection()["connection"]["model"] == "m2"
    # the run-settings endpoint does not serve it
    assert ADMIN.api("/api/sqa-config/read", {"kind": "ai"})[0] == 400
    assert ADMIN.api("/api/ai/delete")[1] == {"status": "ok"}
    assert sealed() is None and ai_flag() is False


def test_key_never_goes_to_another_server():
    wipe()
    ADMIN.api("/api/ai/connection", {"provider": "openai", "model": "m", "key": "ai-secret-key"})
    SEEN.clear()
    ailib.check_address = lambda *a: None
    try:
        assert ADMIN.api("/api/ai/test", {"provider": "openai", "address": ADDRESS, "model": "m"})[1]["errors"] == {"key": "required"}
        assert SEEN == []
        assert ADMIN.api("/api/ai/test", {**CUSTOM, "key": ""})[1]["status"] == "ok" and SEEN[-1][0] is None
    finally:
        ailib.check_address = CHECK
    assert ADMIN.api("/api/ai/connection", {**CUSTOM, "key": ""})[1] == {"status": "ok"}
    assert sealed()[1] == ""


def test_works_only_after_an_answer():
    """Connected is shown for exactly the settings that were answered: also when they were tested before saving."""
    wipe()

    def works():
        """True = works, False = failed, None = not checked."""
        c = connection()["connection"]
        assert not (c["works"] and c["failed"])
        return True if c["works"] else False if c["failed"] else None

    ailib.check_address = lambda *a: None
    try:
        assert ADMIN.api("/api/ai/test", CUSTOM)[1]["status"] == "ok" and works() is None  # nothing stored
        assert ADMIN.api("/api/ai/connection", CUSTOM)[1] == {"status": "ok"} and works() is True
        with db() as c, c.cursor() as cur:
            cur.execute("SELECT v FROM dash_kv WHERE k = 'checked.ai'")
            no_secret(cur.fetchone()[0])
        other = {**CUSTOM, "address": "http://127.0.0.1:1/v1"}
        assert ADMIN.api("/api/ai/test", other)[1]["status"] == "failed" and works() is True  # typed, not stored
        ANSWER["text"] = ""
        assert ADMIN.api("/api/ai/test", CUSTOM)[1]["status"] == "failed" and works() is False
        ANSWER["text"] = DEFAULT_ANSWER
        add_run()
        assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1]["status"] == "ok" and works() is True
        assert ADMIN.api("/api/ai/connection", {**CUSTOM, "key": "", "model": "m2"})[1] == {"status": "ok"} and works() is None
    finally:
        ailib.check_address, ANSWER["text"] = CHECK, DEFAULT_ANSWER


def test_rights():
    wipe()
    c = Client()
    assert c.api("/api/ai/test", CUSTOM)[0] == 401 and c.req("GET", "/api/ai/connection")[0].status == 401
    assert ADMIN.api("/api/ai/connection", CUSTOM, csrf=False)[0] == 403
    op = Client()
    op.jar["sqa_dash"] = server.sign_session("7", 2**33, True)
    with fakecontrol.managed(server):
        for path in server.AI_PATHS:
            assert op.api(path, CUSTOM)[:2] == (403, {"error": "read_only"}), path
    assert sealed() is None


def test_managed_and_internal_addresses():
    wipe()
    owner = Client()
    owner.jar["sqa_dash"] = server.sign_session("42", 2**33)
    with fakecontrol.managed(server):
        assert owner.api("/api/ai/connection", CUSTOM)[1] == {"status": "invalid", "errors": {"address": "https"}}
        inside = {**CUSTOM, "address": "https://127.0.0.1/v1"}
        assert owner.api("/api/ai/test", inside)[1] == {"status": "failed", "reason": "ai_address_blocked"}
        assert owner.api("/api/ai/connection", {"provider": "mistral", "model": "m", "key": "ai-secret-key"})[1] == {"status": "ok"}


def test_evaluate():
    wipe()
    add_run()
    assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1] == {"status": "failed", "reason": "ai_not_configured"}
    assert ADMIN.api("/api/ai/connection", CUSTOM)[1] == {"status": "ok"}
    SEEN.clear()
    assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1]["reason"] == "ai_address_blocked" and SEEN == []
    ailib.check_address = lambda *a: None
    try:
        assert ADMIN.api("/api/ai/evaluate", {"run": "nope"})[1]["reason"] == "ai_no_run" and SEEN == []
        st, body, raw = ADMIN.api("/api/ai/evaluate", {"run": "run-1", "lang": "de"})
        assert st == 200 and body["status"] == "ok" and body["verdict"] == "critical" and body["eval"] > 0
        server.AI_LOCK.acquire()
        try:
            assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1]["reason"] == "ai_busy"
        finally:
            server.AI_LOCK.release()
        with db() as c, c.cursor() as cur:  # an uploaded JMeter plan is a secret without a password
            sealed = configlib.seal(KEY, '{"jmx": "<jmeterTestPlan/>", "files": []}', configlib.PLAN_AAD)
            cur.execute("INSERT INTO sqa_spec (uuid, name, kind, spec_content, target) VALUES ('p-1', 'Shop', 'jmx', %s, 'a.example')", (sealed,))
        assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1]["status"] == "ok"  # the lock is free again
    finally:
        ailib.check_address = CHECK
    auth, sent = SEEN[0]
    assert auth == "Bearer ai-secret-key" and "Login fails" in json.dumps(sent)
    assert "testpass-77" not in json.dumps(sent) and "German" in json.dumps(sent)
    assert "250 words" in json.dumps(sent)  # no chat for the details in the open source edition
    rows = json.loads(ADMIN.req("GET", "/api/ai_eval?run=run-1")[1])
    assert len(rows) == 2 and rows[0]["summary_md"] == "Login is broken." and rows[0]["tokens_in"] == 50


def test_runs_with_an_evaluation():
    def evaluated():
        return [r["run_uuid"] for r in json.loads(ADMIN.req("GET", "/api/qa-runs?suite=smoke&evaluated=1")[1])]

    with db() as c, c.cursor() as cur:
        cur.execute("DELETE FROM sqa_ai_eval")
        c.commit()
        assert evaluated() == []
        cur.execute("INSERT INTO sqa_ai_eval (run_uuid, mode, summary_md) VALUES ('run-1', 'compare', 'x')")
        c.commit()
        assert evaluated() == []
        cur.execute("INSERT INTO sqa_ai_eval (run_uuid, mode, summary_md) VALUES ('run-1', 'evaluate', 'x'), ('run-1', 'evaluate', 'y')")
        c.commit()
        assert evaluated() == ["run-1"]
        cur.execute("UPDATE sqa_ai_eval SET hidden = true")
        c.commit()
        assert evaluated() == []


def test_progress_survives_a_closed_page():
    """The page that asked may be gone: the request goes on, another page sees it and finds the answer."""
    wipe()
    add_run()
    ADMIN.api("/api/ai/connection", CUSTOM)

    def progress(run="run-1"):
        return json.loads(ADMIN.req("GET", "/api/ai/progress?job=run:" + run)[1])

    def until(step):
        for _ in range(100):
            if progress()["step"] == step:
                return
            time.sleep(0.05)
        raise AssertionError(progress())

    assert Client().req("GET", "/api/ai/progress?job=run:run-1")[0].status == 401 and progress()["step"] == ""
    ailib.check_address = lambda *a: None
    GATE.clear()
    try:
        c = http.client.HTTPConnection("127.0.0.1", PORT)
        c.request(
            "POST",
            "/api/ai/evaluate",
            json.dumps({"run": "run-1"}),
            {"Content-Type": "application/json", "X-SQA-CSRF": "1", "Cookie": "; ".join(f"{k}={v}" for k, v in ADMIN.jar.items())},
        )
        until("wait")
        c.close()
        assert progress()["step"] == "wait" and progress("other")["step"] == ""
        GATE.set()
        until("")
        assert progress()["failed"] == "" and len(json.loads(ADMIN.req("GET", "/api/ai_eval?run=run-1")[1])) == 1
        assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1]["status"] == "ok"  # not locked
    finally:
        GATE.set()
        ailib.check_address = CHECK
    assert ADMIN.api("/api/ai/evaluate", {"run": "run-1"})[1]["reason"] == progress()["failed"] == "ai_address_blocked"


def test_chat_belongs_to_enterprise():
    """AI tips, follow-up questions and task lists come from the plugin tb_aichat."""
    for path in ("/api/ai/tip", "/api/ai/ask", "/api/ai/tasks"):
        assert ADMIN.api(path, {"run": "run-1", "finding": 1, "eval": 1, "question": "Why?"})[0] == 404, path
    for path in ("/api/ai/chat", "/api/ai/tasks"):
        assert ADMIN.req("GET", path + "?run=run-1")[0].status == 404, path


def prompts(lang="en"):
    r, raw = ADMIN.req("GET", "/api/ai/prompts?lang=" + lang)
    assert r.status == 200, raw
    return json.loads(raw)["prompts"]


def test_instructions_per_section():
    wipe()
    add_run()
    empty = {"text": "", "default": "", "custom": False}
    assert prompts() == {k: empty for k in ("site", *configlib.RUN_KINDS)}  # open source: nothing is preset
    ADMIN.api("/api/ai/connection", CUSTOM)
    for bad, reason in (
        ({"area": "ai", "text": "x"}, "ai_bad_prompt"),
        ({"area": "qa", "text": 1}, "ai_bad_prompt"),
        ({"area": "qa", "text": "x" * 4001}, "ai_prompt_too_long"),
    ):
        assert ADMIN.api("/api/ai/prompts", bad)[1]["reason"] == reason
    ailib.check_address = lambda *a: None
    server.PLUGINS.ai_template = lambda area, lang: f"template {area} {lang}"
    try:
        assert prompts("de")["qa"] == {"text": "template qa de", "default": "template qa de", "custom": False}
        ADMIN.api("/api/ai/evaluate", {"run": "run-1", "lang": "de"})
        assert "template qa de" in SEEN[-1][1]["messages"][0]["content"]
        assert ADMIN.api("/api/ai/prompts", {"area": "qa", "text": " We use nginx, testpass-77 "})[1] == {"status": "ok"}
        assert prompts()["qa"] == {"text": "We use nginx, testpass-77", "default": "template qa en", "custom": True}
        assert prompts()["security"]["custom"] is False
        ADMIN.api("/api/ai/evaluate", {"run": "run-1"})
        system = SEEN[-1][1]["messages"][0]["content"]
        assert "We use nginx, [REDACTED]" in system and "template" not in system
        ADMIN.api("/api/ai/prompts", {"area": "qa", "text": ""})  # emptied on purpose: no template either
        assert prompts()["qa"]["text"] == "" and prompts()["qa"]["custom"] is True
        ADMIN.api("/api/ai/prompts", {"area": "qa", "text": None})
        assert prompts()["qa"]["text"] == "template qa en"
    finally:
        ailib.check_address = CHECK
        del server.PLUGINS.ai_template
    ADMIN.api("/api/ai/prompts", {"area": "qa", "text": "Short."})
    assert ADMIN.api("/api/ai/prompts", {"area": "site", "text": "x" * 4001})[1]["reason"] == "ai_prompt_too_long"
    assert ADMIN.api("/api/ai/prompts", {"area": "site", "text": "A shop, testpass-77"})[1] == {"status": "ok"}
    assert prompts()["site"] == {"text": "A shop, testpass-77", "default": "", "custom": True}
    ailib.check_address = lambda *a: None
    try:
        ADMIN.api("/api/ai/evaluate", {"run": "run-1"})
    finally:
        ailib.check_address = CHECK
    assert SEEN[-1][1]["messages"][0]["content"].endswith("About the website:\nA shop, [REDACTED]\n\nShort.")
    assert ADMIN.api("/api/sqa-config/read", {"kind": "ai_prompts"})[0] == 400  # never on the way to Moodle


def test_key_missing():
    wipe()
    key, server.DASH_CRED_KEY = server.DASH_CRED_KEY, None
    try:
        assert ADMIN.api("/api/ai/connection", CUSTOM)[1] == {"status": "failed", "reason": "cred_key_missing"}
    finally:
        server.DASH_CRED_KEY = key


def test_export_leaves_the_key_out():
    wipe()
    ADMIN.api("/api/ai/connection", CUSTOM)
    with db() as c:
        rows = list(dataexport._rows(c, "sqa_setting"))
        assert [r["kind"] for r in rows] == ["ai"] and rows[0]["secret"] == ""
        assert configlib.export_secrets(c, KEY)[0]["password"] == "ai-secret-key"  # only in the encrypted part


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
