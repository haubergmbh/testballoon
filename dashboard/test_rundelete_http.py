#!/usr/bin/env python3
"""HTTP tests for deleting runs for good and the record of them.

Real in-process dashboard and ingest + real Postgres. Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
"""

import base64
import http.client
import json
import os
import re
import sys
import tempfile
import threading
from urllib.parse import urlencode

HERE = os.path.dirname(os.path.abspath(__file__))

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

FILES = tempfile.mkdtemp()
os.environ.update(
    {
        "SESSION_SECRET": "config-test-secret",
        "DASH_ADMIN_EMAIL": "admin@example.com",
        "DASH_ADMIN_PASSWORD": "start-password-123",
        "DASH_CRED_KEY": "11" * 32,
        "SCREENSHOTS_DIR": FILES,
        "INGEST_TOKEN": "ingest-token",
    }
)

import psycopg2  # noqa: E402

sys.path[:0] = [os.path.join(HERE, "..", "db"), os.path.join(HERE, "..", "ingest")]
from http.server import ThreadingHTTPServer  # noqa: E402

import accesslib  # noqa: E402
import aiprompts  # noqa: E402
import app as ingest  # noqa: E402
import comparelib  # noqa: E402
import rundelete  # noqa: E402
import runnerq  # noqa: E402
import server  # noqa: E402

server.EPOCH_CACHE_TTL = 0
TRACES = os.path.join(FILES, "_traces")


def db():
    return psycopg2.connect(**server.PG)


conn = db()
conn.autocommit = True
with conn.cursor() as cur:
    cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
conn.close()
server.run_migrations(retries=1)
assert server.bootstrap_local_admin() == "created"


def serve(handler):
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd.server_address[1]


PORT, INGEST = serve(server.Handler), serve(ingest.Handler)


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
                self.jar[name] = val
        c.close()
        return r.status, data

    def sign_in(self, password, new=None):
        csrf = lambda path: re.search(r'name="csrf" value="([^"]+)"', self.req("GET", path)[1]).group(1)  # noqa: E731
        self.jar = {}
        self.req("POST", "/login", {"csrf": csrf("/login"), "email": "admin@example.com", "password": password})
        if new:
            self.req("POST", "/password", {"csrf": csrf("/password"), "current": password, "new": new, "confirm": new})

    def delete(self, runs, confirm=False, csrf=True):
        headers = {"Content-Type": "application/json", **({"X-SQA-CSRF": "1"} if csrf else {})}
        code, data = self.req("POST", "/api/run/delete", body=json.dumps({"runs": runs, "confirm": confirm}), headers=headers)
        return code, json.loads(data)


ADMIN = Client()
ADMIN.sign_in("start-password-123", "a-much-better-password")
ADMIN.sign_in("a-much-better-password")


def sql(query, *params):
    with db() as c, c.cursor() as cur:
        cur.execute(query, params)
        return cur.fetchall() if cur.description else None


def send(path, **data):
    c = http.client.HTTPConnection("127.0.0.1", INGEST, timeout=30)
    c.request("POST", path, body=json.dumps(data), headers={"Authorization": "Bearer ingest-token"})
    status = c.getresponse().status
    c.close()
    return status


PIXEL = base64.b64encode(b"\x89PNG picture").decode()


def shoot(uuid):
    return (
        send("/screenshot", run_uuid=uuid, image_b64=PIXEL, page_url="https://a.example/", group_key="g"),
        send("/trace", run_uuid=uuid, zip_b64=PIXEL, label="t"),
    )


def deliver(uuid, suite="security"):
    return send(
        "/ingest",
        run_uuid=uuid,
        suite=suite,
        target="https://user:pw@a.example/shop?token=geheim#x",
        passed=3,
        failed=1,
        duration_ms=4200,
        findings=[{"tool": "axe", "severity": "low", "name": "x"}],
    )


