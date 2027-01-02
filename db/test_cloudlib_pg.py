#!/usr/bin/env python3
"""cloudlib: address and token, what is refused, allowed zones, a load test from start to result. Drops `public`."""

import base64
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey  # noqa: E402

sys.path.insert(0, HERE)
import cloudlib  # noqa: E402
import dbmigrate  # noqa: E402
import jobseal  # noqa: E402
import loadlib  # noqa: E402
import runnerq  # noqa: E402
import speclib  # noqa: E402
import steplib  # noqa: E402

TOKEN = "tbe_" + "a" * 43
URL = "https://engine.testballoon.com"
KEY = "ab" * 32


def connect():
    return psycopg2.connect(
        host=os.environ["PGHOST"],
        port=os.environ.get("PGPORT", "5432"),
        dbname=os.environ["PGDATABASE"],
        user=os.environ["PGUSER"],
        password=os.environ.get("PGPASSWORD", ""),
    )


def context(**more):
    return {
        "connect": connect,
        "dlog": lambda *a, **k: None,
        "seal": lambda text: "sealed:" + text[::-1],
        "unseal": lambda blob: blob.removeprefix("sealed:")[::-1],
        "domain_verified": lambda d: d == "app.example.com",
        "mark_spec_run": lambda *a: None,
        "kind_timeout_s": lambda kind: 900,
        "job_identity": lambda conn, kind, params, target: None,
        **more,
    }


def start(answer=(200, {"status": "ok"})):
    """(engine, answers, calls) of an empty dashboard; `calls` collects what the engine was asked."""
    c = connect()
    with c, c.cursor() as cur:
        cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
    dbmigrate.migrate(c)
    c.close()
    engine, calls, answers = cloudlib.Engine(context(), {}), [], {"/v1/account": answer}

    def ask(method, path, body=None, token="", timeout=15, limit=0):
        calls.append((method, path, body, token))
        return answers.get(path, (200, {"items": []}))

    engine.call = ask
    return engine, answers, calls


def save(engine, url=URL, token=TOKEN):
    return engine.change("/api/engine/save", {"url": url, "token": token})


def test_not_connected_sends_nothing():
    engine, _, calls = start()
    assert engine.state() == {"url": URL, "connected": False, "unreadable": False} and not engine.connected()
    assert engine.change("/api/engine/test", {})[1]["result"] == "not_connected"
    for body, reason in (
        ({"url": URL, "token": ""}, "token_needed"),
        ({"url": URL, "token": "abc"}, "bad_token"),
        ({"url": URL, "token": 5}, "bad_url"),
        ({}, "bad_url"),
    ):
        assert engine.change("/api/engine/save", body) == (400, {"error": reason}), body
    for url in (
        "http://engine.testballoon.com",
        "https://u:p@engine.testballoon.com",
        URL + "/v1",
        URL + "?a=b",
        URL + "#x",
        "https://",
        "https://a b",
        "https://a:x",
        "https://[::1]",
        "file:///etc/passwd",
    ):
        assert save(engine, url) == (400, {"error": "bad_url"}), url
    engine.poll()
    assert engine.zones() == [] and calls == [] and not engine.connected()


def test_token_is_sealed_and_never_shown():
    engine, _, calls = start()
    code, state = save(engine, URL + "/", f" {TOKEN} ")
    assert (code, state) == (200, {"url": URL, "connected": True, "unreadable": False, "result": "ok"})
    assert engine.state()["result"] == "ok" and len(calls) == 1  # shown without asking again
    engine._account["at"] -= cloudlib.ACCOUNT_RETRY_S
    assert engine.state()["result"] == "ok" and len(calls) == 2  # not older than a minute
    del calls[1:]
    assert calls == [("GET", "/v1/account", None, TOKEN)] and TOKEN not in json.dumps(engine.state())
    with connect() as c, c.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = 'engine_access'")
        assert TOKEN not in cur.fetchone()[0]
    # The same address keeps the token, a new one asks for it again.
    assert save(engine, token="")[0] == 200
    assert save(engine, "https://other.example", "") == (400, {"error": "token_needed"}) and engine.state()["url"] == URL
    assert cloudlib.Engine(context(), {})._cloud() == {"url": URL, "token": TOKEN}  # after a restart
    assert save(engine, "https://e.example:8443")[1]["url"] == "https://e.example:8443"
    assert engine.change("/api/engine/delete", {}) == (200, {"url": URL, "connected": False, "unreadable": False})
    assert not engine.connected()


