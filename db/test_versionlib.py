#!/usr/bin/env python3
"""versionlib without a database: reports, answers of moodle.org, rating."""

import http.server
import os
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import versionlib as vl  # noqa: E402

NOW = 1_800_000_000
CORE = {"version": "2025100601.00", "release": "5.1.1 (Build: 20251208)", "branch": "5.1"}


def refused(data):
    try:
        vl.clean(data)
    except vl.Refused:
        return True
    return False


def offer(version, release, **more):
    return {"version": version, "release": release, **more}


def test_clean():
    assert vl.clean({"core": None, "plugins": []}) == (None, [])
    core, plugins = vl.clean(
        {
            "core": {**CORE, "version": 2025100601.02, "release": "5.1\n" + "x" * 200},
            "plugins": [
                {"component": "mod_b", "name": "B", "version": 2026010100, "release": None},
                {"component": "mod_a", "version": "2026010100"},
                {"component": "../x", "version": "1"},
                {"component": "mod_c", "version": "x"},
                {"component": "mod_d", "version": True},
                5,
            ],
        }
    )
    assert core["version"] == "2025100601.02" and len(core["release"]) == 100 and "\n" not in core["release"]
    assert plugins == [
        {"component": "mod_a", "name": "mod_a", "version": "2026010100", "release": ""},
        {"component": "mod_b", "name": "B", "version": "2026010100", "release": ""},
    ]
    for bad in (
        {},
        {"core": CORE},
        {"core": {**CORE, "branch": "5.1&x=1"}, "plugins": []},
        {"core": {**CORE, "version": ""}, "plugins": []},
        {"core": {**CORE, "branch": 5.1}, "plugins": []},
        {"core": CORE, "plugins": [{}] * 501},
        {"core": None, "plugins": [{}]},
    ):
        assert refused(bad), bad


def test_look_up():
    asked = []

    def ask(name, params):
        asked.append((name, params))
        if name == "updates.php":
            return {"updates": {"core": [offer("2025100604", "5.1.4", maturity=200), offer("2026100100", "6.0dev", maturity=50), "x"]}}
        return {
            "mod_a": {"pluginfo": {"version": offer(2026010100, "2.0", maturity=200)}},
            "mod_b": {"pluginfo": {"version": False}},
            "mod_beta": {"pluginfo": {"version": offer(2026010100, "2.0", maturity=100)}},
        }.get(params["plugin"])

    plugins = [{"component": c} for c in ("mod_a", "mod_b", "mod_beta", "local_own")]
    assert vl.look_up(CORE, plugins, ask) == {
        "core": [offer("2025100604", "5.1.4")],
        "plugins": {"mod_a": offer("2026010100", "2.0"), "mod_b": {}, "mod_beta": {}, "local_own": None},
    }
    assert asked[0] == ("updates.php", {"version": "2025100601.00", "branch": "5.1"})
    assert asked[1] == ("pluginfo.php", {"plugin": "mod_a", "minversion": 0, "branch": "5.1"})

    def flaky(name, params):
        if params.get("plugin") in broken:
            raise OSError
        return ask(name, params)

    broken = {"mod_a"}
    assert "mod_a" not in vl.look_up(CORE, plugins, flaky)["plugins"]
    broken = {p["component"] for p in plugins}
    for down in (flaky, lambda *_: None, lambda *_: {"updates": {"core": "x"}}):
        try:
            vl.look_up(CORE, plugins, down)
        except (OSError, ValueError):
            continue
        raise AssertionError("a service that is down was taken for an answer")


def test_rate_core():
    fix, old_fix, major, weekly = (
        offer("2025100604.00", "5.1.4 (Build: 1)"),
        offer("2025100602.00", "5.1.2"),
        offer("2026042002.00", "5.2.2"),
        offer("2025100601.05", "5.1.1+ (Build: 2)"),
    )

    def rate(offers, core=CORE):
        return vl.rate_core(core, {"core": offers})

    assert rate([]) == ("ok", []) == rate([weekly, offer("2024100700.00", "4.5")])
    assert rate([major]) == ("warn", [{**major, "kind": "branch"}])
    assert rate([major, fix, old_fix]) == ("down", [{**fix, "kind": "fix"}, {**major, "kind": "branch"}])
    assert rate([offer("2036042002.00", "5.10.2")])[0] == "warn"


def test_rate_site():
    plugins = [{"component": c, "name": c, "version": "2026010100.5", "release": ""} for c in ("mod_new", "mod_same", "mod_none", "mod_own", "mod_late")]
    found = {"core": [], "plugins": {"mod_new": offer("2026010101", "2"), "mod_same": offer("2026010100.50", "1"), "mod_none": {}, "mod_own": None}}
    row = {
        "domain": "a.example",
        "app": "moodle",
        "core": CORE,
        "plugins": plugins,
        "found": found,
        "reported": NOW - 100,
        "checked": NOW - 50,
        "tried": NOW - 50,
    }
    site = vl.rate(row, NOW)
    assert (site["state"], site["problem"]) == ("warn", "")
    assert [(p["state"], p["why"], bool(p["url"])) for p in site["plugins"]] == [
        ("warn", "", True),
        ("ok", "", True),
        ("unknown", "unsupported", True),
        ("unknown", "unlisted", False),
        ("unknown", "unchecked", False),
    ]
    assert vl.rate({**row, "plugins": plugins[1:]}, NOW)["state"] == "ok"  # own plugins do not hide that the rest is current

    def at(**more):
        s = vl.rate({**row, **more}, NOW)
        return s["state"], s["problem"]

    assert at(reported=None, checked=None, tried=None, core=None, plugins=[], found={}) == ("unknown", "off")
    assert at(reported=NOW - 4 * 86400) == ("unknown", "stale")
    assert at(checked=None, tried=None, found={}) == ("unknown", "waiting")
    assert at(checked=None, tried=NOW - 50, found={}) == ("unknown", "failed")
    assert at(checked=NOW - 86400, tried=NOW - 50) == ("warn", "failed")  # the last comparison still counts


def test_fetch():
    class Service(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            seen.append((self.path, dict(self.headers)))
            code, body = answers[self.path.split("?")[0].strip("/")]
            self.send_response(code)
            if code == 302:
                self.send_header("Location", "http://127.0.0.1/elsewhere")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    seen = []
    answers = {
        "ok": (200, b'{"status": "OK", "n": 1}'),
        "none": (404, b""),
        "down": (503, b""),
        "away": (302, b""),
        "odd": (200, b"<html>"),
        "error": (200, b'{"status": "ERROR"}'),
        "big": (200, b" " * (vl.MAX_BYTES + 1)),
    }
    srv = http.server.HTTPServer(("127.0.0.1", 0), Service)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    api, vl.API = vl.API, f"http://127.0.0.1:{srv.server_address[1]}/"
    try:
        assert vl.fetch("ok", {"plugin": "mod_a"})["n"] == 1 and vl.fetch("none", {}) is None
        assert seen[0][0] == "/ok?plugin=mod_a&format=json" and seen[0][1]["User-Agent"] == "testballoon-dashboard"
        for bad in ("down", "away", "odd", "error", "big"):
            try:
                vl.fetch(bad, {})
            except (OSError, ValueError):
                continue
            raise AssertionError(bad)
    finally:
        vl.API = api
        srv.shutdown()


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
    print(f"OK ({len(tests)} tests)")
