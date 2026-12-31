#!/usr/bin/env python3
"""Tests for one monitoring request (monitorprobe) against a real TLS server on the loopback. Stdlib + openssl."""

import http.server
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ailib  # noqa: E402
import monitorprobe as mp  # noqa: E402

HOST, TOKEN = "shop.example.com", "ab" * 20
tmp = tempfile.mkdtemp()
CERT, KEY = os.path.join(tmp, "c.pem"), os.path.join(tmp, "k.pem")
subprocess.run(
    [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        KEY,
        "-out",
        CERT,
        "-days",
        "20",
        "-subj",
        "/CN=" + HOST,
        "-addext",
        "subjectAltName=DNS:" + HOST,
    ],
    check=True,
    capture_output=True,
)
asked, hold = [], threading.Event()


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):  # noqa: N802
        asked.append((self.path, self.headers["Host"], self.headers["User-Agent"]))
        path, code, headers, body = self.path, 200, {}, "<h1>Caf\u00e9 &amp; Bar</h1>".encode()
        if path == "/500":
            code = 500
        elif path in ("/loop", "/away", "/plain", "/port", "/local"):
            code = 302
            headers["Location"] = {
                "/loop": "/loop",
                "/away": "https://other.example/",
                "/plain": f"http://{HOST}/",
                "/local": "/ok?a=1#x",
                "/port": f"https://{HOST}:8443/",
            }[path]
        elif path == "/big":
            body = b"x" * (mp.MAX_BYTES + 10) + b"needle"
        elif path == "/tb-uuid.txt":
            body = proof[0]
            code = proof[1]
        elif path.startswith("/local/testballoon"):
            code = 404
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Type", "text/html; charset=" + ("nonsense" if path == "/charset" else "utf-8"))
        self.end_headers()
        if path == "/drip":
            try:
                while not hold.wait(0.05):
                    self.wfile.write(b"x")
            except OSError:
                pass
            return
        self.wfile.write(body)


class Quiet(http.server.ThreadingHTTPServer):
    def handle_error(self, *args):
        pass


proof = [TOKEN.encode() + b"\n", 200]
httpd = Quiet(("127.0.0.1", 0), Site)
server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
server_ctx.load_cert_chain(CERT, KEY)
httpd.socket = server_ctx.wrap_socket(httpd.socket, server_side=True)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
PORT = httpd.server_address[1]

real_connect, real_check, real_lookup, real_ctx = socket.create_connection, ailib.check_address, mp._lookup, mp._ssl_context
connected = []


def connect(address, timeout=None):
    connected.append(address)
    return real_connect(("127.0.0.1", PORT), timeout)


mp.socket = type("S", (), {**vars(socket), "create_connection": staticmethod(connect)})
mp._lookup = lambda host: ["93.184.216.34"]
mp._ssl_context = lambda: ssl.create_default_context(cafile=CERT)


def test_ok_and_certificate():
    r = mp.probe(HOST, "/x?q=1")
    assert r["ok"] and r["status"] == 200 and r["reason"] == "" and r["ms"] >= 0
    assert 19 * 86400 < r["cert"][1] - time.time() < 21 * 86400 and r["cert"][0] <= time.time()
    assert asked[-1] == ("/x?q=1", HOST, "TestBalloon-Monitor") and connected[-1] == ("93.184.216.34", 443)


def test_status_text_and_redirects():
    def reason(path, contains=""):
        return mp.probe(HOST, path, contains)["reason"]

    assert reason("/500") == "status" and mp.probe(HOST, "/500")["status"] == 500
    assert reason("/", "Caf\u00e9 & Bar") == reason("/", "&amp; Bar") == reason("/charset", "Bar") == ""
    assert reason("/", "bar") == "text" and reason("/", ".*") == "text"
    assert reason("/big", "xxx") == "" and reason("/big", "needle") == "text"  # behind the 256 KB
    assert reason("/local") == "" and asked[-1][0] == "/ok?a=1"
    n = len(asked)
    for path in ("/away", "/plain", "/port"):
        assert reason(path) == "redirect", path
    assert len(asked) == n + 3  # the other host was never asked
    assert reason("/loop") == "redirect" and len(asked) == n + 3 + mp.MAX_REDIRECTS + 1


def test_slow_answers_end():
    mp.TOTAL_S = 1
    try:
        start = time.monotonic()
        assert mp.probe(HOST, "/drip", "needle")["reason"] == "timeout" and time.monotonic() - start < 3
    finally:
        mp.TOTAL_S = 10
        hold.set()


def test_addresses():
    n = len(connected)
    for path in ("@other.example/", ".other.example/", ":8443/", "\\@other.example/"):
        assert mp.probe(HOST, path)["reason"] == "blocked" and len(connected) == n, path
    for ip in ("127.0.0.1", "::1", "169.254.169.254", "::ffff:127.0.0.1", "0.0.0.0", "224.0.0.1"):
        for public_only in (True, False):
            mp._lookup = lambda host, ip=ip: ["93.184.216.34", ip]
            assert mp.probe(HOST, "/", public_only=public_only)["reason"] == "blocked", ip
    mp._lookup = lambda host: ["10.0.0.5"]
    assert mp.probe(HOST, "/", public_only=True)["reason"] == "blocked" and len(connected) == n
    assert mp.check_proof(HOST, TOKEN, public_only=True) is None and len(connected) == n
    assert mp.probe(HOST, "/", public_only=False)["ok"]
    mp._lookup = real_lookup
    assert mp.probe("does-not-exist.invalid", "/")["reason"] == "dns"
    mp._lookup = lambda host: ["93.184.216.34"]


def test_certificate_and_connection_errors():
    good = mp._ssl_context
    mp._ssl_context = real_ctx  # does not trust the test certificate
    assert mp.probe(HOST, "/")["reason"] == "certificate"
    mp._ssl_context = good
    assert mp.probe("other.example.com", "/")["reason"] == "certificate"

    def refuse(address, timeout=None):
        raise (TimeoutError if address[0].endswith("9") else ConnectionRefusedError)

    old, mp.socket.create_connection = mp.socket.create_connection, staticmethod(refuse)
    assert mp.probe(HOST, "/")["reason"] == "connect"
    mp._lookup = lambda host: ["93.184.216.9"]
    assert mp.probe(HOST, "/")["reason"] == "timeout"
    mp.socket.create_connection = staticmethod(old)
    mp._lookup = lambda host: ["93.184.216.34"]


def test_proof():
    assert mp.check_proof(HOST, TOKEN) is True and mp.check_proof(HOST, "") is False
    assert mp.check_proof(HOST, "0" * 40 + " " + TOKEN) is True and mp.check_proof(HOST, " ") is False
    proof[0] = b"first line\n" + proof[0]
    assert mp.check_proof(HOST, TOKEN) is True
    proof[0] = b"something else"
    assert mp.check_proof(HOST, TOKEN) is False
    proof[1] = 503
    assert mp.check_proof(HOST, TOKEN) is None


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("ok", name)