def test_results_of_the_test():
    for answer, result in (
        ((200, {"status": "ok"}), "ok"),
        ((200, {}), "unreachable"),
        ((401, {}), "refused"),
        ((403, {}), "refused"),
        ((404, {}), "not_supported"),
        ((500, {}), "unreachable"),
        ((0, {}), "unreachable"),
        ((503, {}), "unreachable"),
        ((503, {"error": "unavailable"}), "account_down"),
    ):
        engine, _, _ = start(answer)
        assert save(engine)[1]["result"] == result, answer
        assert engine.state()["result"] == result
        assert engine.connected()  # stored anyway, the engine may be away for a moment


def test_another_key():
    engine, _, _ = start()
    save(engine)

    def broken(*args):
        raise ValueError("other key")

    other = cloudlib.Engine(context(seal=broken, unseal=broken), {})
    assert not other.connected() and other.state()["unreadable"] is True
    assert save(other) == (400, {"error": "no_key"})


def test_allowed_zones_and_proof_key():
    """An account without a purchase may use some zones only; the key of the domain proofs comes along."""
    engine, answers, calls = start((200, {"status": "ok", "proof_key": KEY, "zones": ["nbg1", "x"]}))
    answers["/v1/zones"] = (200, {"zones": [{"zone": z, "ready": True, "load": True} for z in ("nbg1", "ash", "sin")]})

    def names(now):
        return [z["zone"] for z in engine.zones(now)]

    assert save(engine)[1]["zones"] == ["nbg1"]
    c = connect()
    assert len(runnerq.proof_tokens(c, "app.example.com")) == 2  # of the account and of this dashboard
    c.close()
    assert names(1000.0) == ["nbg1"]
    try:
        engine.start_load("7", {"threads": 40, "rampup": 0, "duration": 60, "zones": ["ash"], "path": "/"}, "app.example.com")
        raise AssertionError("a zone that is not allowed was started")
    except loadlib.LoadError as exc:
        assert str(exc) == "zone_unavailable"
    # Paid in the meantime: asked again after ten minutes, not with every look. While the engine is away the last answer counts.
    later = time.time() + 1000
    calls.clear()
    names(later + 0)
    answers["/v1/account"] = (0, {})
    names(later + 100)
    assert [x[1] for x in calls].count("/v1/account") == 1 and names(later + 700) == ["nbg1"]
    answers["/v1/account"] = (200, {"status": "ok"})
    assert names(later + 800) == ["nbg1", "ash", "sin"] and "zones" not in engine.state()


def test_minutes_left():
    """Shown in the settings and the start dialog, asked again after a ticket; unknown is never shown as zero."""
    engine, answers, calls = start((200, {"status": "ok", "minutes": 90}))
    answers["/v1/zones"] = (200, {"zones": []})
    assert "minutes" not in engine.start_choice() and calls == []
    assert save(engine)[1]["minutes"] == 90 and engine.start_choice()["minutes"] == 90
    answers["/v1/account"] = (200, {"status": "ok", "minutes": 80})
    assert engine.start_choice()["minutes"] == 90
    answers["/v1/tickets"] = (200, {"status": "ok", "ticket": "t", "jti": "j", "job_public": "k", "max_minutes": 1})
    assert engine._own_ticket("loadtest", "app.example.com", {"minutes": 1, "zones": 1})["jti"] == "j"
    assert engine.start_choice()["minutes"] == 80 and engine.state()["minutes"] == 80
    for answer in ((0, {}), (200, {"status": "ok"}), (200, {"status": "ok", "minutes": True}), (200, {"status": "ok", "minutes": -1})):
        answers["/v1/account"] = answer
        engine._account["at"] = 0.0
        assert "minutes" not in engine.state() and "minutes" not in engine.start_choice(), answer


def test_license_key_and_topup():
    """A license key works like an older token. The way to buy minutes is only shown when Moodle names a proper address."""
    engine, answers, _ = start((200, {"status": "ok", "minutes": 0}))
    code, out = engine.change("/api/engine/save", {"url": URL, "token": "tbl_" + "b" * 43})
    assert code == 200 and out["result"] == "ok" and "topup" not in out
    for topup, shown in (
        ("https://app.example.com/local/x.php?id=1", True),
        ("javascript:alert(1)", False),
        ("http://a.example/", False),
        ("https://a.example/ x", False),
        (["https://a.example/"], False),
    ):
        answers["/v1/account"] = (200, {"status": "ok", "minutes": 0, "topup": topup})
        engine._account["at"] = 0.0
        assert ("topup" in engine.state()) is shown, topup