def job(uuid, status, kind="qa", name="Checkout"):
    sql(
        "INSERT INTO runner_job (uuid, run_uuid, kind, target_url, status, params, started_at, finished_at) "
        "VALUES (%s, %s, %s, 'https://a.example/?k=v', %s, %s, now() - interval '3 seconds', now())",
        "j-" + uuid,
        uuid,
        kind,
        status,
        json.dumps({"name": name}),
    )


def rows_of(uuid):
    return {t: sql(f"SELECT count(*) FROM {t} WHERE run_uuid = %s", uuid)[0][0] for t in rundelete._BY_RUN}


def folders(uuid):
    return [os.path.isdir(os.path.join(root, uuid)) for root in (FILES, TRACES)]


def record():
    code, data = ADMIN.req("GET", "/api/run/deleted")
    assert code == 200, code
    return {r["run_uuid"]: r for r in json.loads(data)["result"]}


def raises(code, fn, *args):
    try:
        fn(*args)
    except Exception as exc:  # noqa: BLE001
        assert str(exc) == code, exc
        return
    raise AssertionError(code)


# --- a run with everything there can be about it, and one that stays ---
for u in ("full", "stays"):
    assert deliver(u) == 201 and shoot(u) == (201, 201)
job("full", "done", kind="basecheck")
sql("INSERT INTO run_start (run_uuid, kind, origin) VALUES ('full', 'qa', 'scheduled')")
sql("INSERT INTO sqa_annotation (run_uuid, group_key, note_html, author) VALUES ('full', 'g', 'n', 'a')")
RES = {"verdict": "ok", "summary_md": "s", "model": "m", "tokens_in": 1, "tokens_out": 1, "context": None}
c = db()
aiprompts.add_eval(c, "full", "evaluate", RES, "t1")
sql("INSERT INTO sqa_compare (uuid, section, name, run_uuids) VALUES ('11111111-1111-1111-1111-111111111111', 'security', 'both', '[\"stays\", \"full\"]')")
comparelib.add_eval(c, "11111111-1111-1111-1111-111111111111", "t2", RES)
sql("INSERT INTO sqa_compare (uuid, section, name, run_uuids) VALUES ('22222222-2222-2222-2222-222222222222', 'security', 'other', '[\"stays\", \"else\"]')")
assert all(rows_of("full").values()), rows_of("full")

# --- who may, and what a request must look like ---
assert Client().delete(["full"], True)[0] == 401
assert Client().req("GET", "/api/run/deleted")[0] == 401
assert ADMIN.delete(["full"], True, csrf=False)[0] == 403
for bad in (None, [], "full", [1], ["../x"], ["a.b"], ["x"] * 201):
    assert ADMIN.delete(bad, True)[1] == {"status": "failed", "reason": "delete_bad_runs"}, bad


def may(level, path="/api/run/delete", method="POST", runs=("full",)):
    def select(query, params):
        with db() as c2, c2.cursor() as cur2:
            cur2.execute(query, params)
            return cur2.fetchall()

    return accesslib.allowed(accesslib.Access(areas={"security": level, "smoke": "read"}), method, path, {"runs": list(runs)}, select, {})


assert may("execute") and not may("read") and not may("execute", runs=("full", "unknown"))
assert not may("execute", "/api/run/deleted", "GET")

# --- the preview changes nothing ---
code, out = ADMIN.delete(["full", "nothere"])
assert code == 200 and out["result"] == {"runs": 1, "open": 0, "compares": 1, "stays": 0}, out
assert all(rows_of("full").values())

# --- deleted for good, with files, comparison and chat; the other run stays ---
code, out = ADMIN.delete(["full", "nothere"], True)
assert out["result"] == {"deleted": 1, "open": 0}, out
assert not any(rows_of("full").values()), rows_of("full")
assert [r[0] for r in sql("SELECT name FROM sqa_compare")] == ["other"]
assert sql("SELECT count(*) FROM sqa_ai_eval")[0][0] == 0
assert folders("full") == [True, True]
os.makedirs(os.path.join(FILES, "branding"))
assert rundelete.sweep(c, (FILES, TRACES)) == 1 and rundelete.sweep(c, (FILES, TRACES)) == 0
assert folders("full") == [False, False] and folders("stays") == [True, True] and os.path.isdir(os.path.join(FILES, "branding"))
assert rows_of("stays")["qa_runs"] == 1 and rows_of("stays")["sqa_findings"] == 1

