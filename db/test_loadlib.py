#!/usr/bin/env python3
"""Load tests from several zones (db/loadlib.py): start values, recordings, adding up zones."""

import json

import loadlib as L

START = {"threads": 30, "rampup": 10, "duration": 60, "zones": ["sin", "nbg1"], "path": "/kurse?x=1"}


def refused(fn, code):
    try:
        fn()
    except L.LoadError as exc:
        assert str(exc) == code, exc
        return
    raise AssertionError("expected " + code)


def part(zone, samples=100, errors=0, ms=100, **over):
    bucket = next(b for b in range(400) if 1.05**b >= ms)
    return {
        "zone": zone,
        "threads": 5,
        "samples": samples,
        "errors": errors,
        "sum_ms": samples * ms,
        "min_ms": ms,
        "max_ms": ms,
        "bytes": 10,
        "seconds": 10,
        "connect_ms": 3,
        "codes": {"2xx": samples - errors, "5xx": errors},
        "hist": {str(bucket): samples},
        **over,
    }


def test_start_values():
    p = L.start_params(START)
    assert p["zones"] == ["nbg1", "sin"] and p["path"] == "/kurse?x=1" and L.minutes(p) == 3
    for bad in (
        {"threads": 4501},
        {"threads": True},
        {"duration": "60"},
        {"path": "https://evil.example"},
        {"path": "/a b"},
        {"path": "/\\evil"},
        {"plan": "../x"},
    ):
        refused(lambda b=bad: L.start_params({**START, **b}), "bad_load")
    for bad in ([], ["Mars"], ["../x"], [7], ["nbg1", "nbg1"], "nbg1"):
        refused(lambda b=bad: L.start_params({**START, "zones": b}), "bad_zone")
    refused(lambda: L.start_params({**START, "threads": 3, "sources": {"nbg1": 3}}), "few_users")
    refused(lambda: L.start_params({**START, "threads": 1001}), "many_users")
    refused(lambda: L.start_params({**START, "zones": ["nbg1", "ash", "bfra", "btyo"]}), "many_zones")
    p = L.start_params({**START, "threads": 4500, "zones": ["btyo", "bfra", "nbg1"], "sources": {"nbg1": 3, "bfra": 3, "btyo": 3}})
    assert p["zones"] == ["nbg1", "bfra", "btyo"] and L.sources_by_cloud(p) == {"hetzner": 3, "bunny": 6}
    p = L.start_params({**START, "threads": 10, "zones": ["atyo", "btyo"], "sources": {"atyo": 2}})
    assert p["zones"] == ["btyo", "atyo"] and L.sources_by_cloud(p) == {"bunny": 1, "aws": 2}
    # Zones of a new provider: the engine says whose they are. They come after the known ones.
    p = L.start_params({**START, "zones": ["xosl", "swaw", "fsn1"], "sources": {"xosl": 2}})
    assert p["zones"] == ["fsn1", "swaw", "xosl"] and p["sources"] == {"xosl": 2}
    assert L.sources_by_cloud(p, {"xosl": "newcloud"}) == {"hetzner": 1, "scaleway": 1, "newcloud": 2}


def entry(url, at="2026-12-26T10:00:00Z", method="GET", ctype="text/html", headers=(), body=None):
    req = {"url": url, "method": method, "headers": [{"name": k, "value": v} for k, v in headers]}
    if body:
        req["postData"] = {"text": body}
    return {"startedDateTime": at, "request": req, "response": {"headers": [{"name": "Content-Type", "value": ctype}]}}


def test_steps_from_a_recording():
    har = {
        "log": {
            "entries": [
                entry(
                    "https://shop.example.com/login",
                    headers=[("Cookie", "sid=1"), ("Authorization", "x"), (":method", "GET"), ("X-Test", "a"), ("X-Bad", "a\r\nHost: evil")],
                ),
                entry("https://shop.example.com/a.css", ctype="text/css"),
                entry("https://cdn.example.net/x"),
                entry("https://shop.example.com/login?n=1", "2026-12-26T10:00:20Z", "POST", body="user=u"),
            ]
        }
    }
    steps = L.steps_from_har(json.dumps(har), "shop.example.com")
    assert steps == [{"m": "GET", "p": "/login", "h": {"x-test": "a"}}, {"m": "POST", "p": "/login?n=1", "b": "user=u", "w": 5000}]
    refused(lambda: L.steps_from_har(json.dumps(har), "other.example.com"), "recording_other_site")
    refused(lambda: L.steps_from_har("{", "shop.example.com"), "recording_invalid")
    big = {"log": {"entries": [entry("https://shop.example.com/", body="x" * 600000)] * 2}}
    refused(lambda: L.steps_from_har(json.dumps(big), "shop.example.com"), "recording_too_large")


