#!/usr/bin/env python3
"""Mails of the dashboard against a real Postgres (noticelib, noticemail): recipients, links, sending, monitoring.

Drops the `public` schema of the scratch DB. Skips without PGHOST unless REQUIRE_PG=1.
"""

import email
import email.policy
import json
import os
import re
import socketserver
import sys
import threading

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ailib  # noqa: E402
import configlib  # noqa: E402
import dbmigrate  # noqa: E402
import noticelib  # noqa: E402
import noticemail  # noqa: E402

DSN = {
    "host": os.environ["PGHOST"],
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
}
MAILS = []
refuse = False


class Smtp(socketserver.StreamRequestHandler):
    """Just enough SMTP to receive one mail per connection."""

    def handle(self):
        def say(line):
            self.wfile.write(line.encode() + b"\r\n")

        say("220 test")
        while line := self.rfile.readline():
            verb = line[:4].upper()
            if verb == b"DATA":
                say("354 go")
                data = b""
                while (part := self.rfile.readline()) != b".\r\n":
                    data += part
                msg = email.message_from_bytes(data, policy=email.policy.default)
                assert msg["Date"].datetime and msg["Message-ID"].endswith("@" + msg["From"].addresses[0].domain + ">"), msg["Message-ID"]
                MAILS.append(msg["Subject"] + "\n" + msg.get_content())
                say("250 ok")
            elif verb == b"QUIT":
                say("221 bye")
                return
            else:
                say("550 no" if verb == b"RCPT" and refuse else "250 ok")


