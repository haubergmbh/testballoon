#!/usr/bin/env python3
"""HTTP-level smoke tests for the ingest service (app.py): routing + bearer auth + the write endpoints
driven through a REAL in-process http.server. psycopg2 is stubbed (a RETURNING id), so no DB is needed.
Complements the pure-function test_app.py.

Run: `python3 test_app_http.py` → exits 0 and prints OK. Stdlib only; not shipped in the image.
"""

import base64
import http.client
import json
import os
import sys
import tempfile
import threading
import types

os.environ["INGEST_TOKEN"] = "tok"
# /screenshot + /trace write bytes under SCREENSHOTS_DIR (read at import) — point it at a writable temp dir
# so the happy path actually persists a file instead of failing on the /screenshots default mount.
os.environ["SCREENSHOTS_DIR"] = tempfile.mkdtemp(prefix="sqa-ingest-test-")


_EXECUTED = []


class _Cur:
    def __init__(self):
        self.description = []

    def execute(self, sql, params=None):
        _EXECUTED.append((sql, params))
        pass

    def fetchone(self):
        return None if "run_deleted" in _EXECUTED[-1][0] else (1,)

    def fetchall(self):
        return []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class _Conn:
    def __init__(self):
        self.autocommit = False

    def cursor(self):
        return _Cur()

    def commit(self):
        pass

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


_fake = types.ModuleType("psycopg2")
_fake.connect = lambda **kw: _Conn()
sys.modules["psycopg2"] = _fake

from http.server import ThreadingHTTPServer  # noqa: E402

import app  # noqa: E402

_httpd = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
_PORT = _httpd.server_address[1]
threading.Thread(target=_httpd.serve_forever, daemon=True).start()


