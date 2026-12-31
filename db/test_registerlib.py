#!/usr/bin/env python3
"""Pure tests of the registration: address, answers, checks of the form and the fixed lists of the usage data."""

import json

import registerlib as rl


class Opener:
    def __init__(self, answer):
        self.answer, self.req = answer, None

    def open(self, req, timeout):
        self.req = req
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, n):
        return (self.answer if isinstance(self.answer, str) else json.dumps(self.answer)).encode()[:n]


def test_base_url():
    assert rl.base_url("") == rl.base_url(None) == rl.base_url("off") == rl.base_url("http://app.example.com") == ""
    assert rl.base_url("https://dev.example.com/ ") == "https://dev.example.com"


def test_call():
    op = Opener({"status": "ok"})
    assert rl.call(op, "https://m.example", "sync", {"key": "k"}) == {"status": "ok"}
    assert op.req.full_url == "https://m.example/sync"
    assert json.loads(op.req.data) == {"key": "k"}
    for bad in ("<html>", [], {}, [{"status": "ok"}], {"status": 1}, {"error": "x"}):
        try:
            rl.call(Opener(bad), "https://m.example", "sync", {})
        except rl.Unreachable as exc:
            assert "x" != str(exc)
        else:
            raise AssertionError(bad)


def test_form():
    good = {"email": " kim@example.com ", "firstname": "Kim", "lastname": "M", "organisation": "S", "orgtype": "school", "country": "DE"}
    form, move, errors = rl._clean({**good, "move": "", "extra": "x"})
    assert not errors and move == "" and form["email"] == "kim@example.com" and "extra" not in form
    assert rl._clean({})[2] == {k: "required" for k in ("email", "firstname", "lastname", "organisation", "orgtype", "country")}
    for field, value in (("email", "nobody"), ("firstname", "a\nb"), ("organisation", "x" * 256), ("move", "abc")):
        assert rl._clean({**good, field: value})[2] == {field: "invalid"}, field


def test_job_values():
    base = [("runs", ""), ("start", "manual"), ("place", "own")]
    assert rl.job_values("qa", {"spec_uuid": "s", "path": "/secret"}, False, False) == base
    assert rl.job_values("accessibility", {"preset": "https://x.example"}, False, False) == base  # not in the list: left out
    assert rl.job_values("accessibility", {}, True, True) == [("runs", ""), ("start", "automatic"), ("place", "cloud"), ("preset", "wcag21aa")]
    lh = rl.job_values("lighthouse", {"form_factor": "desktop", "categories": ["seo", "secret"], "budgets": {"lcp": 2500}}, False, False)
    assert lh[3:] == [("device", "desktop"), ("category", "seo"), ("budgets", "yes")]
    load = {"threads": 51, "duration": 61, "zones": ["sin", "nbg1", "moon"], "plan": "recording-uuid", "path": "/shop?user=1"}
    assert rl.job_values("performance", load, False, True)[3:] == [
        ("users", "51-100"),
        ("minutes", "2-5"),
        ("zone", "nbg1"),
        ("zone", "sin"),
        ("flow", "recording"),
    ]
    assert rl.job_values("performance", {"threads": 9999, "duration": "x"}, False, False)[3:] == [("flow", "address")]


def test_sync_due():
    system = {"address": "https://a.example", "edition": "os", "version": "v1"}
    reg = {"state": "confirmed", "sent": system, "tried": 0}
    assert not rl._sync_due(reg, system, 6 * rl.DAY) and rl._sync_due(reg, system, 7 * rl.DAY)
    assert rl._sync_due(reg, {**system, "version": "v2"}, rl.HOUR)
    fresh = {"state": "pending", "since": 0, "tried": 0}
    assert not rl._sync_due(fresh, system, 60) and rl._sync_due(fresh, system, 120)
    assert not rl._sync_due({**fresh, "tried": 2 * rl.HOUR}, system, 2 * rl.HOUR + 200)


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
    print(f"OK ({len(tests)} tests)")
