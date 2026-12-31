"""Mails of the dashboard: who gets them, and what the website monitoring has to report.

Plugins add their own events (api.notice_source). A mail carries fixed text and a link to the dashboard, never a domain, a
number or a finding. Tokens are stored as a hash, or sealed when they must go into every mail.
"""

import hashlib
import html
import re
import secrets
import uuid as uuidlib
from urllib.parse import parse_qs

import langpack
import noticemail

MAX_RECIPIENTS = 5
MAX_AGE_S = 86400  # older outages (import, long downtime) send nothing
LOG_KEEP_DAYS = 90
EVENTS = {"anomaly", "clear"}
SETTINGS_PATH = "/api/notify/settings"
SERVER_PATHS = {"/api/notify/server": "save", "/api/notify/server/test": "test", "/api/notify/server/delete": "delete"}
POST_PATHS = ("/api/notify/add", "/api/notify/resend", "/api/notify/remove", *SERVER_PATHS)
_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
# Red like in the dashboard: 14 days, or a sixth of a short life (certOf in monitorstate.js).
_CERT_RED = (
    "c.cert_check AND NOT c.paused AND c.last_at > now() - interval '2 days' "
    "AND c.cert_until - now() < LEAST(interval '14 days', (c.cert_until - c.cert_from) / 6)"
)

_FIND = {"confirm": "confirm_hash = %s AND confirmed_at IS NULL AND confirm_expires > now()", "unsubscribe": "stop_hash = %s"}
_ACT = {"confirm": "UPDATE notice_recipient SET confirmed_at = now(), confirm_hash = '' WHERE ", "unsubscribe": "DELETE FROM notice_recipient WHERE "}


def _hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def page(kind, lang, token="", done=False):
    """The small page behind a mail link. Only its button changes something, so mail scanners cannot."""

    def t(part):
        return html.escape(langpack.text(lang, f"mailpage.{kind}.{part}"))

    title = t("title")
    if done:
        body = f"<p>{t('done')}</p>"
    elif kind != "invalid":
        body = f'<p>{t("text")}</p><form method="post"><input type="hidden" name="t" value="{html.escape(token)}"><button>{t("button")}</button></form>'
    else:
        body = f"<p>{t('text')}</p>"
    return (
        '<!doctype html><html lang="' + lang + '"><meta charset="utf-8"><meta name="viewport" '
        'content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
        f"<title>{title} · TestBalloon</title><style>body{{font:16px/1.5 system-ui,sans-serif;background:#f6f1eb;"
        "color:#2b2320;margin:0;padding:3rem 1rem}main{max-width:28rem;margin:auto;background:#fff;border-radius:.75rem;"
        "padding:1.5rem}h1{font-size:1.25rem;margin-top:0}button{font:inherit;background:#71513e;color:#fff;border:0;"
        f"border-radius:.375rem;padding:.6rem 1rem;cursor:pointer}}</style><main><h1>{title}</h1>{body}</main></html>"
    )