def test_kinds_of_the_engine():
    """Kinds of plugins only where the engine names them."""
    engine, answers, calls = start()
    save(engine)
    before = len(calls)
    assert engine.takes("qa") and len(calls) == before
    answers["/v1/zones"] = (200, {"zones": []})
    assert not engine.takes("scan")
    for kinds, want in (("scan", False), (["qa", "scan"], True), (["qa"], False)):
        answers["/v1/zones"] = (200, {"zones": [], "kinds": kinds})
        engine._zones["at"] = 0.0
        assert engine.takes("scan") is want, kinds


def test_limit_of_the_account():
    """500 users and 15 minutes unless TestBalloon says otherwise; refused here, before a ticket is asked for."""
    engine, answers, _ = start((200, {"status": "ok"}))
    answers["/v1/zones"] = (200, {"zones": [{"zone": z, "ready": True, "load": True} for z in ("nbg1", "ash")], "users_per_source": 500})

    def begin(**more):
        try:
            engine.start_load(
                "7",
                {"threads": 10, "rampup": 0, "duration": 60, "zones": ["nbg1", "ash"], "path": "/", **more},
                "app.example.com",
                lambda *a: {"reason": "load_limit"},
            )
        except loadlib.LoadError as exc:
            return str(exc)

    for said, users, minutes in (
        (None, 500, 120),
        ({"users": 900}, 500, 120),
        ({"users": True, "minutes": 5}, 500, 120),
        ({"users": 900, "minutes": 20}, 900, 20),
    ):
        answers["/v1/account"] = (200, {"status": "ok", "load_limit": said})
        save(engine)
        choice = engine.start_choice()
        assert (choice["max_users"], choice["max_minutes"]) == (users, minutes), said
        assert begin(threads=users + 1) == "load_limit"
        assert minutes == 120 or begin(duration=minutes * 60 + 1) == "load_limit"
    assert begin() == "load_limit"  # TestBalloon refuses it with the same reason


def test_users_go_along_when_the_account_counts_by_them():
    """What a minute uses comes from TestBalloon, never from here; an older account does not know the field."""
    engine, answers, _ = start((200, {"status": "ok"}))
    answers["/v1/zones"] = (200, {"zones": [{"zone": z, "ready": True, "load": True} for z in ("nbg1", "ash")], "users_per_source": 500})
    asked, rates = [], [{"users": 100, "minutes": 1, "least": 1}, {"users": 500, "minutes": 2, "least": 1}]

    def ticket(_kind, _domain, ask):
        asked.append(ask)
        return {"reason": "no_credit"}

    for said, known in ((None, []), ("x", []), ([{"users": 100}], []), ([{"users": True, "minutes": 1}], []), (rates[::-1], rates)):
        answers["/v1/account"] = (200, {"status": "ok", "load_rates": said})
        save(engine)
        assert engine.start_choice()["rates"] == known, said
        try:
            engine.start_load("7", {"threads": 201, "rampup": 0, "duration": 60, "zones": ["nbg1", "ash"], "path": "/"}, "app.example.com", ticket)
        except loadlib.LoadError as exc:
            assert str(exc) == "no_credit"
        assert asked.pop() == {"minutes": 3, "zones": 2, **({"users": 101} if known else {})}


