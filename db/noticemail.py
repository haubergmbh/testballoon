"""Mails of the dashboard through the user's SMTP server. One attempt per mail.

The server comes from the settings page (dash_kv, never exported, password sealed), else from SMTP_* in the environment.
"""

import ipaddress
import json
import os
import re
import smtplib
import socket
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

import ailib
import configlib
import langpack

TIMEOUT_S = 15
PORTS = {"starttls": 587, "tls": 465, "none": 25}
SECURITY = tuple(PORTS)
KV_NAME = "smtp"
FIELDS = ("host", "port", "security", "user", "from")
EMAIL_RE = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$")
_HOST_RE = re.compile(r"^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$")


def smtp_settings(env=None):
    """The SMTP settings from the environment, or None when sending is not set up (or set up unsafely)."""
    env = os.environ if env is None else env
    host, sender = env.get("SMTP_HOST", "").strip(), env.get("SMTP_FROM", "").strip()
    security = env.get("SMTP_SECURITY", "").strip().lower() or "starttls"
    user = env.get("SMTP_USER", "").strip()
    if not host or "@" not in sender or security not in SECURITY or (user and security == "none"):
        return None
    try:
        port = int(env.get("SMTP_PORT", "").strip() or PORTS[security])
    except ValueError:
        return None
    return {"host": host, "port": port, "user": user, "password": env.get("SMTP_PASSWORD", ""), "from": sender, "security": security}


def compose(event, lang, base, token):
    """(subject, text) of one mail; links only point to the dashboard itself."""
    subject, body = (langpack.text(lang, f"mailtext.{event}.{part}") for part in ("subject", "text"))
    if event == "test":
        return subject, f"{body}\n"
    if event == "confirm":
        return subject, f"{body}\n\n{base}/api/public/notify/confirm?t={token}\n"
    return subject, f"{body}\n\n{base}/\n\n{langpack.text(lang, 'mailtext.stop')}:\n{base}/api/public/notify/unsubscribe?t={token}\n"


class _CheckedSMTP(smtplib.SMTP):
    """For an address typed in the browser: resolve once, check every address, connect to a checked one."""

    def _get_socket(self, host, port, timeout):
        addresses = list(dict.fromkeys(i[4][0] for i in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)))
        for address in addresses:
            ailib.check_address(address, "https", False)  # private ones are fine, loopback and link-local are not
        error = OSError("no address")
        for address in addresses:
            try:
                return socket.create_connection((address, port), timeout)
            except OSError as exc:
                error = exc
        raise error


class _CheckedSMTPS(smtplib.SMTP_SSL, _CheckedSMTP):
    """SMTP_SSL wraps the socket of the class above, with the typed name for the certificate."""


def transmit(cfg, msg):
    """'' when the server took the mail, else a fixed reason code. Nothing the server says leaves this function."""
    checked = cfg.get("checked")
    step = "mail_unreachable"
    try:
        tls = ssl.create_default_context()
        if cfg["security"] == "tls":
            client = (_CheckedSMTPS if checked else smtplib.SMTP_SSL)(cfg["host"], cfg["port"], timeout=TIMEOUT_S, context=tls)
        else:
            client = (_CheckedSMTP if checked else smtplib.SMTP)(cfg["host"], cfg["port"], timeout=TIMEOUT_S)
        with client:
            if cfg["security"] == "starttls":
                step = "mail_tls"
                client.starttls(context=tls)
            if cfg["user"]:
                step = "mail_login"
                client.login(cfg["user"], cfg["password"])
            step = "mail_refused"
            client.send_message(msg)
        return ""
    except ailib.AiError:
        return "mail_blocked"
    except (socket.gaierror, UnicodeError):
        return "mail_dns" if step == "mail_unreachable" else step
    except ssl.SSLError:
        return "mail_tls"
    except (TimeoutError, smtplib.SMTPServerDisconnected):
        return "mail_unreachable"
    except (OSError, smtplib.SMTPException, ValueError):
        return step


def message(cfg, base, event, recipient, lang, token):
    msg = EmailMessage()
    msg["Subject"], text = compose(event, lang, base, token)
    msg["From"], msg["To"] = cfg["from"], recipient
    # Spam filters distrust mails without these; the name of this machine is nobody's business.
    msg["Date"] = formatdate()
    msg["Message-ID"] = make_msgid(domain=parseaddr(cfg["from"])[1].rpartition("@")[2] or "localhost")
    msg["Auto-Submitted"] = "auto-generated"
    msg.set_content(text)
    return msg


def send_smtp(cfg, base, event, recipient, lang, token):
    """'sent' or 'failed'."""
    try:
        return "failed" if transmit(cfg, message(cfg, base, event, recipient, lang, token)) else "sent"
    except ValueError:  # a sender from the environment that is no address
        return "failed"


def _valid_host(host):
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return bool(_HOST_RE.match(host))


def _valid_sender(sender):
    """One address, with or without a name in front."""
    if len(sender) > 320 or not sender.isprintable():
        return False
    try:
        msg = EmailMessage()
        msg["From"] = sender
        header = msg["From"]
        return not header.defects and len(header.addresses) == 1 and bool(EMAIL_RE.match(header.addresses[0].addr_spec))
    except (ValueError, IndexError):
        return False