class Notices:
    """connect() -> database, seal/unseal(text) with the key of this dashboard, server = noticemail.MailServer,
    mailer() -> replacement for it or None, sources() -> functions that return events."""

    def __init__(self, connect, seal, unseal, dlog, server, public_url="", mailer=lambda: None, sources=lambda: ()):
        self._connect, self._seal, self._unseal, self._dlog = connect, seal, unseal, dlog
        self._url, self._mailer, self._sources = public_url.rstrip("/"), mailer, sources
        self._server = server

    def _db(self, sql, params=()):
        conn = self._connect()
        try:
            with conn, conn.cursor() as cur:
                cur.execute(sql, params)
                if not cur.description:
                    return cur.rowcount
                names = [d[0] for d in cur.description]
                return [dict(zip(names, r)) for r in cur.fetchall()]
        finally:
            conn.close()

    # --- sending ---

    def missing(self):
        """'' when mails can be sent, else what is missing."""
        mailer = self._mailer()
        if mailer:
            return mailer["ready"]()
        return self._server.load()[1] or ("" if self._url else "url_missing")

    def _send(self, event, recipient, lang, token):
        mailer = self._mailer()
        if mailer:
            return mailer["send"](event, recipient, lang, token)
        cfg, _ = self._server.load()
        if not cfg:
            return "failed"
        status = noticemail.send_smtp(cfg, self._url, event, recipient, lang, token)
        self._server.note(cfg, status == "sent")
        return status

    def _log(self, event, recipient, status):
        self._db("INSERT INTO notice_log (event, recipient, status) VALUES (%s, %s, %s)", (event, recipient, status))

    def deliver(self, events):
        """One mail per event and confirmed recipient, one attempt each."""
        for event in sorted(events):
            for r in self._db("SELECT email, lang, stop_sealed FROM notice_recipient WHERE confirmed_at IS NOT NULL ORDER BY id"):
                try:
                    status = self._send(event, r["email"], r["lang"], self._unseal(r["stop_sealed"]))
                except Exception as exc:  # noqa: BLE001 — the others still get theirs
                    self._dlog("system", "error", "notice not sent", error=exc.__class__.__name__)
                    status = "failed"
                self._log(event, r["email"], status)

    # --- the website monitoring ---

    def monitor_events(self, certs=True):
        """Outages, recoveries and expiring certificates since the last look. certs=False: an expiring certificate stays news.

        A check that was paused or changed did not recover."""
        events = set()
        self._db("INSERT INTO notice_start (id) VALUES (1) ON CONFLICT DO NOTHING")
        if self._db(
            "INSERT INTO notice_outage (outage_id) SELECT o.id FROM monitor_outage o, notice_start s "
            "WHERE o.confirmed_at > s.since AND o.confirmed_at > now() - make_interval(secs => %s) "
            "ON CONFLICT DO NOTHING RETURNING 1",
            (MAX_AGE_S,),
        ):
            events.add("anomaly")
        if self._db("UPDATE notice_outage n SET cleared = true FROM monitor_outage o WHERE o.id = n.outage_id AND o.recovered AND NOT n.cleared RETURNING 1"):
            events.add("clear")
        # Once per certificate; a renewed one is the all-clear.
        if self._db("DELETE FROM notice_cert n USING monitor_check c WHERE c.id = n.check_id AND c.cert_until > n.cert_until RETURNING 1"):
            events.add("clear")
        if certs and self._db(
            f"INSERT INTO notice_cert (check_id, cert_until) SELECT c.id, c.cert_until FROM monitor_check c WHERE {_CERT_RED} "
            "ON CONFLICT DO NOTHING RETURNING 1"
        ):
            events.add("anomaly")
        return events

    def look(self):
        """The background job."""
        can_send = not self.missing() and bool(self._db("SELECT 1 FROM notice_recipient WHERE confirmed_at IS NOT NULL LIMIT 1"))
        events = self.monitor_events(can_send)
        for source in self._sources():
            try:
                events |= EVENTS & set(source() or ())
            except Exception as exc:  # noqa: BLE001 — a plugin must not hold back the others
                self._dlog("system", "error", "notice source failed", error=exc.__class__.__name__)
        if events and can_send:
            self.deliver(events)
        days = "make_interval(days => %s)"
        self._db(f"DELETE FROM notice_log WHERE created_at < now() - {days}", (LOG_KEEP_DAYS,))
        self._db(
            f"DELETE FROM notice_outage n WHERE created_at < now() - {days} "
            "AND NOT EXISTS (SELECT 1 FROM monitor_outage o WHERE o.id = n.outage_id AND o.ended_at IS NULL)",
            (LOG_KEEP_DAYS,),
        )
        # Nobody confirmed: forget the address.
        self._db("DELETE FROM notice_recipient WHERE confirmed_at IS NULL AND confirm_expires < now() - interval '1 day'")

    # --- settings; every answer is (HTTP status, body) ---

    def settings(self):
        rows = self._db(
            "SELECT uuid, email, lang, confirmed_at IS NOT NULL AS confirmed, "
            "confirmed_at IS NULL AND confirm_expires < now() AS expired FROM notice_recipient ORDER BY id"
        )
        log = self._db("SELECT event, recipient, status, extract(epoch FROM created_at)::bigint AS at FROM notice_log ORDER BY id DESC LIMIT 20")
        return 200, {
            "recipients": rows,
            "log": log,
            "missing": self.missing(),
            "max": MAX_RECIPIENTS,
            "tests": bool(self._sources()),
            "server": None if self._mailer() else self._server.public(),
        }

    def post(self, path, body, user):
        if path in SERVER_PATHS:
            # A plugin sends the mails, there is nothing to set.
            return (404, {"error": "not_found"}) if self._mailer() else getattr(self._server, SERVER_PATHS[path])(body)
        return {"/api/notify/add": self._add, "/api/notify/resend": self._resend, "/api/notify/remove": self._remove}[path](body, user)

    def _confirm_mail(self, uuid, email, lang):
        token = secrets.token_urlsafe(32)
        self._db("UPDATE notice_recipient SET confirm_hash = %s, confirm_expires = now() + interval '7 days' WHERE uuid = %s", (_hash(token), uuid))
        status = self._send("confirm", email, lang, token)
        self._log("confirm", email, status)
        return 200, {"status": status}

    def _add(self, body, user):
        email, lang = str(body.get("email") or "").strip(), langpack.pick(body.get("lang"))
        if len(email) > 254 or not noticemail.EMAIL_RE.match(email):
            return 400, {"error": "invalid_email"}
        if self.missing():
            return 409, {"error": self.missing()}
        uuid, stop = str(uuidlib.uuid4()), secrets.token_urlsafe(32)
        n = self._db(
            "INSERT INTO notice_recipient (uuid, email, lang, stop_hash, stop_sealed, created_by) "
            "SELECT %s, %s, %s, %s, %s, %s WHERE (SELECT count(*) FROM notice_recipient) < %s ON CONFLICT DO NOTHING",
            (uuid, email, lang, _hash(stop), self._seal(stop), str(user)[:64], MAX_RECIPIENTS),
        )
        if not n:
            known = self._db("SELECT 1 FROM notice_recipient WHERE lower(email) = lower(%s)", (email,))
            return 400, {"error": "already_there" if known else "too_many"}
        return self._confirm_mail(uuid, email, lang)

    def _resend(self, body, _user):
        # Once a minute at most: the link in the previous mail stops working.
        rows = self._db(
            "SELECT uuid, email, lang FROM notice_recipient WHERE uuid = %s AND confirmed_at IS NULL "
            "AND confirm_expires < now() + interval '7 days' - interval '1 minute'",
            (str(body.get("uuid") or ""),),
        )
        if not rows or self.missing():
            return 409, {"error": self.missing() or "too_soon"}
        return self._confirm_mail(rows[0]["uuid"], rows[0]["email"], rows[0]["lang"])

    def _remove(self, body, _user):
        n = self._db("DELETE FROM notice_recipient WHERE uuid = %s", (str(body.get("uuid") or ""),))
        return (200, {"status": "ok"}) if n else (404, {"error": "not_found"})

    # --- the links in the mails, without a session ---

    def _link(self, kind, h, query):
        posted = isinstance(query, (bytes, bytearray))
        fields = parse_qs(query.decode("ascii", "replace")) if posted else query
        token = (fields.get("t") or [""])[0]
        found = self._db("SELECT lang FROM notice_recipient WHERE " + _FIND[kind], (_hash(token),)) if _TOKEN_RE.match(token) else []
        if found and posted and not self._db(_ACT[kind] + _FIND[kind], (_hash(token),)):
            found = []
        if found:
            code, text = 200, page(kind, found[0]["lang"], token, done=posted)
        else:
            code, text = 404, page("invalid", "de" if h.headers.get("Accept-Language", "").lower().startswith("de") else "en")
        h._send(
            code,
            text,
            "text/html; charset=utf-8",
            {
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
            },
        )

    def public_routes(self):
        return {(method, f"/api/public/notify/{kind}"): lambda h, query, kind=kind: self._link(kind, h, query) for kind in _FIND for method in ("GET", "POST")}