def test_many_users_need_a_minimum_duration():
    """By the users of each source, as TestBalloon says it; nothing is reserved for a test that is too short."""
    engine, answers, calls = start((200, {"status": "ok"}))
    answers["/v1/zones"] = (200, {"zones": [{"zone": z, "ready": True, "load": True} for z in ("nbg1", "ash")], "users_per_source": 500})
    save(engine)
    rates = [{"users": 300, "minutes": 1, "least": 5}, {"users": 500, "minutes": 1, "least": 10}]
    asked = []

    def begin(threads, duration, zones=("nbg1",), **extra):
        try:
            load = {"threads": threads, "rampup": 0, "duration": duration, "zones": list(zones), "path": "/"}
            engine.start_load("7", load, "app.example.com", lambda *a: asked.append(a) or {"reason": "no_credit"}, extra=extra)
        except loadlib.LoadError as exc:
            return str(exc)

    assert begin(500, 60) == "no_credit"  # an account that names no steps
    answers["/v1/account"] = (200, {"status": "ok", "load_rates": rates})
    save(engine)
    asked.clear()
    short = [(3, 60), (300, 299), (301, 300), (500, 599)]
    assert [begin(*s) for s in short] == ["load_short"] * 4 and asked == []
    assert [begin(*s) for s in ((3, 300), (300, 300), (500, 600), (500, 300, ("nbg1", "ash")))] == ["no_credit"] * 4
    assert begin(10, 60, free=True) == "no_credit"  # a small test without minutes has limits of its own
    answers["/v1/account"] = (200, {"status": "ok", "load_rates": [{"users": 500, "minutes": 1, "least": "9"}]})
    save(engine)
    assert begin(500, 60) == "no_credit"  # not a number: the engine still checks it with its ticket


def test_zone_of_a_new_provider():
    """The engine names a zone this version does not know: it is offered with its place and can be started."""
    engine, answers, calls = start((200, {"status": "ok"}))
    place = {"provider": "newcloud", "level": "eu", "lat": 59.9, "lon": 10.7, "country": "NO", "names": {"en": "Oslo"}}
    rows = [{"zone": "xosl", "on_demand": True, "load": True, **place}, {"zone": "nbg1", "ready": True, "load": True, "lat": 999, "lon": 1, "names": "x"}]
    answers["/v1/zones"] = (200, {"zones": [*rows, {"zone": "Bad!", "ready": True, "load": True}], "max_sources_zone": 3, "providers": {"newcloud": 1}})
    save(engine)
    offered = {z["zone"]: z for z in engine.zones()}
    assert ("GET", "/v1/zones", None, TOKEN) in calls  # the license key goes along, in the header
    bad = {"provider": "../x", "level": "<b>", "lat": "1", "lon": 1, "country": "no", "names": {"en": "a\nb", "<i>": "x", "de": 7}, "key": "secret"}
    assert cloudlib._place(bad) == {}
    assert set(offered) == {"xosl", "nbg1"} and {k: offered["xosl"][k] for k in place} == place
    assert not set(place) & set(offered["nbg1"]) and engine.start_choice()["providers"] == {"newcloud": 1}
    load = {"threads": 10, "rampup": 0, "duration": 60, "zones": ["xosl"], "path": "/"}
    try:
        engine.start_load("7", {**load, "sources": {"xosl": 2}}, "app.example.com")
        raise AssertionError("more sources than the cloud takes")
    except loadlib.LoadError as exc:
        assert str(exc) == "many_sources"
    seen = []
    engine._db = lambda fn, *a: seen.append(a) or {"uuid": "u", "run_uuid": "r"}
    engine.dispatch = lambda *a: "running"
    engine.start_load("7", {**load, "zones": ["xosl", "nbg1"]}, "app.example.com")
    assert seen[0][2]["zones"] == ["nbg1", "xosl"] and seen[0][2]["places"] == {"xosl": place}
    # The names stay while the engine is away, a zone it does not offer any more stays too, and a new name replaces the old one.
    del engine._db
    nbg = {"provider": "hetzner", "level": "de", "names": {"de": "Nürnberg"}}
    stored = lambda: engine._db(loadlib.read_zone_places)  # noqa: E731
    assert set(stored()) == {"xosl"}
    answers["/v1/zones"] = (200, {"zones": [{"zone": "nbg1", "ready": True, "load": True, **nbg}]})
    engine._reset()
    engine.zones()
    answers["/v1/zones"] = (503, {})
    engine._reset()
    assert engine.zones() == [] and stored()["nbg1"] == nbg and stored()["xosl"]["names"] == {"en": "Oslo"}
    answers["/v1/zones"] = (200, {"zones": rows[:1]})
    rows[0]["names"] = {"en": "Oslo 2"}
    engine._reset()
    engine.zones()
    assert stored()["xosl"]["names"] == {"en": "Oslo 2"} and "nbg1" in stored()