SERVER = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Smtp)
SERVER.daemon_threads = True
SERVER.handle_error = lambda *a: None  # a client that gives up in the TLS tests
threading.Thread(target=SERVER.serve_forever, daemon=True).start()
PORT = SERVER.server_address[1]
SMTP = {"SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(PORT), "SMTP_FROM": "dash@example.com", "SMTP_SECURITY": "none"}
KEY = b"k" * 32


def connect():
    return psycopg2.connect(**DSN)


def sql(query, *params):
    c = connect()
    try:
        with c, c.cursor() as cur:
            cur.execute(query, params)
            return cur.fetchall() if cur.description else None
    finally:
        c.close()


sql("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
_conn = connect()
dbmigrate.migrate(_conn, os.path.join(HERE, "migrations"))
_conn.close()

sources, logged = [], []


def mailserver(env=None, key=KEY):
    return noticemail.MailServer(
        connect, lambda t: configlib.seal(key, t, b"smtp"), lambda b: configlib.open_secret(key, b, b"smtp"), env or {}, configlib.Checks(connect, key)
    )


def notices(smtp=SMTP, **kw):
    kw = {"public_url": "https://dash.example.com/", "sources": lambda: sources, "server": mailserver(smtp), **kw}
    return noticelib.Notices(connect, lambda t: "sealed:" + t[::-1], lambda b: b.removeprefix("sealed:")[::-1], lambda *a, **k: logged.append(k), **kw)


N = notices()


class H:
    def __init__(self):
        self.headers = {"Accept-Language": "de-DE"}

    def _send(self, code, body, ctype, headers):
        self.sent = (code, body)
        assert headers["Referrer-Policy"] == "no-referrer" and "script" not in headers["Content-Security-Policy"]


def visit(kind, token, post=False):
    h = H()
    N.public_routes()[("POST" if post else "GET", f"/api/public/notify/{kind}")](h, f"t={token}".encode() if post else {"t": [token]})
    return h.sent


def post(what, **body):
    return N.post("/api/notify/" + what, body, "1")


def settings():
    return N.settings()[1]


def news(n=None):
    """Kinds of the mails sent by one look."""
    del MAILS[:]
    (n or N).look()
    return ["clear" if m.startswith("TestBalloon: all clear") else "anomaly" for m in MAILS]


def test_smtp_settings():
    base = {"SMTP_HOST": "mx", "SMTP_FROM": "a@example.com"}
    assert noticemail.smtp_settings(base)["port"] == 587 and noticemail.smtp_settings(base)["security"] == "starttls"
    assert noticemail.smtp_settings({**base, "SMTP_SECURITY": "tls"})["port"] == 465
    for bad in ({"SMTP_HOST": ""}, {"SMTP_FROM": "x"}, {"SMTP_SECURITY": "ssl"}, {"SMTP_PORT": "x"}, {"SMTP_SECURITY": "none", "SMTP_USER": "u"}):
        assert noticemail.smtp_settings({**base, **bad}) is None, bad


def test_what_is_missing():
    assert N.missing() == "" and notices(public_url="").missing() == "url_missing"
    off = notices(smtp=None)
    assert off.missing() == "smtp_missing" and off.post("/api/notify/add", {"email": "a@example.com"}, "1") == (409, {"error": "smtp_missing"})
    sent = []
    managed = notices(smtp=None, mailer=lambda: {"ready": lambda: "", "send": lambda *a: sent.append(a) or "sent"})
    assert managed.missing() == "" and managed._send("clear", "a@example.com", "de", "tok") == "sent" and len(sent) == 1


TYPED = {"host": "mail.example.com", "port": "2525", "security": "starttls", "user": "dash", "password": "pass-word-1", "from": "dash@example.com"}


def test_mail_server_from_the_settings_page():
    server = mailserver()
    empty = {"host": "", "port": "", "security": "", "user": "", "from": "", "has_password": False, "source": "", "works": False, "failed": False}
    assert server.public() == empty and server.load() == (None, "smtp_missing")
    assert server.save({}) == (200, {"status": "invalid", "errors": {"host": "required", "from": "required"}})
    for field, value, code in (
        ("host", "mail.example.com:587", "invalid"),
        ("host", "a b", "invalid"),
        ("port", "70000", "invalid"),
        ("port", "x", "invalid"),
        ("security", "ssl", "invalid"),
        ("security", "none", "insecure"),
        ("user", "müller", "ascii"),
        ("password", "grün", "ascii"),
        ("password", "", "required"),
        ("user", "", "required"),
        ("from", "x", "invalid"),
        ("from", "a@example.com, b@example.com", "invalid"),
        ("from", "a@example.com\nBcc: b@example.com", "invalid"),
    ):
        assert server.save({**TYPED, field: value})[1] == {"status": "invalid", "errors": {field: code}}, (field, value)
    assert mailserver(key=None).save(TYPED) == (409, {"error": "cred_key_missing"}) and server.public() == empty
    assert server.save({**TYPED, "from": "TestBalloon <dash@example.com>"}) == (200, {"status": "ok"})
    assert "pass-word-1" not in sql("SELECT v FROM dash_kv WHERE k = 'smtp'")[0][0]
    shown = server.public()
    assert shown["has_password"] and shown["source"] == "ui" and "pass-word-1" not in json.dumps(shown)
    assert server.save({**TYPED, "password": ""})[1] == {"status": "ok"} and server.load()[0]["password"] == "pass-word-1"
    for upd in ({"host": "evil.example"}, {"port": "25"}, {"security": "tls"}, {"user": "x"}):
        assert server.save({**TYPED, "password": "", **upd})[1]["errors"] == {"password": "required"}, "the password never goes elsewhere"
    assert mailserver(key=b"x" * 32).load() == (None, "smtp_password")
    # What is saved wins over the environment, removing it brings the environment back.
    both = mailserver(SMTP)
    assert both.public()["host"] == "mail.example.com"
    assert both.delete({})[1] == {"status": "ok"} and both.public()["source"] == "env" and both.public()["host"] == "127.0.0.1"
    # The password of the environment can be taken over without typing it again.
    env = {"SMTP_HOST": "mail.example.com", "SMTP_PORT": "2525", "SMTP_USER": "dash", "SMTP_PASSWORD": "from-env", "SMTP_FROM": "a@example.com"}
    assert mailserver(env).save({**TYPED, "password": ""})[1] == {"status": "ok"} and mailserver().load()[0]["password"] == "from-env"
    server.delete({})


def test_test_mail():
    global refuse
    server, typed = mailserver(), {"host": "127.0.0.1", "port": PORT, "security": "none", "from": "dash@example.com", "to": "me@example.com"}

    def test(**upd):
        return server.test({**typed, **upd})[1]

    del MAILS[:]
    assert test() == {"status": "failed", "reason": "mail_blocked"}, "never the own container"
    assert test(host="169.254.169.254")["reason"] == "mail_blocked" and test(host="nothing.invalid")["reason"] == "mail_dns"
    assert test(to="x")["errors"] == {"to": "invalid"} and test(host="")["errors"] == {"host": "required"} and not MAILS
    check, ailib.check_address = ailib.check_address, lambda *a: None
    try:
        assert test(lang="de") == {"status": "sent"} and MAILS[-1].startswith("TestBalloon: Testmail")
        assert test(security="starttls")["reason"] == "mail_tls" and test(security="tls")["reason"] == "mail_tls"
        assert test(port=1)["reason"] == "mail_unreachable"
        refuse = True
        assert test()["reason"] == "mail_refused"
        refuse = False
        assert server.load() == (None, "smtp_missing"), "a test stores nothing"
        # Saved on the page: the notices use it without a restart.
        n = notices(smtp=None)
        assert n.missing() == "smtp_missing" and n.post("/api/notify/server", typed, "1") == (200, {"status": "ok"})
        assert n.missing() == "" and n.settings()[1]["server"]["source"] == "ui"

        # Connected only while the last mail went through, with exactly these settings.
        def works():
            s = n.settings()[1]["server"]
            return True if s["works"] else False if s["failed"] else None

        assert works() is False, "the last test failed"
        assert test() == {"status": "sent"} and works() is True
        refuse = True
        assert test()["status"] == "failed" and works() is False
        refuse = False
        assert n._send("clear", "a@example.com", "de", "tok") == "sent" and "Entwarnung" in MAILS[-1] and works() is True
        assert test(port=1)["status"] == "failed" and works() is True, "typed, not stored"
        assert n.post("/api/notify/server", {**typed, "from": "x@example.com"}, "1")[1] == {"status": "ok"} and works() is None
    finally:
        ailib.check_address = check
    assert n.post("/api/notify/server/delete", {}, "1")[0] == 200 and n.missing() == "smtp_missing"
    managed = notices(mailer=lambda: {"ready": lambda: ""})
    assert managed.settings()[1]["server"] is None and managed.post("/api/notify/server", typed, "1")[0] == 404


def test_login():
    class Client:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            pass

        def starttls(self, context):
            pass

        def login(self, user, password):
            raise noticemail.smtplib.SMTPAuthenticationError(535, b"internal text")

    real, noticemail._CheckedSMTP = noticemail._CheckedSMTP, Client
    try:
        assert mailserver().test({**TYPED, "to": "me@example.com"}) == (200, {"status": "failed", "reason": "mail_login"})
    finally:
        noticemail._CheckedSMTP = real


def test_recipient_confirms_once():
    for bad in ("", "x", "a@b", "a@example.com\nBcc: b@example.com", "a b@example.com"):
        assert post("add", email=bad) == (400, {"error": "invalid_email"}), bad
    assert post("add", email="a@example.com", lang="en") == (200, {"status": "sent"})
    assert post("add", email="A@example.com")[1] == {"error": "already_there"}
    token = re.search(r"confirm\?t=([\w-]{43})", MAILS[-1]).group(1)
    assert "https://dash.example.com/api/public/notify/confirm" in MAILS[-1]
    assert token not in json.dumps(sql("SELECT row_to_json(r)::text FROM notice_recipient r")), "only the hash is stored"
    assert visit("confirm", "x")[0] == 404 and visit("confirm", "A" * 43, post=True)[0] == 404
    code, body = visit("confirm", token)
    assert code == 200 and "<form" in body
    assert not settings()["recipients"][0]["confirmed"], "opening the link confirms nothing"
    assert visit("confirm", token, post=True)[0] == 200
    assert settings()["recipients"][0]["confirmed"]
    assert visit("confirm", token, post=True)[0] == 404


def test_outages():
    news()  # nothing older than the first look is news
    sql("INSERT INTO monitor_check (uuid, domain, path, interval_s, slow_ms) VALUES ('m1', 'app.example.com', '/', 60, 2000)")
    add = (
        "INSERT INTO monitor_outage (check_id, started_at, confirmed_at, reason) SELECT id, now(), "
        "now() - make_interval(secs => %s), 'dns' FROM monitor_check WHERE uuid = 'm1'"
    )
    sql("UPDATE notice_start SET since = now() - interval '9 days'")
    sql(add, 60)
    assert news() == ["anomaly"] and "app.example.com" not in MAILS[-1] and "unsubscribe?t=" in MAILS[-1]
    assert news() == [], "reported once"
    sql("UPDATE monitor_outage SET ended_at = now(), recovered = true")
    assert news() == ["clear"] and news() == []
    sql(add, 30)
    sql("UPDATE monitor_outage SET ended_at = now(), recovered = true WHERE ended_at IS NULL")
    assert news() == ["anomaly", "clear"], "over before the next look"
    sql(add, 30)
    assert news() == ["anomaly"]
    sql("UPDATE monitor_outage SET ended_at = now() WHERE ended_at IS NULL")
    assert news() == [], "paused, not recovered"
    sql(add, 3 * 86400)
    assert news() == [], "too old"


def cert(days, life=90, **more):
    fields = {"last_at": "now()", "cert_from": f"now() + interval '{days - life} days'", "cert_until": f"now() + interval '{days} days'", **more}
    sql("UPDATE monitor_check SET " + ", ".join(f"{k} = {v}" for k, v in fields.items()) + " WHERE uuid = 'm1'")


def test_certificate():
    cert(20)
    assert news() == []
    cert(13, cert_check="false")
    assert news() == [], "switched off"
    cert(13, cert_check="true", paused="true")
    assert news() == []
    cert(13, paused="false", last_at="now() - interval '5 days'")
    assert news() == [], "not seen for days"
    cert(13)
    assert news(notices(smtp=None)) == [], "nobody can be told yet"
    assert news() == ["anomaly"] and news() == [], "once per certificate"
    cert(90)
    assert news() == ["clear"] and news() == []
    cert(2, life=6)
    assert news() == [], "a short life has its own limit"
    cert(0.5, life=6)
    assert news() == ["anomaly"]
    sql("DELETE FROM monitor_check WHERE uuid = 'm1'")
    assert news() == [] and not sql("SELECT 1 FROM notice_cert")


def test_sources_of_plugins():
    assert settings()["tests"] is False
    sources[:] = [lambda: {"clear"}, lambda: None, lambda: 1 / 0, lambda: {"clear", "anomaly", "x"}]
    assert settings()["tests"] is True and news() == ["anomaly", "clear"], "one mail per event"
    sources[:] = []


def test_one_attempt_and_log():
    global refuse
    sources[:] = [lambda: {"anomaly"}]
    refuse = True
    assert news() == []
    refuse = False
    sources[:] = []
    assert news() == [], "no second attempt"
    entry = settings()["log"][0]
    assert (entry["event"], entry["status"]) == ("anomaly", "failed")
    broken = notices(mailer=lambda: {"ready": lambda: "", "send": lambda *a: 1 / 0})
    broken.deliver({"clear"})
    assert logged[-1] == {"error": "ZeroDivisionError"} and settings()["log"][0]["status"] == "failed"
    sql("UPDATE notice_log SET created_at = now() - interval '91 days'")
    news()
    assert not settings()["log"]


def test_limits_and_unsubscribe():
    for i in range(4):
        assert post("add", email=f"b{i}@example.com")[1]["status"] == "sent"
    assert post("add", email="c@example.com")[1] == {"error": "too_many"}
    second = settings()["recipients"][1]
    assert post("resend", uuid=second["uuid"]) == (409, {"error": "too_soon"})
    sql("UPDATE notice_recipient SET confirm_expires = now() - interval '2 days' WHERE uuid = %s", second["uuid"])
    news()
    assert len(settings()["recipients"]) == 4, "an address nobody confirmed is forgotten"
    assert post("remove", uuid=settings()["recipients"][1]["uuid"])[0] == 200 and post("remove", uuid="x")[0] == 404
    sources[:] = [lambda: {"clear"}]
    assert news() == ["clear"], "only confirmed ones"
    token = re.search(r"unsubscribe\?t=([\w-]{43})", MAILS[0]).group(1)
    assert visit("unsubscribe", token)[0] == 200 and visit("unsubscribe", token, post=True)[0] == 200
    assert visit("unsubscribe", token)[0] == 404 and news() == []


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
