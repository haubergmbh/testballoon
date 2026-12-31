#!/usr/bin/env python3
"""Background jobs and the rate limit without a database."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unattended as ua  # noqa: E402


class FakeConn:
    def __init__(self, free=True):
        self.free, self.closed = free, False

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params):
        assert "pg_try_advisory_lock" in sql and params[0].startswith("dashjob:")

    def fetchone(self):
        return (self.free,)

    def close(self):
        self.closed = True


def test_jobs_run_when_due_and_survive_errors():
    calls, logs, conns = [], [], []

    def connect():
        conns.append(FakeConn())
        return conns[-1]

    def bad():
        raise ValueError("secret detail")

    r = ua.JobRunner(
        [{"name": "a.bad", "every_s": 15, "fn": bad}, {"name": "a.ok", "every_s": 30, "fn": lambda: calls.append(1)}],
        connect,
        lambda *a, **k: logs.append((a, k)),
    )
    assert r.tick(100) == ["a.ok"]
    assert r.tick(110) == [] and r.tick(116) == [] and r.tick(130) == ["a.ok"]
    assert len(calls) == 2 and len(logs) == 2 and "secret detail" not in repr(logs)
    assert conns and all(c.closed for c in conns)


def test_a_locked_job_is_skipped():
    calls = []
    r = ua.JobRunner([{"name": "a.ok", "every_s": 15, "fn": lambda: calls.append(1)}], lambda: FakeConn(free=False), lambda *a, **k: None)
    assert r.tick(1) == [] and calls == []


def test_rate_limit():
    lim = ua.RateLimiter(limit=2, window_s=60, max_keys=2)
    assert [lim.allow("a", t) for t in (0, 1, 2)] == [True, True, False]
    assert lim.allow("b", 3) and lim.allow("a", 61)
    assert not lim.allow("c", 62)  # full table: refuse instead of growing
    assert lim.allow("c", 130)


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