def test_sources_per_zone():
    """Several sources only for paying accounts and only as many as the engine offers; without minutes only when managed."""
    engine, answers, _ = start((200, {"status": "ok", "zones": ["nbg1"]}))
    rows = [{"zone": z, "ready": True, "load": True} for z in ("nbg1", "ash")]
    answers["/v1/zones"] = (200, {"zones": rows, "max_sources": 4, "max_sources_zone": 3})
    save(engine)
    assert {k: v for k, v in engine.start_choice().items() if k.startswith("max_sources")} == {"max_sources": 4, "max_sources_zone": 1}
    answers["/v1/account"] = (200, {"status": "ok"})
    save(engine)
    assert engine.start_choice()["max_sources_zone"] == 3
    assert "sources_now" not in engine.zones()[0]  # an engine that does not say
    rows[0]["sources_now"], rows[1]["sources_now"] = 1, "2"
    engine._reset()
    assert [z.get("sources_now") for z in engine.zones()] == [1, None]
    asked = []

    def begin(ticket=lambda *a: asked.append(a[2]) or {"reason": "no_credit"}, **more):
        try:
            return engine.start_load(
                "7", {"threads": 40, "rampup": 0, "duration": 60, "zones": ["nbg1", "ash"], "path": "/", **more}, "app.example.com", ticket
            )
        except loadlib.LoadError as exc:
            return str(exc)

    assert begin(sources={"nbg1": 3}) == "no_credit" and asked == [{"minutes": 3, "zones": 4}]
    har = {"log": {"entries": [{"startedDateTime": "2026-12-31T10:00:00Z", "request": {"method": "GET", "url": "https://app.example.com/", "headers": []}}]}}
    c = connect()
    plan = speclib.save_recorded(c, json.dumps(har), name="Checkout", kind=speclib.LOAD_KIND)
    c.close()
    assert begin(plan=plan) == "no_credit" and asked.pop() == {"minutes": 3, "zones": 2, "name": "Checkout"}
    assert begin(sources={"nbg1": 4}) == "bad_sources" and begin(sources={"nbg1": 3, "ash": 2}) == "many_sources"
    assert begin(threads=600, sources={"nbg1": 2}) == "many_users"  # this engine does not say it takes more
    answers["/v1/zones"][1].update(users_per_source=500, providers={"hetzner": 2, "bunny": 9, "aws": 3, "x": 1})
    answers["/v1/account"] = (200, {"status": "ok", "load_limit": {"users": 4500, "minutes": 60}})
    engine._reset()
    assert engine.start_choice()["max_users"] == 4500 and engine.start_choice()["providers"] == {"hetzner": 2, "bunny": 9, "aws": 3}
    assert begin(sources={"nbg1": 3}) == "many_sources"  # more than there may be at Hetzner
    del answers["/v1/zones"][1]["providers"]
    rows[1]["max_sources"] = 1  # one server there and no new ones
    engine._reset()
    assert [z["max_sources"] for z in engine.start_choice()["zones"]] == [3, 1]
    assert begin(sources={"ash": 2}) == "many_sources"
    begin(zones=["nbg1"], free=True)
    assert asked[1:] == [{"minutes": 3, "zones": 1}]  # every test costs minutes here
    for bad in ({"max_sources": 0, "max_sources_zone": "9"}, {}):  # an engine from before the sources
        answers["/v1/zones"] = (200, {"zones": rows, **bad})
        engine._reset()
        assert {k: v for k, v in engine.start_choice().items() if k.startswith("max_sources")} == {"max_sources": 3, "max_sources_zone": 1}


def test_places_of_a_waiting_run():
    """Only what the engine says in a known form reaches the page."""
    good = {"need": 2, "ready": 1, "state": "start"}
    said = {"ash": good, "nbg1": {**good, "state": "<b>"}, "sin": {**good, "ready": "1"}, "Elsewhere": good}
    assert cloudlib._places({**said, "ash": {**good, "host": "10.0.0.1"}}) == [{"zone": "ash", **good}]
    assert cloudlib._places({"ash": {**good, "sources": ["ready", "<b>", {}, "created"]}}) == [{"zone": "ash", **good, "sources": ["ready", "created"]}]
    assert cloudlib._places({"ash": {**good, "sources": "ready"}}) == [{"zone": "ash", **good}]
    assert cloudlib._places(None) == cloudlib._places([good]) == cloudlib._places({"ash": 1}) == []


