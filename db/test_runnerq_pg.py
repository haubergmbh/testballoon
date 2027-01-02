#!/usr/bin/env python3
"""Runner job queue + domain proof against a real Postgres.

Uses a scratch schema (tbrunq). Skips without PGHOST unless REQUIRE_PG=1 (CI).
"""

import os
import sys
import time

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

import dbmigrate  # noqa: E402
import runnerq  # noqa: E402

PG = {
    "host": os.environ["PGHOST"],
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}
YES = lambda d: True  # noqa: E731
NO = lambda d: False  # noqa: E731


def fresh():
    admin = psycopg2.connect(**PG)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute("DROP SCHEMA IF EXISTS tbrunq CASCADE; CREATE SCHEMA tbrunq")
    admin.close()
    conn = psycopg2.connect(options="-c search_path=tbrunq", **PG)
    dbmigrate.migrate(conn)
    return conn


def refused(fn, code):
    try:
        fn()
    except runnerq.JobError as exc:
        assert str(exc) == code, exc
        return
    raise AssertionError("expected JobError " + code)


def test_create_validates_and_gates_on_ownership():
    conn = fresh()
    refused(lambda: runnerq.create(conn, "zap", "https://a.example.com/", {}, "1", YES), "invalid_kind")
    for bad in (
        "http://a.example.com/",
        "https://10.0.0.1/",
        "https://u:p@a.example.com/",
        "https://a.example.com:8443/",
        "https://localhost/",
        "ftp://a.example.com/",
    ):
        refused(lambda b=bad: runnerq.create(conn, "a11y", b, {}, "1", YES), "invalid_url")
    refused(lambda: runnerq.create(conn, "a11y", "https://a.example.com/", {}, "1", NO), "ownership_unverified")
    job = runnerq.create(conn, "a11y", "https://a.example.com/x", {"k": 1}, "1", YES)
    rows = runnerq.list_jobs(conn)
    assert rows[0]["uuid"] == job["uuid"] and rows[0]["status"] == "queued" and rows[0]["params"] == {"k": 1}


def test_claim_respects_limit_and_token_lifecycle():
    conn = fresh()
    a = runnerq.create(conn, "basecheck", "https://a.example.com/", {}, "1", YES)
    b = runnerq.create(conn, "basecheck", "https://a.example.com/", {}, "1", YES)
    job, token = runnerq.claim(conn, 1)
    assert job["uuid"] == a["uuid"] and job["status"] == "running"
    assert runnerq.claim(conn, 1) is None  # limit 1 reached
    tj = runnerq.token_job(conn, token)
    assert tj == {"uuid": a["uuid"], "run_uuid": a["run_uuid"], "kind": "basecheck", "origin": "manual", "params": tj["params"]}
    assert runnerq.token_job(conn, "x" * 40) is None
    assert runnerq.heartbeat(conn, a["uuid"]) == {"cancel": False}
    assert runnerq.finish(conn, a["uuid"], True)
    assert runnerq.token_job(conn, token) is None  # revoked at finish
    assert runnerq.heartbeat(conn, a["uuid"]) is None
    assert not runnerq.finish(conn, a["uuid"], True)  # only once
    job2, _ = runnerq.claim(conn, 1)
    assert job2["uuid"] == b["uuid"]


def test_waiting_line_names_place_and_running_kind():
    conn = fresh()
    jobs = [runnerq.create(conn, k, "https://a.example.com/", {}, "1", YES)["uuid"] for k in ("basecheck", "a11y", "lighthouse", "a11y")]
    assert runnerq.waiting_line(conn, 1) == {}  # nothing runs, so no test is in the way
    runnerq.claim(conn, 2)
    assert runnerq.waiting_line(conn, 1) == {
        jobs[1]: {"place": 1, "behind": "basecheck"},
        jobs[2]: {"place": 2, "behind": "basecheck"},
        jobs[3]: {"place": 3, "behind": "basecheck"},
    }
    assert runnerq.waiting_line(conn, 2) == {jobs[2]: {"place": 1, "behind": "basecheck"}, jobs[3]: {"place": 2, "behind": "basecheck"}}
    assert runnerq.waiting_line(conn, 1, ("extra",)) == {}