# --- the record: key data only, nothing personal of the address ---
row = record()["full"]
assert (row["suite"], row["test_name"], row["target"], row["status"], row["passed"], row["failed"], row["duration_ms"], row["deleted_by"]) == (
    "security",
    "Checkout",
    "https://a.example/shop",
    "failed",
    3,
    1,
    4200,
    "admin@example.com",
), row
assert "nothere" not in record()

# --- a late result does not bring it back, a late file goes again ---
assert deliver("full") == 403 and shoot("full") == (403, 403)
assert not any(rows_of("full").values()) and folders("full") == [True, True]
rundelete.sweep(c, (FILES, TRACES))
assert folders("full") == [False, False]
raises("ai_no_run", aiprompts.add_eval, c, "full", "evaluate", RES, "", "t3")
raises("ai_no_compare", comparelib.add_eval, c, "11111111-1111-1111-1111-111111111111", "t4", RES)


# --- failed and stopped runs without a result go too, open ones stay ---
job("broken", "failed", kind="a11y", name="")
job("stopped", "cancelled")
job("waits", "queued")
job("runs", "running")
assert ADMIN.delete(["broken", "stopped", "waits", "runs"])[1]["result"] == {"runs": 2, "open": 2, "compares": 0, "stays": 0}
assert ADMIN.delete(["broken", "stopped", "waits", "runs"], True)[1]["result"] == {"deleted": 2, "open": 2}
assert {r[0] for r in sql("SELECT run_uuid FROM runner_job")} == {"waits", "runs"}
row = record()["broken"]
assert (row["suite"], row["status"], row["passed"], row["target"], row["duration_ms"]) == ("accessibility", "failed", None, "https://a.example/", 3000), row
assert record()["stopped"]["status"] == "cancelled"

# --- what plugins keep goes in the same transaction; their error keeps the run ---
gone = []


def plugin_delete(cur3, uuids):
    gone.extend(uuids)
    if len(gone) == 1:
        raise RuntimeError("no")


server.PLUGINS.run_data = [(plugin_delete, lambda cur3, uuids: 4), (lambda cur3, uuids: None, None)]
assert ADMIN.delete(["stays"])[1]["result"]["stays"] == 4
assert ADMIN.delete(["stays"], True) == (500, {"error": "delete_failed"})
assert rows_of("stays")["qa_runs"] == 1 and "stays" not in record()
assert ADMIN.delete(["stays"], True)[1]["result"]["deleted"] == 1 and gone == ["stays", "stays"]
server.PLUGINS.run_data = []

# --- an imported run can be deleted again ---
sql("INSERT INTO qa_runs (run_uuid, suite, target, status, passed, failed) VALUES ('full', 'security', '', 'passed', 1, 0)")
assert ADMIN.delete(["full"], True)[1]["result"]["deleted"] == 1 and rows_of("full")["qa_runs"] == 0

# --- the name goes after a while ---
sql("UPDATE run_deleted SET deleted_at = now() - interval '91 days' WHERE run_uuid = 'broken'")
rundelete.sweep(c, (FILES, TRACES))
assert record()["broken"]["deleted_by"] == "" and record()["stopped"]["deleted_by"] == "admin@example.com"
assert rundelete.deleted_among(c, ["broken", "waits"]) == {"broken"}
assert runnerq.OPEN == ("queued", "running")

for given, bare in (("a.example/x?y", "a.example/x"), ("https://[", ""), (None, ""), ("https://a.example:8443", "https://a.example:8443")):
    assert rundelete.bare_address(given) == bare, given


def load_address(target, path):
    return server.tested({"kind": "loadtest", "target_url": target, "params": {"path": path}})["target"]


for given in ("https://a.example", "https://a.example/", "https://a.example/contact", "https://a.example/shop"):
    assert load_address(given, "/contact?x=1") == "https://a.example/contact", given
print("OK rundelete http")
