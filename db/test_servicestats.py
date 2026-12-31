#!/usr/bin/env python3
"""Pure tests for the service status: cgroup values, sanitising, probes. No DB needed."""

import http.server
import json
import os
import tempfile
import threading

import servicestats as s


def write(root, **files):
    for name, text in files.items():
        with open(os.path.join(root, name.replace("__", ".")), "w", encoding="ascii") as fh:
            fh.write(text)


def test_sampler_reads_cgroup_v2():
    with tempfile.TemporaryDirectory() as root:
        now = [100.0]
        write(
            root,
            cpu__stat="usage_usec 1000000\nuser_usec 5\n",
            cpu__max="150000 100000\n",
            memory__current="1000\n",
            memory__stat="anon 1\ninactive_file 300\n",
            memory__max="4000\n",
        )
        sampler = s.Sampler("v1.2.3", root=root, clock=lambda: now[0])
        now[0] = 110.0
        write(root, cpu__stat="usage_usec 6000000\n")
        assert sampler.sample() == {"version": "v1.2.3", "uptime_s": 10, "cpu_pct": 50.0, "cpu_limit": 1.5, "mem_used": 700, "mem_limit": 4000}
        now[0] = 120.0
        assert sampler.sample()["cpu_pct"] == 0.0


def test_sampler_without_limits_or_cgroup():
    with tempfile.TemporaryDirectory() as root:
        write(root, cpu__max="max 100000\n", memory__current="1000\n", memory__max="max\n")
        assert set(s.Sampler(root=root).sample()) == {"uptime_s", "mem_used"}
    assert set(s.Sampler(root="/nonexistent").sample()) == {"uptime_s"}


def test_clean_drops_everything_unknown():
    assert s.clean({"mem_used": -1, "cpu_pct": float("nan"), "mem_limit": "5", "uptime_s": True, "host": "db1", "version": "<b>1</b>"}) == {}
    assert s.clean({"cpu_pct": float("inf"), "version": "1.0"}) == {"version": "1.0"}
    assert s.clean(None) == s.clean([1]) == {}


def test_parse_probes():
    assert s.parse_probes("web=http://i:8086/ping, runner=tcp://r:1,evil=http://x,feed=file:///etc/passwd") == {
        "web": "http://i:8086/ping",
        "runner": "tcp://r:1",
    }
    assert s.parse_probes("") == s.parse_probes(None) == {}


class _Fake(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        code, headers, body = {
            "/ping": (204, {}, b""),
            "/api/health": (200, {}, json.dumps({"version": "13.1.0"}).encode()),
            "/gone": (404, {}, b""),
            "/broken": (503, {}, b"secret detail"),
            "/moved": (302, {"Location": "/broken"}, b""),
        }[self.path]
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def test_probe():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Fake)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        assert s.probe(base + "/ping") == {"state": "ok"}
        assert s.probe(base + "/api/health") == {"state": "ok", "version": "13.1.0"}
        assert s.probe(base + "/gone") == s.probe(base + "/moved") == {"state": "ok"}
        assert s.probe(base + "/broken") == {"state": "down"}
        assert s.probe(base.replace("http", "tcp")) == {"state": "ok"}
    finally:
        srv.shutdown()
        srv.server_close()
    assert s.probe_all({"web": base + "/ping", "runner": base.replace("http", "tcp")}) == {"web": {"state": "down"}, "runner": {"state": "down"}}
    assert s.probe("tcp://nohost") == {"state": "down"}


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
    print("OK")