def normalize(body):
    """(settings without password, errors) of typed values."""
    text = {k: str(body.get(k) or "").strip() for k in FIELDS}
    errors = {k: "required" for k in ("host", "from") if not text[k]}
    if text["host"] and not _valid_host(text["host"]):
        errors["host"] = "invalid"
    if text["from"] and not _valid_sender(text["from"]):
        errors["from"] = "invalid"
    security = text["security"] or "starttls"
    if security not in SECURITY:
        return None, {**errors, "security": "invalid"}
    port = text["port"] or str(PORTS[security])
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 0 < int(port) < 65536:
        errors["port"] = "invalid"
    # smtplib signs in with ASCII only.
    if len(text["user"]) > 254 or not text["user"].isascii() or not text["user"].isprintable():
        errors["user"] = "ascii"
    elif text["user"] and security == "none":
        errors["security"] = "insecure"
    if errors:
        return None, errors
    return {"host": text["host"], "port": int(port), "security": security, "user": text["user"], "from": text["from"]}, {}


class MailServer:
    """The SMTP server of this dashboard. connect() -> database, seal/unseal(text) with the key of this dashboard."""

    def __init__(self, connect, seal, unseal, env=None, checks=None):
        self._connect, self._seal, self._unseal = connect, seal, unseal
        self._checks = checks or configlib.Checks(connect, None)
        self._env = smtp_settings(env)

    def _kv(self, sql, params):
        conn = self._connect()
        try:
            with conn, conn.cursor() as cur:
                cur.execute(sql, params)
                return cur.fetchone() if cur.description else None
        finally:
            conn.close()

    def _current(self):
        """(settings or None, where they come from: 'ui' | 'env' | ''). password None = it cannot be read any more."""
        row = self._kv("SELECT v FROM dash_kv WHERE k = %s", (KV_NAME,))
        if not row:
            return self._env, "env" if self._env else ""
        cfg = {**json.loads(row[0]), "checked": True}
        try:
            cfg["password"] = self._unseal(cfg["password"])
        except configlib.ConfigError:
            cfg["password"] = None
        return cfg, "ui"

    def load(self):
        """(settings, '') when mails can be sent, else (None, what is missing)."""
        cfg, _ = self._current()
        if not cfg:
            return None, "smtp_missing"
        return (None, "smtp_password") if cfg["password"] is None else (cfg, "")

    def public(self):
        """For the browser: never the password, only whether there is one. works, failed: how the last mail went."""
        cfg, source = self._current()
        if cfg and cfg["password"] is not None:
            state = self._checks.state(KV_NAME, self._values(cfg))
        else:
            state = {"works": False, "failed": bool(cfg)}  # a password that cannot be read any more
        return {**{k: cfg[k] if cfg else "" for k in FIELDS}, "has_password": bool(cfg and cfg["password"]), "source": source, **state}

    @staticmethod
    def _values(cfg):
        return [cfg[k] for k in (*FIELDS, "password")]

    def note(self, cfg, ok):
        """Remember whether these settings just sent a mail."""
        self._checks.note(KV_NAME, self._values(cfg), ok)

    def _resolve(self, body):
        """(settings with password, errors) of typed values. An empty password keeps the current one, but only for the
        same server and user: nobody can have it sent somewhere else."""
        cfg, errors = normalize(body)
        password = str(body.get("password") or "")
        if len(password) > 1024 or not password.isascii() or not password.isprintable():
            errors["password"] = "ascii"
        if errors:
            return None, errors
        if not cfg["user"]:
            return (None, {"user": "required"}) if password else ({**cfg, "password": ""}, {})
        if not password:
            now, _ = self._current()
            if now and all(now[k] == cfg[k] for k in ("host", "port", "security", "user")):
                password = now["password"] or ""
        return ({**cfg, "password": password}, {}) if password else (None, {"password": "required"})

    # Every answer is (HTTP status, body).

    def save(self, body):
        cfg, errors = self._resolve(body)
        if errors:
            return 200, {"status": "invalid", "errors": errors}
        try:
            cfg["password"] = self._seal(cfg["password"]) if cfg["password"] else ""
        except configlib.ConfigError as exc:
            return 409, {"error": str(exc)}
        self._kv("INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (KV_NAME, json.dumps(cfg)))
        return 200, {"status": "ok"}

    def test(self, body):
        """One test mail with the typed values, nothing is stored."""
        cfg, errors = self._resolve(body)
        to = str(body.get("to") or "").strip()
        if len(to) > 254 or not EMAIL_RE.match(to):
            errors = {**errors, "to": "invalid"}
        if errors:
            return 200, {"status": "invalid", "errors": errors}
        lang = langpack.pick(body.get("lang"))
        reason = transmit({**cfg, "checked": True}, message(cfg, "", "test", to, lang, ""))
        self.note(cfg, not reason)
        return 200, {"status": "failed", "reason": reason} if reason else {"status": "sent"}

    def delete(self, _body):
        """Back to the environment."""
        self._kv("DELETE FROM dash_kv WHERE k = %s", (KV_NAME,))
        return 200, {"status": "ok"}
