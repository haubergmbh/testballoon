"""Sign-in with a local account: the pages /login and /password and their cookies.

Part of the Handler in server.py; self.app is that module.
"""

import hmac
import json
import secrets
import time
from urllib.parse import parse_qs, urlparse

import psycopg2

import localauth


class LoginRequests:
    def _local_email(self):
        """E-mail of the signed-in local admin (shown only to them), '' on any error."""
        ids = localauth.parse_uid((self._session() or {}).get("uid"), localauth.LOCAL_PREFIX)
        if not ids:
            return ""
        try:
            conn = psycopg2.connect(connect_timeout=3, **self.app.PG)
            try:
                return localauth.account_email(conn, ids[0])
            finally:
                conn.close()
        except Exception:  # noqa: BLE001 — informational only
            return ""

    def _must_change(self):
        """True when the page follows the login with a start password, not the menu of a signed-in admin."""
        return bool(self.app.parse_session(self._cookie("sqa_pwc")))

    def _pending_change(self):
        """(account_id, epoch) from a valid forced-change cookie or a local session, else None."""
        sess = self.app.parse_session(self._cookie("sqa_pwc"))
        ids = localauth.parse_uid(sess["uid"], localauth.PWC_PREFIX) if sess else None
        if not ids:
            sess = self.app.parse_session(self._cookie())
            ids = localauth.parse_uid(sess["uid"], localauth.LOCAL_PREFIX) if sess else None
        if not ids or not self.app.local_login() or not self.app.local_access(*ids):
            return None
        return ids

    def _redirect(self, location, cookies=()):
        self.send_response(302)
        for c in cookies:
            self.send_header("Set-Cookie", c)
        self.send_header("Location", location)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _return_path(self):
        """The page requested before the login (sqa_return cookie). Validated here: a cookie is client data."""
        target = self._cookie("sqa_return")
        return target if self.app.is_return_target(target) else "/"

    def _lang(self):
        q = (parse_qs(urlparse(self.path).query).get("lang") or [""])[0]
        return self.app.pick_lang(q, self.headers.get("Accept-Language", ""))

    def _send_auth_page(self, code, page_fn, *args, **kwargs):
        """Render a login/password page with a fresh double-submit CSRF token (cookie + hidden field)."""
        csrf = secrets.token_urlsafe(24)
        body = localauth.in_appearance(page_fn(self._lang(), csrf, *args, **kwargs), self._cookie("sqa_look"))
        self._send(
            code,
            body,
            ctype="text/html; charset=utf-8",
            headers={
                "Set-Cookie": f"sqa_csrf={csrf}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400",
                "Cache-Control": "no-store",
                "X-Frame-Options": "DENY",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
            },
        )

    def _send_login_page(self, code, error="", email="", message=None):
        self._send_auth_page(
            code,
            localauth.render_login,
            error,
            email=email,
            option=self.app.sign_in_option(),
            message=message,
            outside=self.app.outside_sign_in() if self.app.managed() else None,
        )

    def _local_sign_in(self, account_id):
        """Open the session of an account whose identity a plugin has proven. False = the account has no access."""
        self.app.forget_epoch(account_id)
        epoch, access = self.app.local_account(account_id)
        if not access:
            self.app.dlog("auth", "warn", "sign-in without access", account=account_id)
            self._send_login_page(403, "no_access")
            return False
        self.app.dlog("auth", "info", "sign-in through a provider", account=account_id)
        self._redirect(self._return_path(), self._local_cookies(account_id, epoch))
        return True

    def _read_form(self):
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            length = 0
        if length <= 0 or length > self.app.FORM_MAX:
            return None
        return self.app.parse_form(self.rfile.read(length))

    def _csrf_ok(self, form):
        cookie = self._cookie("sqa_csrf")
        return bool(cookie and form.get("csrf") and hmac.compare_digest(cookie, form["csrf"]))

    def _local_cookies(self, account_id, epoch):
        """Cookies for a fresh local session: the session itself, the others cleared."""
        token = self.app.sign_session(localauth.session_uid(account_id, epoch), int(time.time()) + self.app.SESSION_TTL)
        return [
            f"sqa_dash={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={self.app.SESSION_TTL}",
            "sqa_pwc=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
            "sqa_return=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
            *self.app.CONTROL.end_cookies(),
        ]

    def _renew_session(self):
        """Prolong a local session that is in use, up to SESSION_MAX after the sign-in. Any other
        session keeps its end."""
        sess, now = self._session(), int(time.time())
        exp = sess["exp"]
        headers = {}
        if sess["local"]:
            exp = max(exp, min(now + self.app.SESSION_TTL, sess["start"] + self.app.SESSION_MAX))
            token = self.app.sign_session(sess["uid"], exp, start=sess["start"])
            headers["Set-Cookie"] = f"sqa_dash={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={exp - now}"
        self._send(200, json.dumps({"session_expires_in": exp - now}), headers=headers)

    def _end_reason(self):
        """Why the browser reports an ended session (for the log)."""
        if not self._cookie():
            return "no_cookie"  # also after its end: the browser drops the cookie by itself
        if not self.app.parse_session(self._cookie()):
            return "expired_or_invalid"
        try:
            return "still_valid" if self._session() else "revoked"
        except self.app.SessionUnknown:
            return "db_unavailable"

    def _expired(self):
        return parse_qs(urlparse(self.path).query).get("expired") == ["1"]

    def _get_login(self, path):
        if path == "/login" and self._expired() and self.app.CONTROL.login_url() != "/login":
            # Sign in again where the session came from; the local form stays reachable where it is configured.
            self._send_auth_page(200, localauth.render_expired, self.app.outside_sign_in(), self.app.local_login())
            return
        if not self.app.local_login():
            self._send(404, json.dumps({"error": "not found"}))
            return
        if path == "/login":
            sess = self._session()
            if sess and sess["local"]:
                self._redirect("/")
                return
            self._send_login_page(200, "session" if self._expired() else "")
            return
        if not self._pending_change():
            self._redirect("/login")
            return
        self._send_auth_page(200, localauth.render_password, forced=self._must_change())

    def _post_login(self, path):
        if not self.app.local_login():
            self._send(404, json.dumps({"error": "not found"}))
            return
        form = self._read_form()
        if form is None or not self._csrf_ok(form):
            if path == "/login":
                self._send_login_page(403, "csrf")
            else:
                self._send_auth_page(403, localauth.render_password, "csrf", forced=self._must_change())
            return
        try:
            conn = psycopg2.connect(connect_timeout=3, **self.app.PG)
        except Exception:  # noqa: BLE001
            self._send(503, json.dumps({"error": "db unavailable"}))
            return
        try:
            if path == "/login":
                self._do_login(conn, form)
            else:
                self._do_change(conn, form)
        except localauth.Busy:
            self.app.dlog("auth", "warn", "local login busy")
            self._send(503, json.dumps({"error": "busy"}), headers={"Retry-After": "5"})
        finally:
            conn.close()

    def _do_login(self, conn, form):
        email = form.get("email", "")
        status, acct = localauth.attempt_login(conn, email, form.get("password", ""))
        if status == "locked":
            self.app.dlog("auth", "warn", "local login locked")
            self._send_login_page(429, "locked", email)
            return
        if status == "invalid":
            self.app.dlog("auth", "warn", "local login failed")
            self._send_login_page(401, "invalid", email)
            return
        if not self.app.local_account(acct["id"])[1]:
            self.app.dlog("auth", "warn", "local login without access", account=acct["id"])
            self._send_login_page(403, "no_access", email)
            return
        self.app.dlog("auth", "info", "local login", account=acct["id"], must_change=status == "must_change")
        if status == "must_change":
            token = self.app.sign_session(localauth.pwc_uid(acct["id"], acct["session_epoch"]), int(time.time()) + self.app.PWC_TTL)
            self._redirect("/password", [f"sqa_pwc={token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age={self.app.PWC_TTL}"])
            return
        self._redirect(self._return_path(), self._local_cookies(acct["id"], acct["session_epoch"]))

    def _do_change(self, conn, form):
        ids = self._pending_change()
        if not ids:
            self._redirect("/login")
            return
        new = form.get("new", "")
        if new != form.get("confirm", ""):
            self._send_auth_page(400, localauth.render_password, "mismatch", forced=self._must_change())
            return
        problem, epoch = localauth.change_password(conn, ids[0], ids[1], form.get("current", ""), new)
        if problem == "session":
            self._redirect("/login")
            return
        if problem:
            self._send_auth_page(400, localauth.render_password, problem, forced=self._must_change())
            return
        self.app.forget_epoch(ids[0])
        self.app.dlog("auth", "info", "local password changed", account=ids[0])
        self._redirect(self._return_path(), self._local_cookies(ids[0], epoch))