def test_known_sources_stay_while_the_engine_names_none():
    at = {"zone": "ash", "need": 2, "ready": 0, "state": "start"}
    before = [{**at, "sources": ["preparing", "created"]}]
    keep = cloudlib._keep_sources
    assert keep([at], before) == before
    assert keep([{**at, "ready": 1}], before) == [{**at, "ready": 1, "sources": ["ready", "created"]}]
    one = [{**at, "sources": ["preparing"]}]  # the other one has no place yet
    assert keep([{**at, "ready": 1}], one) == [{**at, "ready": 1, "sources": ["ready"]}]
    for now in ({**at, "sources": ["ordered"]}, {**at, "state": "ready", "ready": 2}, {**at, "state": "busy"}, {**at, "zone": "nbg1"}):
        assert keep([now], before) == [now]
    assert keep([at], []) == keep([at], [{**before[0], "state": "busy"}]) == [at]


def test_offer_in_a_known_form():
    good = {"sources": {"ash": 1, "nbg1": 2}, "threads": 60, "minutes": 3, "seconds_left": 200}
    assert cloudlib._offer({**good, "host": "10.0.0.1"}) == good and list(cloudlib._offer(good)["sources"]) == ["nbg1", "ash"]
    for bad in (None, [], {}, {**good, "sources": {}}, {**good, "sources": {"Elsewhere": 1}}, {**good, "sources": {"ash": True}}, {**good, "minutes": "3"}):
        assert cloudlib._offer(bad) is None, bad


def test_the_waiting_of_a_stopped_load_test_stays_readable():
    engine, answers, _ = start()
    save(engine)
    c = connect()

    def job(kind="loadtest"):
        ids = runnerq.create(c, kind, "https://app.example.com/", {"zones": ["ash"]}, "7", lambda d: True, cloud=True)
        runnerq.start_engine(c, ids["uuid"], "jti-" + kind)
        runnerq.set_engine_token(c, ids["uuid"], "rt")
        return ids

    ids = job()

    def poll(status, **place):
        answers["/v1/runs/jti-loadtest"] = (200, {"status": status, "places": {"ash": {"need": 2, "ready": 0, **place}}})
        engine.poll()

    for state in ("busy", "busy", "start"):
        poll("queued", state=state)
    engine._waits.clear()  # a restart of the dashboard
    poll("queued", state="start")
    poll("queued", state="start", ready=1)
    runnerq.cancel(c, ids["uuid"])
    poll("cancelled", state="start")
    steps = steplib.read(c, ids["run_uuid"])
    assert [(s["n"], s["step"], s["zone"], s["state"], s["ready"]) for s in steps] == [
        (1, "wait", "ash", "busy", 0),
        (2, "wait", "ash", "start", 0),
        (3, "wait", "ash", "start", 1),
    ]
    ended = runnerq.by_run(c, ids["run_uuid"])
    assert (ended["status"], ended["started_at"]) == ("cancelled", None) and ended["finished_at"]  # it never began
    # Later tests clear old steps, but only those of tests that ended well.
    good = runnerq.create(c, "qa", "https://app.example.com/", {}, "7", lambda d: True)
    steplib.save(c, good["run_uuid"], [{"n": 1, "step": "test"}])
    runnerq.finish(c, good["uuid"], True)
    with c, c.cursor() as cur:
        cur.execute("UPDATE run_step SET at = now() - interval '8 days'")
    steplib.save(c, runnerq.create(c, "qa", "https://app.example.com/", {}, "7", lambda d: True)["run_uuid"], [{"n": 1, "step": "test"}])
    assert steplib.read(c, good["run_uuid"]) == [] and len(steplib.read(c, ids["run_uuid"])) == 3
    c.close()


def test_seconds_until_the_load_begins():
    engine, answers, _ = start()
    save(engine)
    c = connect()
    ids = runnerq.create(c, "loadtest", "https://app.example.com/", {"zones": ["ash"]}, "7", lambda d: True, cloud=True)
    runnerq.start_engine(c, ids["uuid"], "jti-begins")
    runnerq.set_engine_token(c, ids["uuid"], "rt")

    def said(status, **more):
        answers["/v1/runs/jti-begins"] = (200, {"status": status, **more})
        engine.poll()
        return engine.starts_in(ids["uuid"])

    assert said("queued", starts_in=5) is None
    assert said("running", starts_in=8) == 8 and engine.poll_pause() == cloudlib.WAITING_POLL_S
    for bad in ("8", True, -1, 0, 9999, None):
        assert said("running", starts_in=bad) is None, bad
    assert said("running") is None and engine.poll_pause() == runnerq.HEARTBEAT_S
    runnerq.finish(c, ids["uuid"], True)
    c.close()


