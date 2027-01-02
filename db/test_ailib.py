#!/usr/bin/env python3
"""ailib: validation, address rules, both request formats, error codes, prompt. No DB, no outside network."""

import contextlib
import http.server
import json
import socket
import threading
import time

import ailib

SEEN = []
REPLY = {"status": 200, "body": {}, "headers": {}, "delay": 0}


class Fake(http.server.BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        SEEN.append((self.path, {k.lower(): v for k, v in self.headers.items()}, body))
        time.sleep(REPLY["delay"])
        data = REPLY["body"] if isinstance(REPLY["body"], bytes) else json.dumps(REPLY["body"]).encode()
        self.send_response(REPLY["status"])
        for k, v in REPLY["headers"].items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except OSError:
            pass

    def log_message(self, *args):
        pass


_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=_srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{_srv.server_address[1]}"
CHECK = ailib.check_address


def reply(body, status=200, headers=None, delay=0):
    SEEN.clear()
    REPLY.update(status=status, body=body, headers=headers or {}, delay=delay)


def code(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except ailib.AiError as exc:
        return str(exc)
    return ""


def loopback(fn):
    """Run fn with the loopback rule off (the fake provider listens there)."""
    ailib.check_address = lambda *a: None
    try:
        return fn()
    finally:
        ailib.check_address = CHECK


def entry(provider="custom", path="/v1"):
    return {"provider": provider, "address": BASE + path, "model": "m1"}


OPENAI_OK = {"choices": [{"message": {"content": " OK "}}], "usage": {"prompt_tokens": 5, "completion_tokens": 2}}


def test_page_titles_stay_out_of_the_question():
    assert ailib.plain_kpis({"kpis": {"pass_rate": 1, "roles": {"pages": [{"title": "Anna: profile"}]}}}) == {"pass_rate": 1}
    assert ailib.plain_kpis({}) == {}


def test_normalize():
    n = ailib.normalize
    assert n({"provider": "openai", "model": "m"}, True)[0]["address"] == "https://api.openai.com/v1"
    assert n({"provider": "custom", "address": "https://x.example/v1/chat/completions/", "model": "a/b:7b"}, True)[0] == {
        "provider": "custom",
        "address": "https://x.example/v1",
        "model": "a/b:7b",
    }
    assert n({"provider": "anthropic", "address": "https://api.anthropic.com/v1/messages", "model": "m"}, True)[0]["address"] == "https://api.anthropic.com"
    assert n({"provider": "nope", "model": "m"}, True)[1] == {"provider": "invalid"}
    assert n({"provider": "custom", "model": ""}, True)[1] == {"address": "required", "model": "required"}
    http_ = {"provider": "custom", "address": "http://llm.lan:11434/v1", "model": "m"}
    assert n(http_, True)[1] == {"address": "https"} and n(http_, False)[1] == {}
    for bad in (
        "ftp://x/v1",
        "https://u:p@x.example/v1",
        "https://x.example/v1?a=1",
        "https://x.example/#f",
        "x.example",
        "https://x.example/ v1",
        "https://x.example\r\nA: b",
        "https://",
        "https://x.example:99999",
        "https://x\\@y.example",
    ):
        assert n({"provider": "custom", "address": bad, "model": "m"}, False)[1] == {"address": "invalid"}, bad
    for bad in ("a b", "m\nX: y", "x" * 129, "-m"):
        assert n({"provider": "openai", "model": bad}, False)[1] == {"model": "invalid"}, bad


def test_address_rules():
    blocked, insecure = "ai_address_blocked", "ai_address_insecure"
    for ip in (
        "127.0.0.1",
        "::1",
        "169.254.169.254",
        "fe80::1",
        "0.0.0.0",
        "::",
        "224.0.0.1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "64:ff9b::7f00:1",
        "2002:7f00:1::",
    ):
        assert code(CHECK, ip, "https", False) == blocked, ip
        assert code(CHECK, ip, "https", True) == blocked, ip
    for ip in ("10.0.0.5", "172.18.0.2", "192.168.1.9", "100.64.0.1", "fd00::1", "::ffff:10.0.0.5", "64:ff9b::a00:5"):
        assert code(CHECK, ip, "https", True) == blocked, ip
        assert code(CHECK, ip, "http", False) == "", ip
    assert code(CHECK, "8.8.8.8", "https", True) == ""
    assert code(CHECK, "8.8.8.8", "http", False) == insecure


def test_every_address_is_checked_and_nothing_is_sent():
    reply(OPENAI_OK)
    assert code(ailib.complete, entry(), "k", "s", "u", False, 5) == "ai_address_blocked"
    lookup = ailib._lookup
    ailib._lookup = lambda host, port: ["8.8.8.8", "10.0.0.1"]  # one bad address is enough
    try:
        e = {"provider": "custom", "address": "https://mixed.example/v1", "model": "m"}
        assert code(ailib.complete, e, "k", "s", "u", True, 5) == "ai_address_blocked"
    finally:
        ailib._lookup = lookup
    assert code(ailib.complete, entry(), "k", "s", "u", True, 5) == "ai_address_blocked"  # public_only: no http at all
    assert SEEN == []


def test_formats():
    reply(OPENAI_OK)
    assert loopback(lambda: ailib.complete(entry(), "key1", "sys", "usr", False, 5)) == ("OK", 5, 2)
    path, headers, body = SEEN[0]
    assert path == "/v1/chat/completions" and headers["authorization"] == "Bearer key1"
    assert body == {"model": "m1", "messages": [{"role": "system", "content": "sys"}, {"role": "user", "content": "usr"}]}
    reply(OPENAI_OK)
    loopback(lambda: ailib.complete(entry(), "", "sys", "usr", False, 5))
    assert "authorization" not in SEEN[0][1]
    reply(
        {
            "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "OK"}],
            "stop_reason": "end_turn",
            "usage": {"input_tokens": 7, "output_tokens": 3},
        }
    )
    assert loopback(lambda: ailib.complete(entry("anthropic", ""), "key2", "sys", "usr", False, 5)) == ("OK", 7, 3)
    path, headers, body = SEEN[0]
    assert path == "/v1/messages" and headers["x-api-key"] == "key2" and headers["anthropic-version"]
    assert "authorization" not in headers and body["system"] == "sys" and body["max_tokens"] > 0
    assert "output_config" not in body


def test_quick():
    """Short answers ask for little thinking; a model that refuses the setting gets the question without it."""
    for e, field, value in ((entry(), "reasoning_effort", "low"), (entry("anthropic", ""), "output_config", {"effort": "low"})):
        answer = {"content": [{"type": "text", "text": "OK"}]} if e["provider"] == "anthropic" else OPENAI_OK
        reply(answer)
        assert loopback(lambda: ailib.complete(e, "k", "s", "u", False, 5, quick=True))[0] == "OK"
        assert [b.get(field) for _, _, b in SEEN] == [value]
        for status in (400, 422):
            reply({}, status)
            assert loopback(lambda: code(ailib.complete, e, "k", "s", "u", False, 5, quick=True)) == "ai_request_refused"
            assert [b.get(field) for _, _, b in SEEN] == [value, None]
            reply({}, status)
            assert loopback(lambda: code(ailib.complete, e, "k", "s", "u", False, 5)) == "ai_request_refused" and len(SEEN) == 1
        reply({}, 401)
        assert loopback(lambda: code(ailib.complete, e, "k", "s", "u", False, 5, quick=True)) == "ai_key_rejected" and len(SEEN) == 1


def test_error_codes():
    def run(e=None, timeout=5):
        return loopback(lambda: code(ailib.complete, e or entry(), "k", "s", "u", False, timeout))

    for status, want in (
        (401, "ai_key_rejected"),
        (403, "ai_key_rejected"),
        (404, "ai_not_found"),
        (429, "ai_limit"),
        (402, "ai_limit"),
        (400, "ai_request_refused"),
        (500, "ai_provider_error"),
    ):
        reply({"error": "internal detail"}, status)
        assert run() == want, status
    reply({}, 302, {"Location": BASE + "/other"})
    assert run() == "ai_redirect" and len(SEEN) == 1
    for body in (b"<html>", [], {}, {"choices": []}, {"choices": [{"message": {"content": ""}}]}, {"choices": [{"message": {"content": [1]}}]}):
        reply(body)
        assert run() == "ai_bad_answer", body
    reply({"content": [], "stop_reason": "refusal"})
    assert run(entry("anthropic", "")) == "ai_declined"
    reply(b"x" * (ailib.MAX_RESPONSE + 1))
    assert run() == "ai_bad_answer"
    reply(OPENAI_OK, delay=2)
    assert run(timeout=1) == "ai_timeout"
    assert run({**entry(), "address": "http://127.0.0.1:1/v1"}) == "ai_unreachable"
    assert run({**entry(), "address": BASE.replace("http:", "https:")}) == "ai_tls"
    assert code(ailib._lookup, "does-not-exist.invalid", 443) == "ai_dns"


def test_scrub_and_prompt():
    s = ailib.scrub
    assert s("login pw hunter22 failed", ["hunter22"]) == "login pw [REDACTED] failed"
    for text in ("Authorization: Bearer abc.def", "https://u:pw123@x.example/", "password=pw123", '{"token": "pw123"}', "api_key: 'pw123'"):
        assert "pw123" not in s(text) and "abc.def" not in s(text), s(text)
    assert s("mail jo@example.com") == "mail [EMAIL]"
    run = {
        "suite": "e2e",
        "status": "failed",
        "passed": 1,
        "failed": 2,
        "kpis": {"pass_rate": 0.3},
        "target": "https://shop.example",
        "tool_meta": {"internal": "x"},
    }
    findings = [{"severity": "high", "name": "Login fails", "tool": "playwright", "detail": "typed geheim99", "url": "https://shop.example/a"}]
    system, user = ailib.build_prompt(run, findings * 201, "de", ["geheim99"])
    assert "German" in system and "geheim99" not in user and "shop.example" not in user and "internal" not in user
    assert ailib.FORMAT in system and "250 words" in system and ailib.SHORT not in system
    short = ailib.build_prompt(run, findings, short=True)[0]
    assert ailib.SHORT in short and "250 words" not in short
    assert user.count("Login fails") == ailib.MAX_FINDINGS and "Findings: 201" in user


def test_verdict():
    assert ailib.split_verdict("VERDICT: critical\n\nText") == ("critical", "Text")
    assert ailib.split_verdict("**Verdict: OK**\nText") == ("ok", "Text")
    assert ailib.split_verdict("Just text") == ("attention", "Just text")


def test_a_trickling_server_does_not_hold_the_request():
    """Every byte restarts the timeout of a socket, so the whole request needs its own end."""
    srv = socket.create_server(("127.0.0.1", 0))

    def trickle():
        conn, _ = srv.accept()
        with conn, contextlib.suppress(OSError):
            conn.sendall(b"HTTP/1.1 200 OK\r\nX-Slow: ")
            for _ in range(100):
                conn.sendall(b"x")
                time.sleep(0.1)

    threading.Thread(target=trickle, daemon=True).start()
    e = {**entry(), "address": f"http://127.0.0.1:{srv.getsockname()[1]}"}
    start = time.monotonic()
    assert loopback(lambda: code(ailib.complete, e, "k", "s", "u", False, 1)) == "ai_timeout"
    assert time.monotonic() - start < 3
    srv.close()


def test_progress():
    ailib.begin("run:a")
    assert ailib.progress("run:a") == {"step": "collect", "seconds": 0, "failed": ""}
    assert ailib.progress("run:b")["step"] == "" and ailib.progress("")["step"] == ""
    ailib.end("ai_timeout")
    assert ailib.progress("run:a") == {"step": "", "seconds": 0, "failed": "ai_timeout"}
    ailib.begin("run:a")
    assert ailib.progress("run:a")["failed"] == ""
    ailib.end()


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