def test_zones_add_up():
    params = L.start_params(START)
    a, b = L.clean_part(part("nbg1", 300, 0, 50), params), L.clean_part(part("sin", 100, 10, 400), params)
    ok, k = L.merge([b, a], params)
    assert ok and k["samples"] == 400 and k["error_pct"] == 2.5 and k["rps"] == 40.0
    assert k["avg_ms"] == 138 and k["min_ms"] == 50 and k["max_ms"] == 400 and 380 <= k["p95_ms"] <= 400
    assert [z["zone"] for z in k["zones"]] == ["nbg1", "sin"] and k["params"]["zone"] == "nbg1, sin"
    # One zone missing, too many errors, no answer at all: never passed.
    ok, k = L.merge([a], params)
    assert not ok and k["missing_zones"] == ["sin"]
    assert not L.merge([a, L.clean_part(part("sin", 100, 60), params)], params)[0]
    page = {"samples": 50, "errors": 1, "sum_ms": 500, "min_ms": 1, "max_ms": 20, "hist": {"40": 50}}
    paged = L.clean_part({**part("nbg1"), "steps": [{"name": "/", **page}, {"name": "/shop", **page}]}, params)
    k = L.merge([paged], {**params, "paths": ["/", "/shop"]})[1]
    assert (k["by_page"], k["params"]["path"], [s["path"] for s in k["steps"]]) == (True, "/, /shop", ["/", "/shop"])
    early = L.clean_part({**part("sin", 1000, 20), "seconds": 126, "stopped": True}, params)
    ok, k = L.merge([a, early], params)
    assert (ok, k["stopped_s"]) == (False, 126) and "stopped_s" not in L.merge([a, b], params)[1]
    mine = L.clean_part({**part("sin", 1000, 20), "seconds": 126, "stopped": True, "by_user": True}, params)
    ok, k = L.merge([{**mine, "zone": "nbg1"}, mine], params)
    assert (ok, k["stopped_s"], k["stopped_by_user"]) == (True, 126, True)
    ok, k = L.merge([{**early, "zone": "nbg1"}, mine], params)
    assert (ok, "stopped_by_user" in k) == (False, False), "too many errors count more"
    assert not L.merge([L.clean_part(part(z, 0), params) for z in params["zones"]], params)[0]


def test_values_of_each_step():
    params = L.start_params(START)

    def step(name, samples, errors, ms):
        return {k: v for k, v in part("x", samples, errors, ms).items() if k in ("samples", "errors", "sum_ms", "min_ms", "max_ms", "hist")} | {"name": name}

    a = part("nbg1", 30, steps=[step("Home", 10, 0, 100), step("Home", 10, 5, 50), step("Never", 0, 0, 1) | {"min_ms": None, "max_ms": None, "hist": {}}])
    b = part("sin", 10, steps=[step("Home", 10, 0, 300), "bad", {"name": 7, "samples": -1}])
    k = L.merge([L.clean_part(x, params) for x in (a, b)], params)[1]
    assert [(s["name"], s["samples"], s["error_pct"], s["avg_ms"], s["max_ms"]) for s in k["steps"]] == [
        ("Home", 20, 0.0, 200, 300),
        ("Home", 10, 50.0, 50, 50),
        ("Never", 0, 0.0, None, None),
        ("7", 0, 0.0, None, None),
    ]
    assert 280 <= k["steps"][0]["p95_ms"] <= 300
    assert "steps" not in L.merge([L.clean_part(part("nbg1"), params)], params)[1]
    k = L.merge([L.clean_part({**a, "steps": [{**a["steps"][0], "path": "//evil.example"}, a["steps"][2]]}, params)], {**params, "pages": {"Never": "/n"}})[1]
    assert [s.get("path") for s in k["steps"]] == [None, "/n"]  # only from our own reading of the plan, never from the source