def test_a_plugin_kind_has_its_own_runner_and_place():
    conn = fresh()
    refused(lambda: runnerq.create(conn, "extra", "https://a.example.com/", {}, "1", YES), "invalid_kind")
    own = runnerq.create(conn, "extra", "https://a.example.com/", {}, "1", YES, more_kinds=("extra",))
    second = runnerq.create(conn, "extra", "https://a.example.com/", {}, "1", YES, more_kinds=("extra",))
    usual = runnerq.create(conn, "a11y", "https://a.example.com/", {}, "1", YES)
    assert runnerq.claim(conn, 1)[0]["uuid"] == usual["uuid"]  # never the kind of a plugin
    job, _ = runnerq.claim(conn, 1, 2700, ("extra",))  # its place is free although the usual runner works
    assert (job["uuid"], job["timeout_s"]) == (own["uuid"], 2700)
    assert runnerq.claim(conn, 1, 2700, ("extra",)) is None
    runnerq.finish(conn, own["uuid"], True)
    assert runnerq.claim(conn, 1, 2700, ("extra",))[0]["uuid"] == second["uuid"]


def test_cancel_queued_and_running():
    conn = fresh()
    a = runnerq.create(conn, "a11y", "https://a.example.com/", {}, "1", YES)
    b = runnerq.create(conn, "a11y", "https://a.example.com/", {}, "1", YES)
    assert runnerq.cancel(conn, b["uuid"]) == "cancelled"
    runnerq.claim(conn, 2)
    assert runnerq.cancel(conn, a["uuid"]) == "cancelling"
    assert runnerq.heartbeat(conn, a["uuid"]) == {"cancel": True}
    assert runnerq.finish(conn, a["uuid"], False, "cancelled")
    st = {j["uuid"]: (j["status"], j["error_code"]) for j in runnerq.list_jobs(conn)}
    assert st[a["uuid"]] == ("cancelled", "cancelled") and st[b["uuid"]] == ("cancelled", "cancelled")
    assert runnerq.cancel(conn, a["uuid"]) is None


def test_interrupted_and_stale():
    conn = fresh()
    a = runnerq.create(conn, "qa", "https://a.example.com/", {}, "1", YES)
    b = runnerq.create(conn, "qa", "https://a.example.com/", {}, "1", YES)
    runnerq.claim(conn, 2)
    runnerq.claim(conn, 2)
    with conn.cursor() as cur:
        cur.execute("UPDATE runner_job SET heartbeat_at = now() - interval '10 minutes' WHERE uuid = %s", (b["uuid"],))
    conn.commit()
    assert runnerq.reap_stale(conn) == 1
    assert runnerq.fail_interrupted(conn) == 1
    st = {j["uuid"]: (j["status"], j["error_code"]) for j in runnerq.list_jobs(conn)}
    assert st[a["uuid"]] == ("failed", "interrupted") and st[b["uuid"]] == ("failed", "stalled")