def test_time_for_a_list_of_pages():
    from pagelib import needed

    urls = [f"https://a.example/{n}" for n in range(300)]
    assert needed("a11y", {"urls": urls[:2], "roles": ["guest", "student"]}) == 120 + 2 * 45 * 2
    assert needed("qa", {"crawl": True, "urls": urls[:1], "max_urls": 200, "roles": ["guest"]}) == 120 + 200 * 12
    assert needed("qa", {"crawl": True, "shots": True, "urls": urls[:1], "max_urls": 200}) == 120 + 200 * 18
    assert needed("lighthouse", {"urls": urls}) == 120 + 300 * 90 and needed("lighthouse", {"urls": urls * 5}) == 36000
    assert needed("qa", {}) == needed("scan", {"urls": urls}) == needed("a11y", None) == 0


def test_recorded_load():
    """Self-managed, too, a recording runs in the engine: as the steps of the tested website."""
    engine, _, _ = start()
    har = json.dumps(
        {
            "log": {
                "entries": [
                    {"request": {"method": "GET", "url": url}}
                    for url in ("https://app.example.com/shop?id=1", "https://other.example/x", "https://app.example.com/logo.png")
                ]
            }
        }
    )
    assert engine._plan({"kind": "load", "spec": har}, "app.example.com") == {"steps": [{"m": "GET", "p": "/shop?id=1"}]}