def test_several_sources_in_a_zone():
    p = L.start_params({**START, "sources": {"nbg1": 2, "sin": 1}})
    assert p["sources"] == {"nbg1": 2} and L.sources(p) == ["nbg1", "nbg1-2", "sin"]
    assert "sources" not in L.start_params({**START, "sources": {"nbg1": 1}})
    for bad in (["nbg1"], {"ash": 2}, {"nbg1": 0}, {"nbg1": 4}, {"nbg1": True}, {"nbg1": "2"}):
        refused(lambda b=bad: L.start_params({**START, "sources": b}), "bad_sources")
    refused(lambda: L.start_params({**START, "threads": 3, "sources": {"nbg1": 2, "sin": 2}}), "few_users")
    # Both sources of a zone are one line of the result; one that stays silent makes its zone incomplete.
    parts = [L.clean_part(part(z, 100, 0, ms, connect_ms=ms), p) for z, ms in (("nbg1-2", 50), ("nbg1", 80), ("sin", 300))]
    ok, k = L.merge(parts, p)
    assert ok and [(z["zone"], z["threads"], z["samples"], z["connect_ms"]) for z in k["zones"]] == [("nbg1", 10, 200, 50), ("sin", 5, 100, 300)]
    assert k["params"]["zone"] == "nbg1 (2), sin" and k["samples"] == 300
    ok, k = L.merge(parts[1:], p)
    assert not ok and k["missing_zones"] == ["nbg1"] and len(k["zones"]) == 2
    refused(lambda: L.clean_part(part("nbg1-3"), p), "bad_part")
    # The limit of steps counts per source.
    L.check_size({"threads": 500, "zones": ["nbg1"], "sources": {"nbg1": 2}}, {"steps": [{}] * 100})


def test_preview_on_the_own_runner():
    p = L.preview_params({"threads": 100, "duration": 600, "zones": ["nbg1"], "rampup": 0}, "https://a.example.com/x?y=1")
    assert p == {"threads": 100, "duration": 600, "rampup": 10, "zones": ["local"], "zone": "local", "path": "/x?y=1", "plan": ""}
    assert L.preview_params({"threads": 3, "duration": 60}, "https://a.example.com")["path"] == "/"
    bad_values = [{"threads": n, "duration": s} for n, s in ((101, 60), (5, 601), (True, 60), (5, 59), (2, 60))]
    for bad in (None, {}, *bad_values):
        refused(lambda bad=bad: L.preview_params(bad, "https://a.example.com/"), "bad_load")
    for small in ({"threads": 2}, {"duration": 59}):
        refused(lambda small=small: L.start_params({**START, **small}), "bad_load")
    refused(lambda: L.start_params({**START, "zones": ["local"]}), "bad_zone")  # the engine has no such zone
    ok, k = L.merge([L.clean_part(part("local", 100), p)], p)
    assert ok and k["zones"][0]["zone"] == "local" and k["params"]["zone"] == "local" and k["missing_zones"] == []


def test_numbers_of_a_zone_are_not_trusted():
    zones = {"zones": ["nbg1"]}
    refused(lambda: L.clean_part(part("ash"), zones), "bad_part")
    refused(lambda: L.clean_part([], zones), "bad_part")
    p = L.clean_part(part("nbg1", samples=5, errors=99, seconds=float("nan"), hist={"9999": 1, "x": 2, "3": -1}, codes={"evil": 1}), zones)
    assert p["errors"] == 5 and p["seconds"] == 0.0 and p["hist"] == {} and p["codes"] == {}


def test_size_of_one_source():
    flow = {"steps": [{}] * 50}
    L.check_size({"threads": 500, "zones": ["nbg1"]}, flow)
    L.check_size({"threads": 500, "zones": ["nbg1", "ash"]}, {"steps": [{}] * 100})
    for work in ({"steps": [{}] * 51}, {"plan": {"jmx": '<HTTPSamplerProxy testclass="HTTPSamplerProxy">' * 51}}):
        try:
            L.check_size({"threads": 500, "zones": ["nbg1"]}, work)
            raise AssertionError("too large, but accepted")
        except L.LoadError as exc:
            assert str(exc) == "load_too_large"


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
    print(f"OK ({len(fns)} loadlib tests)")