def test_engine_lifecycle():
    conn = fresh()
    a = runnerq.create(conn, "basecheck", "https://a.example.com/", {}, "1", YES)
    wt = runnerq.start_engine(conn, a["uuid"], "jti-1")
    assert wt and runnerq.start_engine(conn, a["uuid"], "jti-1") is None  # only from queued
    assert runnerq.token_job(conn, wt)["run_uuid"] == a["run_uuid"]
    runnerq.set_engine_token(conn, a["uuid"], "et-1")
    assert runnerq.engine_jobs(conn) == [{"uuid": a["uuid"], "jti": "jti-1", "token": "et-1", "cancel": False}]
    assert runnerq.engine_job(conn, a["uuid"]) == {"jti": "jti-1", "token": "et-1"}
    assert runnerq.fail_interrupted(conn) == 0  # the engine still runs it
    with conn.cursor() as cur:  # waiting at the engine does not use up the time limit
        cur.execute("UPDATE runner_job SET started_at = now() - interval '40 minutes', deadline = now() - interval '25 minutes' WHERE uuid = %s", (a["uuid"],))
        conn.commit()
        runnerq.engine_waiting(conn, a["uuid"])
        cur.execute("SELECT round(extract(epoch FROM deadline - now()) / 60) FROM runner_job WHERE uuid = %s", (a["uuid"],))
        assert cur.fetchone()[0] == 15
    conn.commit()
    # Queued for everyone who looks, until the engine says it runs.
    assert runnerq.by_run(conn, a["run_uuid"])["status"] == runnerq.list_jobs(conn)[0]["status"] == "queued"
    assert (runnerq.stats(conn)["queued"], runnerq.stats(conn)["running"]) == (1, 0)
    runnerq.heartbeat(conn, a["uuid"])
    assert runnerq.by_run(conn, a["run_uuid"])["status"] == "running" and runnerq.stats(conn)["running"] == 1
    assert runnerq.reap_stale(conn) == 0
    assert runnerq.cancel(conn, a["uuid"]) == "cancelling"
    assert runnerq.engine_jobs(conn)[0]["cancel"] is True
    assert "engine_token" not in runnerq.list_jobs(conn)[0]
    assert runnerq.finish(conn, a["uuid"], True)
    assert runnerq.token_job(conn, wt) is None and runnerq.engine_jobs(conn) == []
    # A queued job that never got a ticket is failed directly.
    b = runnerq.create(conn, "qa", "https://a.example.com/", {}, "1", YES)
    assert runnerq.finish(conn, b["uuid"], False, "no_ticket")
    assert [j["error_code"] for j in runnerq.list_jobs(conn) if j["uuid"] == b["uuid"]] == ["no_ticket"]


def test_concurrency_rule():
    assert [runnerq.effective_concurrency(n) for n in (1, 3)] == [1, 3]
    assert runnerq.effective_concurrency(99) == runnerq.effective_concurrency(None) == runnerq.MAX_CONCURRENCY


def test_domain_proof():
    conn = fresh()
    tok = runnerq.proof_token(conn, "A.Example.com")
    assert len(tok) == 40 and tok == runnerq.proof_token(conn, "a.example.com")
    assert tok != runnerq.proof_token(conn, "b.example.com")
    for address in ("1.2.3.4", "127.1", "0x7f.0.0.1", "127.0.0.0x1", "1.2.3.4."):
        refused(lambda address=address: runnerq.proof_token(conn, address), "invalid_domain")
    assert [runnerq.normalize_domain(d) for d in ("server.local", "1.example.com", "a.xn--p1ai")] == ["server.local", "1.example.com", "a.xn--p1ai"]
    seen = []

    def good(url):
        seen.append(url)
        return 200, tok + "\n"

    now = time.time()
    assert not runnerq.domain_verified(conn, "a.example.com", lambda u: (404, ""), now)
    assert not runnerq.domain_verified(conn, "a.example.com", lambda u: (200, "wrong"), now)
    assert not runnerq.domain_verified(conn, "a.example.com", lambda u: (_ for _ in ()).throw(OSError()), now)
    assert runnerq.list_targets(conn) == []  # a refused start leaves nothing behind
    assert not runnerq.check_proof(conn, "a.example.com", lambda u: (404, ""), now)
    assert [t["domain"] for t in runnerq.list_targets(conn)] == ["a.example.com"]  # asked for on the domains page
    assert runnerq.domain_verified(conn, "a.example.com", good, now)
    assert seen == ["https://a.example.com/tb-uuid.txt"]
    # The paired Moodle plugin may serve the proof instead of the file.
    plugin = {"https://p.example.com/local/testballoon/proof.php": runnerq.proof_token(conn, "p.example.com")}
    assert runnerq.domain_verified(conn, "p.example.com", lambda u: (200, plugin[u]) if u in plugin else (404, ""), now)
    assert runnerq.domain_verified(conn, "a.example.com", lambda u: (404, ""), now + 60)  # cached
    assert not runnerq.domain_verified(conn, "a.example.com", lambda u: (404, ""), now + 700)  # re-checked, fails
    assert runnerq.list_targets(conn)[0]["verified_at"] is None
    # One line of the file is enough, a part of a line is not.
    for body, ok in ((f"other\r\n {tok} \r\n", True), ("x" + tok, False), (tok + "0", False), (tok[:39], False), ("\n\n", False)):
        assert runnerq.check_proof(conn, "a.example.com", lambda u, b=body: (200, b), now) is ok, body


