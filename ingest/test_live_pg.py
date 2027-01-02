#!/usr/bin/env python3
"""Live values, zone results and page pictures through the real ingest and a real Postgres.

Drops the `public` schema of a scratch DB (PGHOST…). Skips without PGHOST unless REQUIRE_PG=1.
"""

import base64
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)
os.environ["INGEST_TOKEN"] = "t" * 40
os.environ["SCREENSHOTS_DIR"] = tempfile.mkdtemp()
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "db"))

import psycopg2  # noqa: E402

import app  # noqa: E402
import loadlib  # noqa: E402
import runnerq  # noqa: E402
import steplib  # noqa: E402
from test_loadlib import START, part  # noqa: E402

conn = psycopg2.connect(**app.PG)
conn.autocommit = True
with conn.cursor() as cur:
    cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
conn.autocommit = False
app.run_migrations()
httpd = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()


def post(path, token, body):
    req = urllib.request.Request(f"http://127.0.0.1:{httpd.server_address[1]}{path}", json.dumps(body).encode(), {"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read())


def start(kind="loadtest"):
    params = loadlib.start_params(START) if kind == "loadtest" else {}
    job = runnerq.create(conn, kind, "https://shop.example.com/", params, "1", lambda d: True)
    return job["run_uuid"], runnerq.start_engine(conn, job["uuid"], "jti-" + job["uuid"]), job["uuid"]


def sample(t, **over):
    return {
        "t": t,
        "span_ms": 2000,
        "users": 5,
        "requests": 20,
        "errors": 1,
        "avg_ms": 80,
        "p95_ms": 120,
        "connect_ms": 4,
        "bytes": 1000,
        "codes": {"2xx": 19, "5xx": 1},
        **over,
    }


def test_thin():
    """Two hours from nine sources: far fewer rows, the same totals, the newest values untouched."""
    zones = [f"z{i}" for i in range(9)]
    rows = [{**sample(t), "zone": z} for t in range(2, 7201, 2) for z in zones]
    out = loadlib.thin(rows)
    assert len(rows) == 32400 and len(out) < 9 * (loadlib.LIVE_POINTS + loadlib.LIVE_FRESH_S)
    for key in ("span_ms", "requests", "errors"):
        assert sum(r[key] for r in out) == sum(r[key] for r in rows), key
    assert out[-9:] == rows[-9:] and [r["t"] for r in out] == sorted(r["t"] for r in out)
    assert (out[0]["avg_ms"], out[0]["p95_ms"], out[0]["connect_ms"], out[0]["users"]) == (80, 120, 4, 5)
    assert sum(r["codes"]["5xx"] for r in out) == len(rows)
    short = [r for r in rows if r["t"] <= 1800]
    assert loadlib.thin(short) == short and loadlib.thin([]) == []
    empty = [{**r, "requests": 0, "avg_ms": None, "p95_ms": None, "connect_ms": None, "codes": {}} for r in rows]
    assert loadlib.thin(empty)[0]["avg_ms"] is None


def test_live():
    run, tok, _ = start()
    body = {"run_uuid": run, "zone": "nbg1", "samples": [sample(2), sample(4)]}
    assert post("/live", tok, body) == (201, {"ok": True, "taken": 2})
    assert post("/live", tok, body)[0] == 201  # sent twice, counted once
    assert post("/live", tok, {**body, "zone": "sin", "samples": [sample(2, users="x", avg_ms=None, codes={"evil": 3})]})[0] == 201
    rows = loadlib.read_live(conn, run)
    assert [(r["zone"], r["t"]) for r in rows] == [("nbg1", 2), ("sin", 2), ("nbg1", 4)]
    assert rows[1]["users"] == 0 and rows[1]["avg_ms"] is None and rows[1]["codes"] == {}
    assert [r["t"] for r in loadlib.read_live(conn, run, 2)] == [4]
    conn.commit()
    assert post("/live", tok, {**body, "zone": "ash"})[0] == 400  # not a zone of this run
    assert post("/live", tok, {**body, "run_uuid": "other"})[0] == 403
    assert post("/live", "t" * 40, body)[0] == 403  # only the token of the run
    assert post("/live", "x" * 40, body)[0] == 401
    _, other, _ = start("basecheck")
    assert post("/live", other, body)[0] == 403


def test_live_log():
    run, tok, job = start("a11y")
    page = {"n": 1, "step": "page", "page": "/kurs?id=2", "role": "trainer", "i": 1, "of": 2}
    bad = [{"n": 9, "step": "rm -rf"}, {"n": 0, "step": "page"}, {"n": True, "step": "page"}, "x", {"step": "page"}]
    assert post("/live", tok, {"run_uuid": run, "steps": [page, *bad]}) == (201, {"ok": True, "taken": 1})
    late = {"n": 2, "step": "page", "page": "/" + "a" * 900, "i": "x", "role": "a\u0000b", "extra": 1}
    assert post("/live", tok, {"run_uuid": run, "steps": [page, late]})[0] == 201  # sent twice, there once
    first, second = steplib.read(conn, run)
    assert {k: first[k] for k in page} == page and first["at"] > 0
    assert (len(second["page"]), second["role"], "i" in second, "extra" in second) == (300, "ab", False, False)
    assert [s["n"] for s in steplib.read(conn, run, 1)] == [2]
    conn.commit()
    assert post("/live", tok, {"run_uuid": run, "steps": [{"n": n, "step": "page"} for n in range(3, 703)]})[0] == 201
    steps = steplib.read(conn, run)
    conn.commit()
    assert (len(steps), steps[-1]["n"]) == (steplib.KEEP_STEPS, 702)  # only the newest stay
    assert post("/live", tok, {"run_uuid": run, "steps": "x"})[0] == 400
    assert post("/live", tok, {"run_uuid": run, "steps": [{}] * 1001})[0] == 400
    assert post("/live", tok, {"run_uuid": "other", "steps": [page]})[0] == 403
    load, load_tok, _ = start()
    assert post("/live", load_tok, {"run_uuid": load, "steps": [page]})[0] == 400  # a load test sends values
    # Old logs of tests that ended well go with the first step of the next run; the log goes with its job.
    with conn.cursor() as cur:
        cur.execute("UPDATE runner_job SET status = 'done' WHERE run_uuid = %s", (run,))
        cur.execute("UPDATE run_step SET at = now() - interval '8 days'")
    conn.commit()
    other, other_tok, _ = start("qa")
    assert post("/live", other_tok, {"run_uuid": other, "steps": [page]})[0] == 201
    assert steplib.read(conn, run) == [] and len(steplib.read(conn, other)) == 1
    with conn.cursor() as cur:
        cur.execute("DELETE FROM runner_job WHERE run_uuid = %s", (other,))
    assert steplib.read(conn, other) == []
    conn.commit()
    runnerq.finish(conn, job, True)
    assert post("/live", tok, {"run_uuid": run, "steps": [page]})[0] == 401


def test_log_of_a_load_test():
    params = loadlib.start_params({**START, "sources": {"nbg1": 2}})
    job = runnerq.create(conn, "loadtest", "https://shop.example.com/", params, "1", lambda d: True)
    tok, run = runnerq.start_engine(conn, job["uuid"], "jti-" + job["uuid"]), job["run_uuid"]
    begin = {"n": 1, "step": "load", "users": 5, "seconds": 60, "connect_ms": 0, "image": "v0.1.8", "target": "https://shop.example.com/"}
    end = {"n": 2, "step": "loadend", "requests": 9, "errors": -1, "avg_ms": True}

    def send(zone, *steps):
        return post("/live", tok, {"run_uuid": run, "zone": zone, "samples": [], "steps": list(steps)})[0]

    assert (send("nbg1", begin), send("nbg1-2", begin), send("nbg1", begin, end)) == (201, 201, 201)  # sent twice, there once
    assert (
        send(
            "nbg1-2",
            {"n": 2, "step": "loadfailed", "why": "plan"},
            {"n": 3, "step": "loadfailed", "why": "rm -rf", "image": "a b"},
            {"n": 4, "step": "page"},
            "x",
        )
        == 201
    )
    steps = [{k: v for k, v in s.items() if k != "at"} for s in steplib.read(conn, run)]
    conn.commit()
    first = {"step": "load", "users": 5, "seconds": 60, "connect_ms": 0, "image": "v0.1.8"}
    assert steps == [
        {**first, "source": "nbg1", "k": 1, "n": 1},
        {**first, "source": "nbg1-2", "k": 1, "n": 2},
        {"step": "loadend", "source": "nbg1", "k": 2, "requests": 9, "n": 3},
        {"step": "loadfailed", "source": "nbg1-2", "k": 2, "why": "plan", "n": 4},
        {"step": "loadfailed", "source": "nbg1-2", "k": 3, "n": 5},
    ], steps
    assert send("sin-2", begin) == 400


def test_live_of_a_second_source():
    params = loadlib.start_params({**START, "sources": {"nbg1": 2}})
    job = runnerq.create(conn, "loadtest", "https://shop.example.com/", params, "1", lambda d: True)
    tok, run = runnerq.start_engine(conn, job["uuid"], "jti-" + job["uuid"]), job["run_uuid"]
    for zone, status in (("nbg1", 201), ("nbg1-2", 201), ("nbg1-3", 400), ("sin-2", 400)):
        assert post("/live", tok, {"run_uuid": run, "zone": zone, "samples": [sample(2)]})[0] == status, zone
    assert [r["zone"] for r in loadlib.read_live(conn, run)] == ["nbg1", "nbg1-2"]
    conn.commit()


def test_result_is_the_sum_of_the_zones():
    run, tok, job = start()

    def send(zone, **kw):
        return post(
            "/ingest",
            tok,
            {
                "run_uuid": run,
                "suite": "x",
                "target": "https://shop.example.com/",
                "duration_ms": 60000,
                "tool_versions": {"testballoon-load": "1"},
                "load_part": part(zone, **kw),
            },
        )

    def row():
        with conn.cursor() as cur:
            cur.execute("SELECT suite, status, passed, failed, kpis FROM qa_runs WHERE run_uuid = %s", (run,))
            rows = cur.fetchall()
        conn.commit()
        assert len(rows) == 1
        return rows[0]

    assert send("nbg1")[0] == 201
    assert row()[:2] == ("load", "failed") and row()[4]["missing_zones"] == ["sin"]
    assert send("sin")[0] == 201 and send("sin")[0] == 201
    suite, status, passed, failed, kpis = row()
    assert (suite, status, passed, failed, kpis["samples"]) == ("load", "passed", 1, 0, 200)
    assert send("ash")[0] == 400
    runnerq.finish(conn, job, True)
    assert send("nbg1")[0] == 401  # the token ends with the run


def test_checks_are_stored_and_replaced():
    run, tok, _ = start("basecheck")
    body = {"run_uuid": run, "suite": "basecheck", "target": "https://shop.example.com/", "passed": 1}
    for states in (["ok", "warn"], ["failed"]):
        assert post("/ingest", tok, {**body, "checks": [{"name": "hsts", "state": s} for s in states]})[0] == 201
        with conn.cursor() as cur:
            cur.execute("SELECT checks FROM qa_runs WHERE run_uuid = %s", (run,))
            assert cur.fetchall() == [([{"name": "hsts", "state": s} for s in states],)]
        conn.commit()


def test_a_corrected_result_without_findings_removes_the_old_ones():
    run, tok, _ = start("a11y")
    first = {"run_uuid": run, "failed": 1, "findings": [{"tool": "axe", "name": "x"}], "checks": [{"name": "a", "state": "failed"}]}

    def stored():
        with conn.cursor() as cur:
            cur.execute(
                "SELECT (SELECT array_agg(tool ORDER BY tool) FROM sqa_findings WHERE run_uuid = %s), checks FROM qa_runs WHERE run_uuid = %s", (run, run)
            )
            row = cur.fetchone()
        conn.rollback()
        return row[0], bool(row[1])

    assert post("/ingest", tok, first)[0] == 201 and post("/ingest", tok, first)[0] == 201
    with conn.cursor() as cur:
        cur.execute("INSERT INTO sqa_findings (run_uuid, tool, name) VALUES (%s, 'visual', 'v')", (run,))
    conn.commit()
    assert stored() == (["axe", "visual"], True)
    assert post("/ingest", tok, {"run_uuid": run, "failed": 1})[0] == 201  # not sent: nothing to replace
    assert stored() == (["axe", "visual"], True)
    assert post("/ingest", tok, {"run_uuid": run, "passed": 1, "findings": [], "checks": []})[0] == 201
    assert stored() == (["visual"], False)  # came with the screenshots


def test_changed_page_is_found_across_run_kinds():
    """The picture before may come from an older run of another kind; the finding survives the result."""
    png = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode()

    def picture(token, run, phash, **over):
        return post(
            "/screenshot",
            token,
            {"run_uuid": run, "group_key": "https://shop.example.com/", "image_b64": png, "page_url": "https://shop.example.com/", "phash": phash, **over},
        )

    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO sqa_screenshot (run_uuid, kind, group_key, s3_key, phash, created_at) VALUES "
            "('old', 'page', 'https://shop.example.com/', 'x', %s, now() - interval '1 day')",
            ("0" * 16,),
        )
    conn.commit()
    run, tok, _ = start("qa")
    assert picture(tok, run, "f" * 16)[0] == 201 and picture(tok, run, "f" * 16)[0] == 201  # sent twice, found once
    result = {"run_uuid": run, "suite": "smoke", "passed": 1, "failed": 0, "findings": [{"tool": "client", "name": "x"}]}
    assert post("/ingest", tok, result)[0] == 201 and post("/ingest", tok, result)[0] == 201
    with conn.cursor() as cur:
        cur.execute("SELECT tool, severity FROM sqa_findings WHERE run_uuid = %s ORDER BY tool", (run,))
        found = cur.fetchall()
    conn.commit()
    assert [f[0] for f in found] == ["client", "visual"] and found[1][1] == "medium", found


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
    httpd.shutdown()
    print(f"OK ({len(fns)} live ingest tests)")