def _req(method, path, headers=None, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", _PORT, timeout=5)
    conn.request(method, path, body=body, headers=headers or {})
    resp = conn.getresponse()
    data = resp.read()
    conn.close()
    return resp.status, data


def _bearer():
    return {"Authorization": "Bearer tok", "Content-Type": "application/json"}


def test_health_open():
    assert _req("GET", "/health")[0] == 200


def test_ingest_requires_bearer():
    assert _req("POST", "/ingest", {"Content-Type": "application/json"}, "{}")[0] == 401
    assert _req("POST", "/ingest", {"Authorization": "Bearer wrong"}, "{}")[0] == 401


def test_ingest_ok_with_bearer():
    status, body = _req("POST", "/ingest", _bearer(), json.dumps({"run_uuid": "r1", "passed": 1}))
    assert status == 201
    assert json.loads(body).get("ok") is True


def test_a_stopped_run_has_no_verdict():
    del _EXECUTED[:]
    result = {
        "run_uuid": "r2",
        "passed": 1,
        "failed": 0,
        "suite": "accessibility",
        "kpis": {"crawl": {"stopped": True}},
        "checks": [{"url": "https://a/", "state": "ok"}, {"url": "https://a/b", "state": "skipped"}],
    }
    assert _req("POST", "/ingest", _bearer(), json.dumps(result))[0] == 201
    row = next(p for _, p in _EXECUTED if p and "cancelled" in p)
    assert any(isinstance(v, str) and '"pages": {"checked": 1, "total": 2}' in v for v in row)
    assert "passed" not in row


def test_traces_too_large_are_counted():
    del _EXECUTED[:]
    assert _req("POST", "/ingest", _bearer(), json.dumps({"run_uuid": "r3", "passed": 1, "failed": 1, "traces_too_large": 2}))[0] == 201
    assert any(isinstance(v, str) and v == '{"pass_rate": 0.5, "traces_too_large": 2}' for _, p in _EXECUTED for v in p or ())


def test_routes_of_a_plugin():
    """They need the same token as the other addresses, and what they raise never reaches the caller."""

    def route(data):
        if data.get("fail"):
            raise RuntimeError("secret detail")
        return 201, {"got": data}

    prev, app.PLUGINS = app.PLUGINS, types.SimpleNamespace(ingest_routes={"/mine": route})
    try:
        assert _req("POST", "/mine", {"Content-Type": "application/json"}, "{}")[0] == 401
        status, body = _req("POST", "/mine", _bearer(), '{"a": 1}')
        assert status == 201 and json.loads(body) == {"got": {"a": 1}}
        status, body = _req("POST", "/mine", _bearer(), '{"fail": 1}')
        assert status == 500 and "secret" not in str(body)
        assert _req("POST", "/other", _bearer(), "{}")[0] == 404
    finally:
        app.PLUGINS = prev


def test_former_ai_runner_endpoints_are_gone():
    assert _req("GET", "/run/r1", _bearer())[0] == 404
    assert _req("POST", "/ai_eval", _bearer(), json.dumps({"run_uuid": "r1", "task_uuid": "t1"}))[0] == 404


_PNG_B64 = base64.b64encode(b"\x89PNG\r\n\x1a\n-fake-bytes").decode()


def test_screenshot_requires_bearer():
    assert _req("POST", "/screenshot", {"Content-Type": "application/json"}, "{}")[0] == 401
    assert _req("POST", "/screenshot", {"Authorization": "Bearer wrong"}, "{}")[0] == 401


def test_screenshot_needs_run_uuid_and_image():
    # Both run_uuid and image_b64 are required → 400 when either is absent.
    assert _req("POST", "/screenshot", _bearer(), json.dumps({"label": "x"}))[0] == 400
    assert _req("POST", "/screenshot", _bearer(), json.dumps({"run_uuid": "r1"}))[0] == 400
    assert _req("POST", "/screenshot", _bearer(), json.dumps({"run_uuid": "r1", "image_b64": ""}))[0] == 400


def test_screenshot_ok_persists_and_returns_id():
    status, body = _req(
        "POST",
        "/screenshot",
        _bearer(),
        json.dumps({"run_uuid": "r1", "kind": "page", "page_url": "/dash", "width": 10, "height": 10, "sha256": "deadbeef", "image_b64": _PNG_B64}),
    )
    assert status == 201, body
    out = json.loads(body)
    assert out.get("ok") is True and "id" in out


def test_trace_requires_bearer_and_run_and_zip():
    assert _req("POST", "/trace", {"Content-Type": "application/json"}, "{}")[0] == 401
    assert _req("POST", "/trace", _bearer(), json.dumps({"run_uuid": "r1"}))[0] == 400  # no zip_b64
    assert _req("POST", "/trace", _bearer(), json.dumps({"zip_b64": _PNG_B64}))[0] == 400  # no run_uuid


def test_trace_ok_persists_and_returns_id():
    status, body = _req("POST", "/trace", _bearer(), json.dumps({"run_uuid": "r1", "label": "login", "zip_b64": _PNG_B64}))
    assert status == 201, body
    assert json.loads(body).get("ok") is True


def _files():
    return sorted(os.path.join(d, f) for d, _, names in os.walk(app.SCREENSHOTS_DIR) for f in names)


def test_length_is_checked_before_anything_is_read():
    for path, most in (("/ingest", 20), ("/live", 1), ("/screenshot", 41), ("/trace", 34)):
        head = {**_bearer(), "Content-Length": str(most * 1024 * 1024 + 1)}
        if path != "/live":  # needs a run token
            assert _req("POST", path, head)[0] == 413, path
    for length in ("-1", "x"):
        assert _req("POST", "/ingest", {**_bearer(), "Content-Length": length})[0] == 400, length
    assert _req("POST", "/ingest", _bearer(), "[]")[0] == 400


def test_refused_files_leave_nothing_behind():
    before, limits = _files(), (dict(app.FILE_MAX_BYTES), app.RUN_MAX_FILES, app.RUN_MAX_BYTES)

    def shot(run, name, size, **over):
        body = {"run_uuid": run, "page_url": name, "image_b64": base64.b64encode(b"x" * size).decode(), **over}
        return _req("POST", "/screenshot", _bearer(), json.dumps(body))[0]

    try:
        app.FILE_MAX_BYTES.update({"/screenshot": 30, "/trace": 30})
        assert shot("big", "/a", 40) == 413
        assert shot("big", "/a", 30, thumb_b64=base64.b64encode(b"x" * 40).decode()) == 413
        assert shot("big", "/a", 1, image_b64=7) == 400 and shot("big", "/a", 1, image_b64="a") == 400
        trace = {"run_uuid": "big", "zip_b64": base64.b64encode(b"x" * 40).decode()}
        assert _req("POST", "/trace", _bearer(), json.dumps(trace))[0] == 413
        assert _files() == before
        app.RUN_MAX_FILES = 2
        assert [shot("many", n, 30) for n in ("/a", "/b", "/c", "/a")] == [201, 201, 413, 201]
        app.RUN_MAX_FILES, app.RUN_MAX_BYTES = 9, 70
        assert [shot("many", n, 30) for n in ("/c", "/b")] == [413, 201]
        assert shot("other", "/a", 30) == 201
        kept = _files()
        assert len(kept) == len(before) + 3
        fetch, _Cur.fetchone = _Cur.fetchone, lambda self: (1,)  # the run was deleted meanwhile
        try:
            assert shot("gone", "/a", 30, thumb_b64="eA==") == 403
        finally:
            _Cur.fetchone = fetch
        assert _files() == kept
    finally:
        app.FILE_MAX_BYTES.update(limits[0])
        app.RUN_MAX_FILES, app.RUN_MAX_BYTES = limits[1:]


def test_unknown_path_404():
    assert _req("POST", "/nope", _bearer(), "{}")[0] == 404


def test_runner_write_token_only_for_its_own_run_and_result_paths():
    app._db_path_setup()
    import runnerq

    prev = runnerq.token_job
    runnerq.token_job = lambda conn, t: {"uuid": "j1", "run_uuid": "r-own", "kind": "a11y", "origin": "scheduled"} if t == "jobtoken-" + "x" * 30 else None
    job = {"Authorization": "Bearer jobtoken-" + "x" * 30, "Content-Type": "application/json"}
    own, app.PLUGINS = app.PLUGINS, types.SimpleNamespace(ingest_routes={"/mine": lambda data: (201, {})})
    try:
        assert _req("POST", "/ingest", job, json.dumps({"run_uuid": "r-own", "passed": 1}))[0] == 201
        assert _req("POST", "/ingest", job, json.dumps({"run_uuid": "r-other", "passed": 1}))[0] == 403
        assert _req("POST", "/ingest", job, "[]")[0] == 403
        assert _req("POST", "/trace", job, json.dumps({"run_uuid": "r-other", "zip_b64": "eA=="}))[0] == 403
        for path in ("/mine",):
            assert _req("POST", path, job, json.dumps({"run_uuid": "r-own"}))[0] == 401, path
        bad = {"Authorization": "Bearer jobtoken-" + "y" * 30, "Content-Type": "application/json"}
        assert _req("POST", "/ingest", bad, json.dumps({"run_uuid": "r-own"}))[0] == 401
    finally:
        runnerq.token_job, app.PLUGINS = prev, own


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    try:
        for fn in fns:
            fn()
    finally:
        _httpd.shutdown()
    print(f"OK ({len(fns)} http tests)")