def test_load_test_with_a_token():
    """The engine keeps the results, the dashboard fetches them for its own ingest."""
    engine, answers, calls = start()
    c = connect()
    priv = X25519PrivateKey.generate()
    posts = []
    ticket = {
        "status": "ok",
        "ticket": "t.i.k",
        "jti": "jti-7",
        "max_minutes": 3,
        "job_public": base64.b64encode(jobseal.public_raw(priv.public_key())).decode(),
    }
    answers.update(
        {
            "/v1/zones": (200, {"zones": [{"zone": z, "ready": True, "load": True} for z in ("nbg1", "ash")]}),
            "/v1/tickets": (200, ticket),
            "/v1/runs": (202, {"run_token": "rt-7"}),
            "/v1/runs/jti-7": (200, {"status": "running"}),
        }
    )

    def ingest(path, token, body):
        posts.append((path, runnerq.token_job(c, token)["run_uuid"], body))
        return 201

    engine.ingest_post = ingest
    params = {"threads": 40, "rampup": 0, "duration": 60, "zones": ["ash", "nbg1"], "path": "/kurse?id=2"}

    def begin(domain="app.example.com"):
        try:
            return engine.start_load("7", params, domain)
        except (loadlib.LoadError, runnerq.JobError) as exc:
            return "refused: " + str(exc)

    def status(run):
        return runnerq.by_run(c, run)["status"]

    assert begin() == "refused: zone_unavailable" and calls == []  # not connected
    save(engine)
    assert begin("other.example") == "refused: ownership_unverified" and "/v1/tickets" not in [x[1] for x in calls]  # no ticket without the proof
    run = begin()
    assert [x for x in calls if x[1] == "/v1/tickets"] == [
        ("POST", "/v1/tickets", {"kind": "performance", "domain": "app.example.com", "minutes": 3, "zones": 2}, TOKEN)
    ]
    opened = jobseal.open_sealed(calls[-1][2]["job"], priv, "jti-7")
    assert (opened["ingest_url"], opened["write_token"], opened["params"]["zones"]) == ("", "", ["nbg1", "ash"])
    assert calls[-1][3] == ""  # the token goes to the ticket only
    # The own runner never gets it.
    assert runnerq.claim(c, 5) is None
    # Results arrive one after the other; what was handed over is not asked for again.
    live = {"n": 1, "path": "/live", "body": {"run_uuid": run, "zone": "ash", "samples": []}}
    answers["/v1/runs/jti-7/results?after=0"] = (200, {"items": [live]})
    engine.poll()
    assert posts == [("/live", run, live["body"])] and status(run) == "running"
    # Finished at the engine, but the result is not here yet: the run stays open.
    answers["/v1/runs/jti-7"] = (200, {"status": "done"})
    answers["/v1/runs/jti-7/results?after=1"] = (0, {})
    engine.poll()
    assert status(run) == "running"
    for bad in ({"n": 2, "path": "/account", "body": {}}, {"n": 1, "path": "/live", "body": {}}, {"n": 2, "path": "/ingest", "body": "x"}, "x"):
        answers["/v1/runs/jti-7/results?after=1"] = (200, {"items": [bad]})
        engine.poll()
    assert len(posts) == 1
    answers["/v1/runs/jti-7/results?after=1"] = (200, {"items": [{"n": 2, "path": "/ingest", "body": {"run_uuid": run}}]})
    engine.poll()
    assert posts[1][0] == "/ingest" and status(run) == "done"
    # A part of the servers did not start: the question reaches the page, the answer the engine.
    run = begin()
    job = runnerq.by_run(c, run)["uuid"]

    def go_on(sources):
        try:
            return engine.go_on(job, sources)
        except loadlib.LoadError as exc:
            return str(exc)

    offer = {"sources": {"nbg1": 1}, "threads": 20, "minutes": 1, "seconds_left": 250}
    answers["/v1/runs/jti-7/continue"] = (200, {"status": "queued"})
    answers["/v1/runs/jti-7/results?after=0"] = (200, {"items": []})
    answers["/v1/runs/jti-7"] = (200, {"status": "queued"})
    engine.poll()
    assert engine.offer_of(job) is None and go_on({"nbg1": 1}) == "not_asked"
    answers["/v1/runs/jti-7"] = (200, {"status": "queued", "offer": offer})
    engine.poll()
    assert engine.offer_of(job) == offer and status(run) == "queued"
    assert go_on({"ash": 1}) == "offer_changed" and go_on(None) == "offer_changed"
    assert go_on({"nbg1": 1}) is None and calls[-1][:3] == ("POST", "/v1/runs/jti-7/continue", {"sources": {"nbg1": 1}})
    kept = runnerq.by_run(c, run)["params"]
    assert (kept["zones"], kept["threads"]) == (["nbg1"], 20)
    assert kept["asked"] == {"zones": ["nbg1", "ash"], "sources": {}, "threads": 40} and engine.offer_of(job) is None
    # What it was charged stays with the run; nothing is known of a run whose engine says nothing.
    answers["/v1/runs/jti-7"] = (200, {"status": "done", "minutes": 1})
    engine.poll()
    assert (status(run), runnerq.by_run(c, run)["minutes"]) == ("done", 1)
    for said, kept in ((0, 0), (None, None), ("2", None), (-1, None)):
        run = begin()
        answers["/v1/runs/jti-7"] = (200, {"status": "failed", "error_code": "part_missing", "minutes": said})
        engine.poll()
        rec = runnerq.by_run(c, run)
        assert (rec["status"], rec["error_code"], rec["minutes"]) == ("failed", "part_missing", kept), said
    # Refusals have a reason of their own and leave no open job.
    for answer, reason in (
        ((401, {}), "engine_token"),
        ((402, {"error": "no_credit"}), "no_credit"),
        ((403, {"error": "terms_missing"}), "terms_missing"),
        ((409, {"error": "zone_unavailable"}), "zone_unavailable"),
        ((0, {}), "engine_unavailable"),
        ((503, {}), "engine_unavailable"),
        ((503, {"error": "unavailable"}), "account_unavailable"),
        ((200, {**ticket, "job_public": "x"}), "engine_rejected"),
        ((400, {"error": "<b>"}), "no_ticket"),
        ((409, {"error": "load_limit"}), "load_limit"),
    ):
        answers["/v1/tickets"] = answer
        answers["/v1/account"] = (401, {}) if reason == "engine_token" else (200, {"status": "ok"})
        assert begin() == "refused: " + reason
        assert runnerq.list_jobs(c, 1)[0]["minutes"] == 0  # never sent there, so free
        assert engine.state()["result"] == ("refused" if reason == "engine_token" else "ok"), reason
        engine._reset()
    stats = runnerq.stats(c)
    assert stats["queued"] == stats["running"] == 0
    # Disconnected: nothing is asked any more.
    engine.change("/api/engine/delete", {})
    calls.clear()
    engine.poll()
    assert engine.zones(1.0) == [] and calls == []
    c.close()


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