def test_an_outage_does_not_take_the_proof_back():
    conn = fresh()
    d = "a.example.com"
    tok = runnerq.proof_token(conn, d)
    now = int(time.time())
    asked = []

    def site(status, body=""):
        def fetch(url):
            asked.append(url)
            if status is None:
                raise OSError()
            return status, body

        return fetch

    def known():
        return runnerq.list_targets(conn)[0]["verified_at"]

    assert runnerq.check_proof(conn, d, site(200, tok), now)
    for status in (500, 503, 429, 0, None):
        later = now + 700
        # No start without a fresh proof, and it is not on the list of usable domains either.
        assert not runnerq.domain_verified(conn, d, site(status), later) and known() == now, status
        asked.clear()
        assert runnerq.proven_targets(conn, site(200, tok), later + 59) == [] and not asked, status  # not asked again at once
    # It answers again: back without anybody doing something.
    assert runnerq.proven_targets(conn, site(200, tok), now + 800) == [d] and known() == now + 800
    # One path fails and the others know nothing: that is no clear answer either.
    mixed = lambda u: (500, "") if u.endswith("proof.php") else (404, "")  # noqa: E731
    assert not runnerq.domain_verified(conn, d, mixed, now + 1500) and known() == now + 800
    # A clear answer without the proof counts at once, also after an outage.
    for status, body in ((404, ""), (200, "wrong"), (302, ""), (403, "")):
        assert runnerq.check_proof(conn, d, site(200, tok), now)
        assert not runnerq.domain_verified(conn, d, site(500), now + 700)
        assert not runnerq.domain_verified(conn, d, site(status, body), now + 800) and known() is None, status
        assert runnerq.proven_targets(conn, site(200, tok), now + 900) == []  # only a check on the domains page brings it back
    # Silent for too long: gone. A domain without an earlier proof never gets one from an outage.
    assert runnerq.check_proof(conn, d, site(200, tok), now)
    assert not runnerq.check_proof(conn, d, site(None), now + runnerq.PROOF_SILENT_S + 1) and known() is None
    assert not runnerq.check_proof(conn, d, site(None), now) and known() is None


def test_account_proof_key():
    conn = fresh()
    own = runnerq.proof_token(conn, "a.example.com")
    for bad in (None, "", "x" * 64, "a" * 63, 5):
        runnerq.set_account_proof_key(conn, bad)
    assert runnerq.proof_tokens(conn, "a.example.com") == [own]
    key = "ab" * 32
    runnerq.set_account_proof_key(conn, key)
    account = "c5ec5bc9b8ca64a2beffca7b1665baa8b9f3fe13"
    assert runnerq.proof_token(conn, "A.example.com") == account
    assert runnerq.proof_tokens(conn, "a.example.com") == [account, own]
    for body in (account, own, own + "\n" + account):  # what was placed before the license stays valid
        assert runnerq.check_proof(conn, "a.example.com", lambda u, b=body: (200, b), time.time())


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
    print("OK")
