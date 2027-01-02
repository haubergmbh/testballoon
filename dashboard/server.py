#!/usr/bin/env python3
"""TestBalloon dashboard: serves the SPA and its read API from the local Postgres, behind a TLS proxy at the domain root.

A signed session cookie (8h) comes from the local login or from a sign-in that a plugin adds (Control.sign_in).

Endpoints:
  GET /<page>        -> every page of the SPA (/, /security, /security/runs/<uuid>, see is_page_path):
                        ?auth_token present → Control.sign_in() answers;
                        else if a valid session cookie → serve the SPA; else remember the page and go to login.
  GET /assets/*      -> static SPA assets (no auth; just JS/HTML).
  GET /api/qa-runs   -> session-auth → recent qa_runs (?suite=&target=&include_hidden=&limit=&evaluated=,
                        newest-first; target is a comma-separated list of sites,
                        evaluated=1 only runs with an AI evaluation).
  GET /api/trend     -> session-auth → same rows ascending (for time charts; same filters).
  GET /api/sites     -> session-auth → the sites (hosts) with their runs: [{site, runs, hidden, last}] (?suite=), latest first;
                        then the domains without a run.
  GET /api/checks    -> session-auth → {checks} of ?run=<run_uuid>: every single check, null for runs without a list.
  GET /api/findings  -> session-auth → findings of ?run=<run_uuid> (severity-ordered; ?include_hidden=).
  GET /api/compare/list?section= | /api/compare/saved?uuid= , POST /api/compare/save -> saved comparisons.
  GET /api/compare   -> session-auth → {"runs":[…]} run summaries for ?runs=<uuid,uuid,…> (≤5, ordered).
  GET /api/screenshots         -> session-auth → screenshot metadata of ?run=<uuid> (?kind=&include_hidden=;
                                  keys never exposed, has_thumb boolean instead).
  GET /api/screenshots/compare -> session-auth → cross-run pairing by group_key for ?runs=<uuid,…> (≤5,
                                  ordered; ?kind=&include_hidden=). Returns {runs, groups:[…status…]}.
  GET /api/screenshot/<id>     -> session-auth → streams the image bytes from the local store
                                  (?thumb=1 for the thumbnail). id-only; path resolved+validated server-side.
  POST /api/hide     -> session-auth + CSRF header → soft-hide {scope:'run'|'finding'|'screenshot', ids:[…], reason?}
                        (reversible; run hides cascade to its findings). Audit: hidden_by/at/reason.
  POST /api/unhide   -> session-auth + CSRF header → restore {scope, ids:[…]} (clears the hidden flags).
  POST /api/run/delete -> delete ended runs for good {runs:[…]}: without confirm only what would go, with confirm: true it goes
                        (CSRF header, never read-only sessions). GET /api/run/deleted -> admins: record of deleted runs.
  POST /api/ignore   -> ignore findings from now on {ids:[…], whole_site, reason?}; POST /api/ignore/undo {uuid};
                        GET /api/ignore/list?section= (CSRF header, never read-only sessions).
  GET /api/monitor   -> session-auth → website monitoring: checks, limits, domains. GET /api/monitor/history?uuid=&range=;
                        POST /api/monitor/save | pause | delete (CSRF header, never for read-only sessions).
  GET /api/weekly    -> session-auth → the weekly test and its choices; POST /api/weekly/save | delete (CSRF header, never for read-only sessions).
  GET /api/results/download -> session-auth → all results as one JSON file (db/resultexport.py).
  GET /api/pairing   -> session-auth → paired Moodles; POST /api/pairing/create | remove | settings (CSRF header, never for read-only sessions). GET /api/versions → their Moodle and plugin versions with a rating.
  GET /api/pages     -> session-auth → pages entered for the tests; POST /api/pages/add | remove | active | exclude (CSRF header, never for read-only sessions).
  GET /api/notify/settings, POST /api/notify/add | resend | remove -> who gets mails; the links in the mails are
                        /api/public/notify/confirm | unsubscribe. POST /api/notify/server | server/test | server/delete -> the
                        mail server; without one saved there: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM,
                        SMTP_SECURITY (starttls | tls | none).
  GET /api/ai/connection -> session-auth → the user's AI provider without the key. POST saves it;
                        POST /api/ai/test | delete | evaluate {run, lang} (CSRF header, never for read-only sessions).
  GET /api/ai/progress?job= -> session-auth → {step, seconds, failed} of an AI request (ailib.progress).
  GET /api/status    -> session-auth → state + container values of the Docker services. No hosts.
  GET /healthz       -> 200 (no auth).
  GET/POST /login    -> local admin login, only when DASH_ADMIN_EMAIL is set.
  GET/POST /password -> change the local admin password (forced after the first login and after a reset).

CLI: `python server.py reset-admin` sets a one-time password for the local admin (forced change). Enterprise plugins
add commands and GET routes (DASH_PLUGINS_DIR, default /app/plugins).

Results are hidden reversibly or deleted for good. The dashboard DB user (sqa) owns the tables.

Env: PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD, SESSION_SECRET,
DASH_ADMIN_EMAIL + DASH_ADMIN_PASSWORD (local admin bootstrap, first start only),
DASH_CRED_KEY (64 hex chars; seals the stored test passwords),
DASH_NEWS_URL (news feed base, default ours; off = never ask for news),
DASH_REGISTER_URL (where this dashboard registers; empty or off = never, the default),
STATUS_PROBES (name=url,… of further services on the status page: runner, web).
"""

import contextlib
import functools
import hashlib
import hmac
import http.client
import io
import json
import os
import re
import select
import shutil
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse
from urllib.request import Request
from zoneinfo import ZoneInfo

import psycopg2

import accesslib

for _p in (os.path.dirname(os.path.abspath(__file__)), os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "db")):
    if os.path.exists(os.path.join(_p, "speclib.py")) and _p not in sys.path:
        sys.path.insert(0, _p)
        break
import ailib  # noqa: E402
import aiprompts  # noqa: E402
import cloudlib  # noqa: E402
import configlib  # noqa: E402
import dashplugins  # noqa: E402
import ignorelib  # noqa: E402
import langpack  # noqa: E402
import loadlib  # noqa: E402
import localauth  # noqa: E402
import monitorlib  # noqa: E402
import monitorprobe  # noqa: E402
import newsfeed  # noqa: E402
import noticelib  # noqa: E402
import noticemail  # noqa: E402
import pagelib  # noqa: E402
import pairlib  # noqa: E402
import planlib  # noqa: E402
import registerlib  # noqa: E402
import rundelete  # noqa: E402
import runnerq  # noqa: E402
import servicestats  # noqa: E402
import speclib  # noqa: E402
import steplib  # noqa: E402
import unattended  # noqa: E402
import versionlib  # noqa: E402
import weeklylib  # noqa: E402
from api_ai import AiRequests  # noqa: E402
from api_login import LoginRequests  # noqa: E402
from api_results import ResultRequests  # noqa: E402
from api_runs import RunRequests  # noqa: E402
from api_settings import SettingsRequests  # noqa: E402
from api_sites import SiteRequests  # noqa: E402
from resultqueries import STARTED_SQL, build_annotation_upsert, build_hide_query, pair_screenshots, parse_csv_param, sanitize_html  # noqa: E402

SESSION_SECRET = os.environ.get("SESSION_SECRET", "")
SESSION_TTL = int(os.environ.get("SESSION_TTL", "28800"))  # 8h; a local session is renewed while it is used
SESSION_MAX = max(SESSION_TTL, 7 * 86400)  # then even an active local session has to sign in again
# Key for the stored test passwords: 64 hex chars in .env, never in the DB. None = no passwords.
DASH_CRED_KEY = configlib.load_key()
# Local admin: enabled iff an e-mail is configured. The password is read only at
# bootstrap (main), never kept in a module global.
DASH_ADMIN_EMAIL = localauth.normalize_email(os.environ.get("DASH_ADMIN_EMAIL", ""))
LOCAL_LOGIN = bool(DASH_ADMIN_EMAIL)  # an account from the .env; see local_login()
PWC_TTL = 600  # the forced-change cookie lives 10 minutes
FORM_MAX = 8192
EPOCH_CACHE_TTL = 5
_EPOCH_CACHE = {}
_SEEN = {}  # account id -> time of its last request with a valid session
_EPOCH_LOCK = threading.Lock()
DASH_REGISTER_URL = registerlib.base_url(os.environ.get("DASH_REGISTER_URL", ""))  # empty = no form, no switch, no request
DASH_NEWS_URL = os.environ.get("DASH_NEWS_URL", "")  # news feed base, "off" = no request at all
# Local runner: job API on its own port inside the Docker network, never routed by Caddy.
RUNNER_TOKEN = os.environ.get("RUNNER_TOKEN", "")
RUNNER_PORT = int(os.environ.get("RUNNER_PORT", "8091"))
RUNNER_TIMEOUT_S = max(60, min(int(os.environ.get("RUNNER_TIMEOUT_S", str(runnerq.DEFAULT_TIMEOUT_S))), 3600))
STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
# On every response; a route can override one. SAMEORIGIN: the trace viewer runs in our own iframe.
# X-Robots-Tag: a dashboard and its sign-in page do not belong in search results.
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "same-origin",
    "X-Robots-Tag": "noindex, nofollow",
}
JSON_MAX = 20 * 1024 * 1024  # largest accepted JSON body of a write request
REQUEST_WAIT_S = 20  # a request must have arrived by then, a body gets more time by its size
SLOWEST_LINE = 32 * 1024  # bytes per second
MAX_REQUESTS = 256  # at the same time, open live views and downloads included
PG = {
    "host": os.environ.get("PGHOST", "postgres"),
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}

# Screenshots: the ingest writes this volume, the dashboard mounts it read-only.
SCREENSHOTS_DIR = os.environ.get("SCREENSHOTS_DIR", "/screenshots")
# Playwright traces, on the same volume; the viewer under /traceviewer/ loads them from here, never from outside.
TRACES_DIR = os.environ.get("TRACES_DIR", os.path.join(SCREENSHOTS_DIR, "_traces"))

# Set when the image is built, "dev" for a local run. Shown in the footer.
DASHBOARD_VERSION = os.environ.get("DASHBOARD_VERSION", "dev")
# Own https address for links in mails and to the companion, e.g. https://dash.example.com.
DASH_PUBLIC_URL = os.environ.get("DASH_PUBLIC_URL", "").strip().rstrip("/")

# Redaction: drop any field whose KEY looks secret, and mask long token-ish substrings in string VALUES.
_SECRET_KEY_RE = re.compile(r"token|secret|password|passwd|pwd|authorization|cookie|jwt|signature|\bsig\b|\bkey\b", re.I)
_SECRET_VAL_RE = re.compile(r"[A-Za-z0-9_\-]{24,}")


def _scrub(value):
    """Best-effort redaction of a logged field."""
    if isinstance(value, dict):
        return {k: ("<redacted>" if _SECRET_KEY_RE.search(str(k)) else _scrub(v)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_scrub(v) for v in value]
    if isinstance(value, str):
        return _SECRET_VAL_RE.sub("<redacted>", value)[:500]
    return value


def dlog(category, level, msg, **fields):
    """One event of this service. Warnings and errors go to stdout as JSON, everything goes to the log sinks of the plugins
    (contract v27). Never pass secrets or personal data: the scrubber is only a backstop."""
    rec = {"cat": category, "level": level, "msg": str(msg)[:500]}
    if fields:
        rec["fields"] = _scrub(fields)
    for sink in PLUGINS.log_sinks:
        sink(rec)
    if level in ("warn", "warning", "error"):
        try:
            print(json.dumps({"service": "dashboard", **rec}), flush=True)
        except (TypeError, ValueError):
            pass


# The request this thread answers, for request_cookie().
_REQ = threading.local()


def request_cookie(name):
    """A cookie of the current request; '' outside of one and on the public addresses."""
    handler = getattr(_REQ, "handler", None)
    return handler._cookie(name) if handler else ""


def build_upgrade_request(headers, path, extra=()):
    """Reconstruct the raw HTTP/1.1 WebSocket upgrade request for an upstream behind the dashboard.

    Only the WebSocket headers are forwarded; cookies and auth are dropped (the upstream trusts what the
    dashboard adds in `extra`, never the browser). `extra` = (name, value) pairs without CR/LF.
    """
    lines = ["GET %s HTTP/1.1" % path, "Host: upstream"]
    forward = ("upgrade", "connection", "sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-extensions")
    for name in forward:
        val = headers.get(name)
        if val:
            lines.append("%s: %s" % (name.title().replace("Websocket", "WebSocket"), val))
    for name, val in extra:
        if "\r" in name + val or "\n" in name + val:
            raise ValueError("header with line break")
        lines.append("%s: %s" % (name, val))
    return ("\r\n".join(lines) + "\r\n\r\n").encode()


def sign_session(userid: str, exp: int, read_only: bool = False, start: int | None = None) -> str:
    """A compact signed session token: <userid>.<read only>.<exp>[.<start>].<hmac>; start (sign-in time) is set on renewed
    sessions. A read-only session (1) sees everything and changes nothing; the flag is signed like the rest."""
    msg = f"{userid}.{'1' if read_only else '0'}.{exp}" + (f".{start}" if start is not None else "")
    sig = hmac.new(SESSION_SECRET.encode(), msg.encode(), hashlib.sha256).hexdigest()
    return f"{msg}.{sig}"


def parse_session(cookie: str):
    """Verify a session cookie and return {'uid','read_only','exp','start'} or None."""
    if not cookie or not SESSION_SECRET:
        return None
    parts = cookie.split(".")
    if len(parts) not in (4, 5):
        return None
    base, sig = cookie.rsplit(".", 1)
    expect = hmac.new(SESSION_SECRET.encode(), base.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig.encode(), expect.encode()):
        return None
    try:
        exp, start = int(parts[2]), int(parts[3]) if len(parts) == 5 else None
    except ValueError:
        return None
    if exp <= int(time.time()):
        return None
    return {"uid": parts[0], "read_only": parts[1] != "0", "exp": exp, "start": exp - SESSION_TTL if start is None else start}


def managed():
    """Whether a plugin decides about accounts, domains and runs instead of this dashboard (contract v10, control)."""
    return PLUGINS.control is not None


def config_problem(local_login=None, session_secret=None):
    """None if the start configuration is usable, else the reason."""
    local_login = LOCAL_LOGIN if local_login is None else local_login
    session_secret = SESSION_SECRET if session_secret is None else session_secret
    if not managed() and not local_login:
        return "DASH_ADMIN_EMAIL is missing"
    if local_login and not session_secret:
        return "the local login needs SESSION_SECRET"
    if RUNNER_TOKEN and len(RUNNER_TOKEN) < 32:
        return "RUNNER_TOKEN must have at least 32 characters"
    return None


class SessionUnknown(Exception):
    """The database is unreachable, so nobody can say whether the local session is still valid."""


def log_session(reason):
    """Always logged (unlike dlog): why a session ended or could not be checked. No identity, no cookie."""
    print(json.dumps({"service": "dashboard", "cat": "auth", "level": "warn", "msg": "session", "fields": {"reason": reason}}), flush=True)


def session_guard(fn):
    """Answer 503 instead of 401 on SessionUnknown: access stays closed, but the user is not signed out."""

    @functools.wraps(fn)
    def guarded(self):
        try:
            fn(self)
        except SessionUnknown:
            log_session("db_unavailable")
            if urlparse(self.path).path.startswith("/api/"):
                self._send(503, json.dumps({"error": "db unavailable"}), headers={"Retry-After": "5"})
            else:
                self._send(503, langpack.text(self._lang(), "login.database"), ctype="text/plain; charset=utf-8", headers={"Retry-After": "5"})

    return guarded


def local_login():
    """Whether local accounts may sign in: with the account from the .env, or once a control plugin lets further ones in."""
    return LOCAL_LOGIN or (managed() and bool(CONTROL.member_user()))


def main_email():
    """For localauth.main_account(): with a control plugin only the account from the .env has every right, not simply the first one."""
    return DASH_ADMIN_EMAIL if managed() else None


def local_account(account_id):
    """(session epoch, rights) of a local account, short cache. Rights None: it may not use the dashboard now. The main account
    always has every right, any other needs a plugin that knows it and the permission of a control plugin. Raises SessionUnknown if the database cannot be asked."""
    now = time.time()
    with _EPOCH_LOCK:
        hit = _EPOCH_CACHE.get(account_id)
    if hit and now - hit[2] < EPOCH_CACHE_TTL:
        return hit[:2]
    try:
        conn = psycopg2.connect(connect_timeout=3, **PG)
        try:
            epoch = localauth.current_epoch(conn, account_id)
            main = LOCAL_LOGIN and account_id == localauth.main_account(conn, main_email())
        finally:
            conn.close()
        known = PLUGINS.access and epoch is not None and not main and (not managed() or CONTROL.member_user())
        rights = PLUGINS.access(account_id) if known else None
        access = accesslib.ALL if main and epoch is not None else accesslib.Access(rights.get("admin"), rights.get("areas")) if rights else None
    except Exception as exc:  # noqa: BLE001 — no DB, no local session
        raise SessionUnknown from exc
    with _EPOCH_LOCK:
        _EPOCH_CACHE[account_id] = (epoch, access, now)
    return epoch, access


def local_access(account_id, epoch):
    """The rights of a session of a local account, None = the session no longer counts."""
    current, access = local_account(account_id)
    if current != epoch or not access:
        return None
    _SEEN[account_id] = time.time()
    return access


def outside_sign_in():
    """Where the control signs visitors in, {"name", "path"}, or None."""
    path = CONTROL.login_url()
    return {"name": CONTROL.login_name(), "path": path} if path else None


def sign_in_option():
    """Another way to sign in that a plugin offers, None = only the password."""
    try:
        return PLUGINS.sign_in_option() if PLUGINS.sign_in_option else None
    except Exception as exc:  # noqa: BLE001 - the password form must stay reachable
        dlog("auth", "error", "sign-in option failed", error=type(exc).__name__)
        return None


def forget_epoch(account_id):
    with _EPOCH_LOCK:
        _EPOCH_CACHE.pop(account_id, None)


# First path segments that are never a page of the SPA (own routes, or proxied elsewhere by Caddy).
NOT_PAGES = {"api", "assets", "healthz", "internal", "login", "logout", "password", "plugins", "traceviewer"}
_PAGE_PATH = re.compile(r"/|(?:/[A-Za-z0-9_-]+)+/?")
RETURN_TTL = 600  # how long the requested page survives the login round trip
EXPIRED_RETURN_TTL = 86400  # after an expired session the login page may stay open over night


def is_page_path(path):
    """True for a path the SPA renders. Only plain segments, so it is also a safe local redirect target."""
    return len(path) <= 200 and bool(_PAGE_PATH.fullmatch(path)) and path.split("/")[1] not in NOT_PAGES


def is_return_target(target):
    """A page path, optionally with ?lang=<language>: what may be kept in the sqa_return cookie."""
    path, sep, query = target.partition("?")
    return is_page_path(path) and (not sep or query in ["lang=" + lang for lang in langpack.LANGS])


def pick_lang(query_lang, accept_language):
    return langpack.pick(query_lang, accept_language)


def parse_form(raw):
    """Single-valued form fields from an urlencoded body."""
    return {k: v[0] for k, v in parse_qs(raw.decode("utf-8", "replace"), keep_blank_values=True).items()}


def safe_screenshot_path(rel):
    """Resolve a stored relative screenshot key (e.g. '<run>/<name>.png') to an absolute path INSIDE
    SCREENSHOTS_DIR, or None if it would escape (absolute / traversal). The client never sends a key —
    only a row id — but the DB value is still validated before we open the file. Pure → unit-testable."""
    if not rel or not isinstance(rel, str) or rel.startswith("/") or ".." in rel:
        return None
    root = os.path.realpath(SCREENSHOTS_DIR)
    full = os.path.realpath(os.path.join(root, rel))
    if full != root and not full.startswith(root + os.sep):
        return None
    return full


def stored_file(store, root, path):
    """(size, read) of a screenshot or trace, None when there is none; read(start, end) returns these bytes or raises OSError.
    `path` comes from the safe_*_path functions. What is not on the disk may lie where a plugin put it (contract v14)."""

    def elsewhere():
        name = os.path.relpath(path, os.path.realpath(root))
        size = PLUGINS.files[0](store, name) if PLUGINS.files else None
        return None if size is None else (size, lambda start, end: PLUGINS.files[1](store, name, start, end))

    def read(start, end):
        try:
            with open(path, "rb") as fh:
                fh.seek(start)
                return fh.read(end - start)
        except FileNotFoundError:  # moved away in this moment
            found = elsewhere()
            if not found:
                raise
            return found[1](start, end)

    if not path:
        return None
    return (os.path.getsize(path), read) if os.path.isfile(path) else elsewhere()


def safe_trace_path(rel):
    """Resolve a stored relative trace path ('<run>/<label>.zip') to an absolute path INSIDE TRACES_DIR, or
    None if it would escape (absolute / traversal). The client sends only a row id; the DB value is still
    validated before we open the file. Pure → unit-testable."""
    if not rel or not isinstance(rel, str) or rel.startswith("/") or ".." in rel:
        return None
    root = os.path.realpath(TRACES_DIR)
    full = os.path.realpath(os.path.join(root, rel))
    if full != root and not full.startswith(root + os.sep):
        return None
    return full


# Run settings + credential library.
CONFIG_PATHS = ("/api/sqa-config/read", "/api/sqa-config/write", "/api/sqa-cred/list", "/api/sqa-cred/write", "/api/sqa-cred/delete")
CONFIG_READ_PATHS = ("/api/sqa-config/read", "/api/sqa-cred/list")


SPEC_PATHS = (
    "/api/spec/list",
    "/api/spec/run",
    "/api/spec/update",
    "/api/spec/delete",
    "/api/spec/restore",
    "/api/spec/purge",
    "/api/spec/duplicate",
    "/api/spec/export",
    "/api/spec/import",
    "/api/spec/plan",
    "/api/spec/templates",
)
SPEC_READ_PATHS = ("/api/spec/list", "/api/spec/export", "/api/spec/templates")
RUNNER_PATHS = (
    "/api/runner/jobs",
    "/api/runner/start",
    "/api/runner/cancel",
    "/api/target/list",
    "/api/target/token",
    "/api/target/verify",
    "/api/target/remove",
)
# The run buttons of the sections and the overview use the local runner.
LOCAL_RUN_PATHS = ("/api/run/start", "/api/run-set/start", "/api/run/status", "/api/run/cancel", "/api/run/list")
LOCAL_RUN_KINDS = {"qa": "qa", "accessibility": "a11y", "lighthouse": "lighthouse", "security": "basecheck"}
# Runner kinds whose stored settings the local runner applies.
LOCAL_SETTING_KINDS = {"a11y": "accessibility", "lighthouse": "lighthouse"}
SPEC_PAGES = 50  # pages a saved test photographs: those it opened, then those its start page links to
LOCAL_RUN_STATES = {"queued": "queued", "running": "running", "done": "succeeded", "failed": "failed", "cancelled": "cancelled"}
# The user's own AI provider: dashboard DB only.
AI_PATHS = ("/api/ai/connection", "/api/ai/test", "/api/ai/delete", "/api/ai/evaluate", "/api/ai/prompts")
AI_LOCK = threading.Lock()  # one AI call at a time
IGNORE_PATHS = ("/api/ignore", "/api/ignore/undo")  # findings hidden for good, dashboard DB only
RUN_DELETE_PATH, RUN_DELETED_PATH = "/api/run/delete", "/api/run/deleted"  # dashboard DB only
TIMEZONE_PATH = "/api/timezone"  # time zone of all times shown here, dashboard DB only
REGISTRATION_PATHS = ("/api/registration/save", "/api/registration/usage", "/api/registration/delete")
WEEKLY_PATHS = ("/api/weekly/save", "/api/weekly/delete")  # the weekly test, dashboard DB only
MONITOR_PATHS = ("/api/monitor/save", "/api/monitor/pause", "/api/monitor/delete")  # dashboard DB only
COMPARE_SAVE_PATH = "/api/compare/save"  # saved comparisons, dashboard DB only
RUNNER_READ_PATHS = ("/api/runner/jobs", "/api/target/list", "/api/target/token")
# Every core POST endpoint (besides /login, /password); plugins can never take one of these.
CORE_POST_PATHS = (
    "/api/hide",
    "/api/unhide",
    "/api/annotation",
    "/api/run/start",
    "/api/run-set/start",
    "/api/run/status",
    "/api/run/cancel",
    "/api/run/list",
    "/api/load/place",
    "/api/load/continue",
    "/api/session/renew",
    *SPEC_PATHS,
    *RUNNER_PATHS,
    "/api/sqa-config/read",
    "/api/sqa-config/write",
    "/api/sqa-cred/list",
    "/api/sqa-cred/write",
    "/api/sqa-cred/delete",
    COMPARE_SAVE_PATH,
    *IGNORE_PATHS,
    RUN_DELETE_PATH,
    *AI_PATHS,
    *MONITOR_PATHS,
    *REGISTRATION_PATHS,
    *WEEKLY_PATHS,
    *cloudlib.POST_PATHS,
    TIMEZONE_PATH,
    *noticelib.POST_PATHS,
    *pairlib.POST_PATHS,
    *pagelib.POST_PATHS,
)
# Always answered by the core; the other addresses need the local runner or the control plugin.
LOCAL_POST_PATHS = (
    "/api/hide",
    "/api/unhide",
    "/api/annotation",
    "/api/load/place",
    "/api/load/continue",
    "/api/session/renew",
    *(p for p in SPEC_PATHS if p != "/api/spec/run"),
    *RUNNER_PATHS,
    *CONFIG_PATHS,
    COMPARE_SAVE_PATH,
    *IGNORE_PATHS,
    RUN_DELETE_PATH,
    *AI_PATHS,
    *MONITOR_PATHS,
    *REGISTRATION_PATHS,
    *WEEKLY_PATHS,
    *cloudlib.POST_PATHS,
    TIMEZONE_PATH,
    *noticelib.POST_PATHS,
    *pairlib.POST_PATHS,
    *pagelib.POST_PATHS,
)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D102 — a redirect fails the proof
        return None


_PROOF_OPENER = urllib.request.build_opener(_NoRedirect)


def news_fetch(url, max_bytes):
    """GET the news feed: no redirects, 5 s. Returns (status, text)."""
    with _PROOF_OPENER.open(Request(url, headers={"User-Agent": "testballoon-dashboard"}), timeout=5) as resp:
        return resp.status, resp.read(max_bytes).decode("utf-8")


NEWS = newsfeed.Feed(news_fetch)


def register_call(name, args):
    return registerlib.call(_PROOF_OPENER, DASH_REGISTER_URL, name, args)


def this_system(host=""):
    """What a registration says about this dashboard. host: used when no public address is set."""
    return {"address": DASH_PUBLIC_URL or (f"https://{host}" if host else ""), "edition": PLUGINS.edition, "version": DASHBOARD_VERSION}


def registration_job():
    _runner_db(registerlib.tick, register_call, {**this_system(), "edition": CONTROL.edition()}, managed(), time.time())


def proof_fetch(url):
    """GET the domain proof: https only, no redirects, 10 s, at most 1 KiB read. Returns (status, body), status 0 = no answer.

    A dashboard run for others asks public addresses only, whatever the name points to."""
    if not url.startswith("https://"):
        return 0, ""
    try:
        if managed():
            answer = monitorprobe._request(url, True, time.monotonic() + 10, 1024)
            return answer[0], answer[2].decode("utf-8", "replace")
        with _PROOF_OPENER.open(Request(url, headers={"User-Agent": "testballoon-dashboard"}), timeout=10) as resp:
            return resp.status, resp.read(1024).decode("utf-8", "replace")
    except Exception as exc:  # noqa: BLE001 — HTTP errors, redirects and transport errors all fail the proof
        why = getattr(exc, "reason", None)
        dlog("runs", "warn", "domain proof not read", status=getattr(exc, "code", 0), error=(why if isinstance(why, Exception) else exc).__class__.__name__)
        return (exc.code if isinstance(exc, urllib.error.HTTPError) else 0), ""


# Last sign of life of the local runner (any authenticated call). In memory only.
RUNNER_CONTACT = {"seen": None, "stats": {}}
KIND_CONTACT = {}  # the same for the runners of plugin kinds: kind -> {"seen", "stats"}


def runner_status(now):
    """Status card of the runner page: type, traffic light, last contact, job counts. No hosts, no raw errors."""
    state = CONTROL.runner_state(now)
    seen = state["seen"]
    return {
        "type": state["type"],
        "seen": int(seen) if seen else None,
        "state": runnerq.contact_state(now - seen if seen else None),
        **_runner_db(runnerq.stats),
    }


# Status page. Cached: open pages poll, the probes and the CPU average need some distance.
STATUS_PROBES = servicestats.parse_probes(os.environ.get("STATUS_PROBES", ""))
STATUS_CACHE_S = 10
_STATUS = {"at": 0.0, "body": None}
_STATUS_LOCK = threading.Lock()
SELF_STATS = servicestats.Sampler(DASHBOARD_VERSION)


def _contact(seen, stats, now):
    """A service that reports by itself; old values are not shown for a service that is gone."""
    state = runnerq.contact_state(now - seen if seen else None)
    return {"state": state, "seen": int(seen) if seen else None, **(stats if state == "ok" else {})}


def _collect_status(now):
    services = [{"name": "dashboard", "state": "ok", **SELF_STATS.sample()}]
    try:
        pg = _runner_db(servicestats.postgres)
        seen, stats = _runner_db(servicestats.load, "ingest")
        services += [{"name": "postgres", "state": "ok", **pg}, {"name": "ingest", **_contact(seen, stats, now)}]
    except Exception as exc:  # noqa: BLE001 — without the database nobody knows how the ingest is doing.
        dlog("system", "error", "status: database failed", detail=str(exc)[:200])
        services += [{"name": "postgres", "state": "down"}, {"name": "ingest", "state": "unknown"}]
    probes = dict(STATUS_PROBES)
    if not managed() and RUNNER_TOKEN:
        probes.pop("runner", None)
        services.append({"name": "runner", **_contact(RUNNER_CONTACT["seen"], RUNNER_CONTACT["stats"], now)})
        # Optional services: shown once they reported.
        services += [
            {"name": f"runner_{kind}", "label": obj.label, **_contact(KIND_CONTACT[kind]["seen"], KIND_CONTACT[kind]["stats"], now)}
            for kind, obj in PLUGINS.runner_kinds().items()
            if kind in KIND_CONTACT
        ]
    services += [{"name": name, **res} for name, res in servicestats.probe_all(probes).items()]
    out = {"checked_at": int(now), "services": services}
    if not managed():
        try:
            disk = shutil.disk_usage(SCREENSHOTS_DIR)
            out["disk"] = {"used": disk.total - disk.free, "total": disk.total}
        except OSError:
            pass
    return out


def service_status():
    with _STATUS_LOCK:
        now = time.time()
        if _STATUS["body"] is None or not 0 <= now - _STATUS["at"] < STATUS_CACHE_S:
            _STATUS.update(at=now, body=_collect_status(now))
        return _STATUS["body"]


def start_engine_poller():
    """Mirrors the state of the runs in the cloud engine into runner_job."""

    def loop():
        pause = runnerq.HEARTBEAT_S
        while True:
            time.sleep(pause)
            try:
                engine = cloud_engine()
                if engine:
                    engine.poll()
                    pause = engine.poll_pause()
                _runner_db(runnerq.reap_stale)
            except Exception:  # noqa: BLE001 — engine/DB hiccup: try again next round
                pass

    threading.Thread(target=loop, daemon=True).start()


def _runner_db(fn, *args, **kwargs):
    conn = psycopg2.connect(connect_timeout=3, **PG)
    try:
        return fn(conn, *args, **kwargs)
    finally:
        conn.close()


def known_timezone(name):
    try:
        return bool(ZoneInfo(name))
    except Exception:  # noqa: BLE001 - unknown or malformed names
        return False


def _timezone_read(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = 'timezone'")
        row = cur.fetchone()
    return row[0] if row else ""


def _timezone_write(conn, name):
    with conn.cursor() as cur:
        if name:
            cur.execute("INSERT INTO dash_kv (k, v) VALUES ('timezone', %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (name,))
        else:
            cur.execute("DELETE FROM dash_kv WHERE k = 'timezone'")
    conn.commit()


def proven_domains():
    """The domains with a valid proof (re-checked when older than the cache window): fail-closed, exact hosts, never raises."""
    try:
        conn = psycopg2.connect(connect_timeout=3, **PG)
    except psycopg2.Error:
        return []
    try:
        return runnerq.proven_targets(conn, proof_fetch, time.time())
    except Exception:  # noqa: BLE001 — fail closed
        return []
    finally:
        conn.close()


def domain_verified(domain):
    """The live proof of one domain within the limit of this edition. Raises JobError when the limit is reached."""
    return _runner_db(runnerq.domain_verified, domain, proof_fetch, time.time(), PLUGINS.limit("domains"))


class Control:
    """What another system may decide: accounts, domains and runs. A control plugin may replace single methods
    (contract v10, dashplugins.CONTROL_METHODS)."""

    # Sign-in from outside. The local login is not part of it.
    def sign_in(self, handler, _token):
        """Answer a page request that carries a login token."""
        handler._send(401, json.dumps({"error": "sso disabled"}))

    def accepts(self, _session):
        """Whether a session that is not a local one counts."""
        return False

    def login_url(self):
        """Where a visitor signs in, '' when nobody knows."""
        return "/login"

    def login_name(self):
        """What the visitor signs in with there, for the button of the login page."""
        return ""

    def logout_url(self):
        return "/login"

    def end_cookies(self):
        """Set-Cookie values that end a sign-in from outside, besides the session itself."""
        return []

    def closed(self, _handler, _path):
        """Answer a request while the dashboard is closed. True = answered."""
        return False

    def edition(self):
        """The name of this edition in the news feed and the usage data."""
        return PLUGINS.edition

    def member_user(self):
        """The user of the control plugin for whom local accounts act, '' = it lets none in."""
        return ""

    def config(self, _handler):
        """More fields for /api/config."""
        return {}

    def post(self, _path):
        """fn(handler, body) that answers one of CORE_POST_PATHS instead of the core, or None."""
        return None

    # Domains
    def targets(self, _handler):
        """What may be offered as run target: [{"domain", "target_uuid", "verified"}]; the start checks the proof again."""
        return [{"domain": t["domain"], "target_uuid": "", "verified": bool(t["verified_at"])} for t in _runner_db(runnerq.list_targets)]

    def target_registry(self, _handler):
        return {"status": "unavailable", "targets": []}

    def verified_domains(self, _handler):
        """Hosts this session may point a browser at, fail-closed."""
        return proven_domains()

    def domain_proof(self, _handler, domain):
        """The text a site serves to prove its domain, '' when it is unknown."""
        return _runner_db(runnerq.proof_token, domain)

    def monitor_token(self, _handler, domain):
        """The proof the monitoring looks for, '' = none is needed. Raises JobError when the domain is not one of ours."""
        if not domain_verified(domain):
            raise runnerq.JobError("ownership_unverified")
        return " ".join(_runner_db(runnerq.proof_tokens, domain))

    # Runs
    def runner_ready(self):
        return bool(RUNNER_TOKEN)

    def runner_state(self, _now):
        return {"type": "local", "seen": RUNNER_CONTACT["seen"]}

    def runner_start(self, handler, body):
        """Queue one job. Raises JobError."""
        return {"status": "queued", **queue_run(body, handler._session_userid())}

    def spec_start(self, _handler, _spec_uuid):
        """Run a saved test without an address; a start always names one."""
        return {"status": "rejected", "reason": "no_target"}

    def start_unattended(self, kind, target, _origin, spec_uuid, _target_uuid, urls, scope_prefix, max_urls, roles=(), crawl=None):
        """[(kind, run_uuid)] of the runs started without a session. Raises JobError."""
        if not runner_enabled():
            raise runnerq.JobError("run_failed")
        if kind == "set":
            return [(t["kind"], t["task_uuid"]) for t in local_run_set(target, UNATTENDED_USER)["tasks"]]
        if kind not in run_kinds():
            raise runnerq.JobError("bad_kind")
        area = (
            {"urls": urls, "scope_prefix": scope_prefix, "max_urls": max_urls, "roles": roles, "crawl": crawl}
            if urls and (kind == "qa" or (kind == "accessibility" and roles))
            else None
        )
        if area and same_run_open(run_kinds()[kind], target, area_params(run_kinds()[kind], target, area)):
            raise runnerq.JobError("duplicate")
        res = queue_run({"kind": run_kinds()[kind], "target_url": target, "spec_uuid": spec_uuid}, UNATTENDED_USER, area=area)
        return [(kind, res["run_uuid"])]

    def unattended_allow(self, _handler, _on):
        """Allow or end runs without a session where somebody else has to agree. '' or a user-safe reason."""
        return ""


CONTROL = Control()


def control_with(obj):
    """The core's Control with the methods a plugin replaces."""
    control = Control()
    for name in dashplugins.CONTROL_METHODS:
        if callable(getattr(obj, name, None)):
            setattr(control, name, getattr(obj, name))
    return control


def runner_enabled():
    """Runs can be started: by the local runner or by what the control plugin uses instead."""
    return CONTROL.runner_ready()


def engine_context():
    """What cloudlib needs from this service, also for the engine of a plugin."""
    return {
        "connect": lambda: psycopg2.connect(connect_timeout=3, **PG),
        "dlog": dlog,
        "domain_verified": domain_verified,
        "mark_spec_run": mark_spec_run,
        "job_identity": job_identity,
        "kind_timeout_s": lambda kind: kind_timeout_s(kind),
        "load_plan": lambda rec, domain: planlib.job_plan(rec, DASH_CRED_KEY, domain),
    }


def load_choice():
    """Zones, sources and small tests without minutes for the start dialog of a load test; no zones without an engine."""
    engine = cloud_engine()
    return engine.start_choice() if engine else {"zones": []}


def role_logins(domain, roles):
    """[{label, one-time token, address}] for the test roles of a paired website; a guest needs none."""
    endpoint = PLUGINS.context.get("login_endpoint")
    tokens = login_tokens(domain, [r for r in roles if r != "guest"]) if endpoint else {}
    return [{"label": role, "otl_token": token, "otl_endpoint": endpoint(domain)} for role, token in tokens.items()]


def rights_endpoint(domain):
    """Where a paired website tells an account whether it is an administrator, '' without a pairing."""
    endpoint = PLUGINS.context.get("rights_endpoint")
    return endpoint(domain) if endpoint and domain else ""


def job_identity(conn, kind, params, target=""):
    """Login data for a qa job (the identities of its spec, the account for the entered pages or one-time logins for the
    test roles), resolved at hand-over and never stored."""
    domain = runnerq.domain_of(target) if target else ""
    if kind in ("qa", "a11y") and isinstance(params, dict) and params.get("roles") and domain:
        return {"identities": role_logins(domain, params["roles"])}
    if kind not in ("qa", "a11y") or not isinstance(params, dict) or not (params.get("spec_uuid") or params.get("cred")):
        return None
    if params.get("cred") and not DASH_CRED_KEY:
        return None
    try:
        if params.get("cred"):
            cred = configlib.get_cred(conn, str(params["cred"]), DASH_CRED_KEY, domain)
            if not cred or not cred["password"]:
                return None
            rights = {"rights_endpoint": rights_endpoint(domain)} if params.get("crawl") else {}
            return {"identities": [{"label": str(params["cred"]), **cred, **rights}]}
        rec = speclib.get_spec(conn, str(params["spec_uuid"]))
        people = configlib.run_identities(conn, (rec or {}).get("default_identities"), DASH_CRED_KEY, lambda roles: role_logins(domain, roles), domain)
        first = next(({k: p[k] for k in ("username", "password")} for p in people if p.get("password")), {})  # all an older runner knows
        return {**first, "identities": people} if people else None
    except Exception:  # noqa: BLE001 — no identity: the spec runs with its placeholders unfilled
        return None


def mark_spec_run(spec_uuid, run_uuid):
    if not spec_uuid:
        return
    try:
        _speclib(speclib.mark_run, spec_uuid, run_uuid)
    except Exception:  # noqa: BLE001
        pass  # the run is queued; only the "last run" column stays stale


# Load tests from several zones, once the user entered a token.
ENGINE = cloudlib.Engine(
    {
        **engine_context(),
        "seal": lambda text: configlib.seal(DASH_CRED_KEY, text, b"engine.token"),
        "unseal": lambda blob: configlib.open_secret(DASH_CRED_KEY, blob, b"engine.token"),
    }
)


def cloud_engine():
    """The engine for load tests: that of the control plugin or the one to connect here."""
    return PLUGINS.engine() if managed() else ENGINE


def load_job(run_uuid):
    """The job of a load test, else None."""
    job = _runner_db(runnerq.by_run, run_uuid) if re.fullmatch(r"[A-Za-z0-9-]{1,64}", str(run_uuid)) else None
    return job if job and job["kind"] == "loadtest" else None


def waits_for(job):
    """Zones without a free server for a run that waits at our engine; [] = no such reason."""
    engine = cloud_engine() if job["status"] == "queued" else None
    return engine.waits_for(job["uuid"]) if engine else []


def waiting_places(job):
    """What of a load test is ready while it waits at our engine: [{zone, need, ready, state}]."""
    engine = cloud_engine() if job["status"] == "queued" else None
    return engine.places_of(job["uuid"]) if engine else []


def starts_in(job):
    """Seconds until the load begins once all sources are ready (cloudlib.Engine.starts_in), else None."""
    engine = cloud_engine() if job["status"] in runnerq.OPEN and job["status"] != "queued" else None
    return engine.starts_in(job["uuid"]) if engine else None


def open_offer(job):
    """The open question of a load test whose servers did not all start (cloudlib.Engine.offer_of), else None."""
    engine = cloud_engine() if job["status"] == "queued" and not job["cancel_requested"] else None
    return engine.offer_of(job["uuid"]) if engine else None


def waiting_lines():
    """Why jobs wait for our own runners, by job (runnerq.waiting_line)."""
    lines = _runner_db(runnerq.waiting_line, runnerq.effective_concurrency(PLUGINS.limit("parallel_runs")))
    for kind in PLUGINS.runner_kinds(licensed=False):
        lines.update(_runner_db(runnerq.waiting_line, 1, (kind,)))
    return lines


def load_live(run_uuid, after):
    """What the live view shows: the state of the run and every live value later than second `after`; None = no such run."""
    job = load_job(run_uuid)
    if not job:
        return None
    domain = runnerq.domain_of(job["target_url"])
    return {
        "run_uuid": job["run_uuid"],
        "status": LOCAL_RUN_STATES[job["status"]],
        "error_code": job["error_code"],
        "waiting_for": waits_for(job),
        "waiting_places": waiting_places(job),
        "offer": open_offer(job),
        "starts_in": starts_in(job),
        "minutes": job["minutes"],
        "tested": tested(job),
        "cancelling": bool(job["cancel_requested"]) and job["status"] in runnerq.OPEN,
        "target": domain,
        "place": _runner_db(loadlib.read_place, domain),
        "found_place": _runner_db(loadlib.read_found_place, run_uuid),
        "runner_place": _runner_db(loadlib.read_runner_place),
        "started": job["started_at"],
        "finished": job["finished_at"],
        "now": int(time.time()),
        "params": job["params"],
        "samples": _runner_db(loadlib.read_live, run_uuid, after),
    }


def tested(job):
    """What a job tests, for the head of its page: {"target": address without login and query, "name": of its saved test or ''}."""
    params = job["params"] or {}
    address, name = job["target_url"], params.get("name") or ""
    if job["kind"] == "loadtest":
        if params.get("path") and not params.get("plan"):  # as runAddress() in site.js: the target may carry the path already
            address = re.match(r"(?:https?://)?[^/?#]*", address)[0] + params["path"]
        name = name or (params.get("plan") and (_runner_db(speclib.get_spec, params["plan"]) or {}).get("name")) or ""
    return {"target": rundelete.bare_address(address), "name": name}


def started_as(conn, run_uuid):
    with conn.cursor() as cur:
        cur.execute(f"SELECT {STARTED_SQL} FROM runner_job j WHERE j.run_uuid = %s", (run_uuid,))
        return cur.fetchone()[0]


def run_log(run_uuid, after):
    """The live log of a run: its state and every step after number `after`; None = no such run."""
    job = _runner_db(runnerq.by_run, run_uuid) if re.fullmatch(r"[A-Za-z0-9-]{1,64}", str(run_uuid)) else None
    if not job:
        return None
    return {
        "status": LOCAL_RUN_STATES[job["status"]],
        "kind": section_kinds()[job["kind"]],
        **what_runs(job),
        **tested(job),
        "error_code": job["error_code"],
        "choice": _runner_db(started_as, run_uuid),
        "created": job["created_at"],
        "started": job["started_at"],
        "finished": job["finished_at"],
        "minutes": job["minutes"],
        "measured": _runner_db(loadlib.measured, run_uuid, job["params"]) if job["kind"] == "loadtest" else None,
        "now": int(time.time()),
        "steps": _runner_db(steplib.read, run_uuid, after),
    }


def section_kinds():
    """Kind of the runner -> kind in the sections, also for plugins without a license: their old runs stay."""
    return {
        **{v: k for k, v in LOCAL_RUN_KINDS.items()},
        "loadtest": "performance",
        **{name: obj.ticket for name, obj in PLUGINS.runner_kinds(licensed=False).items()},
    }


def run_kinds():
    """Kind in the sections -> kind of the runner."""
    return {**LOCAL_RUN_KINDS, **{name: name for name in PLUGINS.runner_kinds()}}


def kind_timeout_s(kind):
    """How long a run of this kind may take."""
    obj = PLUGINS.runner_kinds(licensed=False).get(kind)
    return obj.timeout_s if obj else RUNNER_TIMEOUT_S


def kind_runner_ready(kind):
    """Whether the runner of a plugin kind reported lately."""
    seen = KIND_CONTACT.get(kind, {}).get("seen")
    return seen is not None and runnerq.contact_state(time.time() - seen) != "down"


def runner_claim_payload(kind=""):
    """Claim the next job for the runner, or None. A qa job carries its spec text as snapshotted at start.

    kind: the one plugin kind this runner takes; the usual runner names none.
    """
    if kind:
        obj = PLUGINS.runner_kinds().get(kind)
        res = _runner_db(runnerq.claim, 1, obj.timeout_s, (kind,)) if obj else None
    else:
        limit = runnerq.effective_concurrency(PLUGINS.limit("parallel_runs"))
        res = _runner_db(runnerq.claim, limit, RUNNER_TIMEOUT_S)
    if not res:
        return None
    job, token = res
    out = {k: job[k] for k in ("uuid", "kind", "target_url", "params", "run_uuid", "timeout_s")}
    identity = _runner_db(job_identity, job["kind"], job["params"], job["target_url"])
    if identity:
        out["identity"] = identity
    return {"job": out, "write_token": token, "heartbeat_s": runnerq.HEARTBEAT_S}


def _speclib(fn, *args, **kwargs):
    """Run one speclib/configlib function on a fresh connection (it commits its own writes)."""
    conn = psycopg2.connect(**PG)
    try:
        return fn(conn, *args, **kwargs)
    finally:
        conn.close()


def entered_pages(target):
    """The pages the user entered for the domain of a target."""
    target = str(target or "").strip()
    domain = runnerq.domain_of(target if "://" in target else "https://" + target)
    return _speclib(pagelib.of_domain, domain) if domain else []


def excluded_pages(domain):
    """Patterns of the pages a run on this domain leaves out when it looks for pages."""
    return _speclib(pagelib.excluded, domain) if domain else []


def page_login(domain, label=None):
    """{"app", "cred"} of the account that opens the entered pages: the named one, else the only one of this website that can
    sign in. Raises JobError for the account of another website."""
    if label == "":
        return {}
    able = [c for c in _speclib(configlib.list_creds) if c["target_app"] in configlib.LOGIN_APPS and c["has_password"]]
    here = [c for c in able if domain and c["domain"] == domain]
    if label and any(c["label"] == label for c in able) and not any(c["label"] == label for c in here):
        raise runnerq.JobError("account_other_site")
    found = [c for c in here if c["label"] == label] if label else here if len(here) == 1 else []
    return {"app": found[0]["target_app"], "cred": found[0]["label"]} if found else {}


def foreign_accounts(rec, domain):
    """The stored accounts a saved test signs in with that do not belong to this website."""
    wanted = {r[5:] for r in rec["default_identities"] if r.startswith("cred:")}
    return [c["label"] for c in _speclib(configlib.list_creds) if c["label"] in wanted and c["domain"] != domain] if wanted else []


def area_params(kind, target, area):
    """Job parameters for the pages of a released area, once per role, or for a crawl with a stored account. Raises JobError."""
    domain = runnerq.domain_of(target)
    urls = [u for u in area["urls"] if runnerq.domain_of(u) == domain]
    crawl = area.get("crawl")
    if not crawl:
        urls = urls[: area.get("max_urls") or len(urls)]
    if not urls:
        raise runnerq.JobError("area_empty")
    roles = list(area.get("roles") or ([] if crawl else ["student"]))
    if kind == "a11y":
        stored = _speclib(configlib.get_setting, "", "accessibility") if not managed() else None
        params = {**configlib.runner_params("accessibility", stored[0] if stored else {}), "urls": urls, "roles": roles}
        return {**params, "limit_s": min(36000, max(RUNNER_TIMEOUT_S, 120 + len(urls) * pagelib.PAGE_S["a11y"] * len(roles)))}
    if crawl:
        login = {"roles": roles} if roles else page_login(domain, crawl.get("cred"))
        if not login:
            raise runnerq.JobError("no_login")
        most = int(crawl["max_urls"])
        params = {
            "suite": "scope",
            "crawl": True,
            "urls": urls[:most],
            "max_urls": most,
            **login,
            **({"shots": True} if crawl.get("shots") else {}),
            **configlib.search_params(excluded_pages(domain), crawl.get("max_depth")),
        }
        return {**params, "limit_s": max(RUNNER_TIMEOUT_S, pagelib.needed("qa", params))}
    params = {
        "suite": "scope",
        "urls": urls,
        "max_urls": len(urls),
        "capture": True,
        "roles": roles,
        **({"scope_prefix": area["scope_prefix"]} if area.get("scope_prefix") else {}),
    }
    params["limit_s"] = min(36000, pagelib.timeout("qa", params, RUNNER_TIMEOUT_S) * len(roles))
    return params


def same_run_open(kind, target, params):
    """The same test of the same pages waits or runs already."""
    return any(
        j["status"] in runnerq.OPEN and (j["kind"], j["target_url"]) == (kind, target) and all((j["params"] or {}).get(k) == v for k, v in params.items())
        for j in _runner_db(runnerq.list_jobs, 200)
    )


def what_runs(job):
    """Which test of its section a job is, for its name in the lists."""
    params = job["params"] or {}
    return (
        {
            "suite": params.get("suite") or "custom",
            "crawl": params.get("crawl") is True,
            "shots": params.get("shots") is True,
            "roles": list(params.get("roles") or []),
        }
        if job["kind"] == "qa"
        else {}
    )


def queue_run(body, userid, verified=None, area=None):
    """Queue one runner job. qa runs a library spec (its text is snapshotted now); the others take a URL.

    area: {"urls", "scope_prefix", "max_urls", "roles", "crawl"} as in start_unattended, only from the server's own code, never from a request.

    `verified(domain)` defaults to the dashboard's own live domain proof.
    """
    kind = str(body.get("kind") or "")
    own = PLUGINS.runner_kinds().get(kind)
    pages = [] if body.get("pages") is False or managed() else entered_pages(body.get("target_url"))
    if kind == "loadtest" and managed():  # at its engine only
        raise runnerq.JobError("invalid_kind")
    target = str(body.get("target_url") or "").strip()
    params = {}
    if kind in ("qa", "a11y") and area:
        params = area_params(kind, target, area)
    elif kind == "qa" and body.get("suite") == "pages":
        domain = runnerq.domain_of(target if "://" in target else "https://" + target)
        if managed() or not domain:
            raise runnerq.JobError("no_pages")
        pages = list(dict.fromkeys([f"https://{domain}/", *pages]))[: pagelib.MAX_PAGES]  # the start page always belongs to the list
        params = {"suite": "scope", "urls": pages, "max_urls": len(pages), "capture": body.get("shots") is not False, **page_login(domain, body.get("cred"))}
        params["limit_s"] = min(36000, pagelib.timeout("qa", params, RUNNER_TIMEOUT_S))
    elif kind == "qa":
        rec = _speclib(speclib.get_spec, str(body.get("spec_uuid") or ""))
        if not rec or rec["kind"] in speclib.LOAD_KINDS:
            raise runnerq.JobError("sqaspec_notfound")
        target = target or str(rec.get("target") or "")
        domain = runnerq.domain_of(target if "://" in target else "https://" + target)
        if domain and not speclib.fits(rec, domain):
            raise runnerq.JobError("test_other_site")
        if not managed() and foreign_accounts(rec, domain):
            raise runnerq.JobError("account_other_site")
        params = {
            "spec_uuid": rec["uuid"],
            "name": rec["name"],
            "spec": rec["spec"],
            "capture": rec["screenshots"],
            "max_urls": min(SPEC_PAGES, PLUGINS.limit("crawl_pages")),
        }
        if rec["screenshots"]:
            params.update(configlib.search_params(excluded_pages(domain)))
    elif kind in LOCAL_SETTING_KINDS and not managed():
        stored = _speclib(configlib.get_setting, "", LOCAL_SETTING_KINDS[kind])
        entry = stored[0] if stored else {}
        params = {
            **configlib.runner_params(LOCAL_SETTING_KINDS[kind], entry),
            **configlib.page_params(
                LOCAL_SETTING_KINDS[kind],
                entry,
                PLUGINS.limit("crawl_pages"),
                excluded_pages(runnerq.domain_of(target if "://" in target else "https://" + target)),
            ),
        }
    elif own:
        if managed() or not kind_runner_ready(kind):
            raise runnerq.JobError("runner_unavailable")
        params = own.params(body)
    if pages and not area and (own or kind in ("a11y", "lighthouse", "basecheck")):
        params["urls"] = pages
        if kind == "a11y":  # the start page stays public, the entered pages open with the account
            params.update(page_login(runnerq.domain_of(target if "://" in target else "https://" + target)))
    if kind in pagelib.FIND_KINDS and not area and (pages or params.get("max_urls", 1) > 1):
        params["limit_s"] = pagelib.timeout(kind, params, RUNNER_TIMEOUT_S)  # it stops in time to upload what it has
    if target and "://" not in target:
        target = "https://" + target
    if kind == "loadtest":
        if not runnerq.domain_of(target):
            raise runnerq.JobError("invalid_url")
        if body.get("confirm") is not True:  # the site is theirs and may go down
            raise runnerq.JobError("confirm_missing")
        try:
            params = loadlib.preview_params(body.get("load"), target)
        except loadlib.LoadError as exc:
            raise runnerq.JobError(str(exc)) from None
    conn = psycopg2.connect(connect_timeout=3, **PG)
    try:
        if verified is None:
            now = time.time()
            limit = PLUGINS.limit("domains")
            verified = lambda d: runnerq.domain_verified(conn, d, proof_fetch, now, limit)  # noqa: E731
        res = runnerq.create(conn, kind, target, params, userid, verified, more_kinds=PLUGINS.runner_kinds())
    finally:
        conn.close()
    if kind == "qa":
        mark_spec_run(params.get("spec_uuid"), res["run_uuid"])
    dlog("runs", "info", "runner job queued", job=res["uuid"], kind=kind)
    return res


def local_run_set(target, userid):
    """Queue every local check for one address and the entered pages, plus the saved tests of its domain. Open duplicates are skipped."""
    target = target.strip()
    if target and "://" not in target:
        target = "https://" + target
    domain = runnerq.domain_of(target)
    wanted = [("security", ""), ("accessibility", ""), ("lighthouse", "")] + ([("qa", "")] if entered_pages(target) else [])
    for spec in _speclib(speclib.list_specs):
        if speclib.fits(spec, domain):
            wanted.append(("qa", spec["uuid"]))
    still_open = {
        (j["kind"], j["target_url"], (j["params"] or {}).get("spec_uuid", "")) for j in _runner_db(runnerq.list_jobs, 200) if j["status"] in runnerq.OPEN
    }
    tasks, skipped = [], []
    for kind, spec_uuid in wanted:
        if (LOCAL_RUN_KINDS[kind], target, spec_uuid) in still_open:
            skipped.append({"kind": kind, "reason": "duplicate"})
            continue
        res = queue_run(
            {"kind": LOCAL_RUN_KINDS[kind], "target_url": target, "spec_uuid": spec_uuid, "suite": "pages" if kind == "qa" and not spec_uuid else ""}, userid
        )
        tasks.append({"kind": kind, "task_uuid": res["run_uuid"]})
    return {"status": "queued", "app_type": "", "tasks": tasks, "skipped": skipped}


# --- runs without a session ---------------------------------------------------------------------

UNATTENDED_USER = "unattended"
PUBLIC_MAX = 65536
PUBLIC_LIMIT = unattended.RateLimiter()
# Readable reasons; anything else is shown as a generic failure.
UNATTENDED_REASONS = {
    "not_allowed",
    "daily_limit",
    "ownership_unverified",
    "proof_silent",
    "no_credit",
    "no_subscription",
    "no_zone",
    "no_target",
    "sqaspec_notfound",
    "test_other_site",
    "account_other_site",
    "customspec_invalid",
    "duplicate",
    "invalid_url",
    "bad_kind",
    "runner_unavailable",
    "area_empty",
    "account_unavailable",
    "no_login",
    "load_limit",
    "load_short",
}


def login_tokens(domain, roles=("student", "trainer")):
    """One-time login tokens per role from the plugins, {} when none can issue one."""
    out = {}
    for role in roles:
        for provider in PLUGINS.login_providers:
            try:
                token = provider(domain, role)
            except Exception as exc:  # noqa: BLE001 — the run still starts, without the login
                dlog("runs", "warn", "login provider failed", error=exc.__class__.__name__)
                token = None
            if token:
                out[role] = token
                break
    return out


def check_domain(domain):
    """Look for the proof now. With a control plugin every start does that itself."""
    return managed() or _runner_db(runnerq.check_proof, domain, proof_fetch, time.time())


def monitor_limits():
    return {k: PLUGINS.limit(k) for k in ("monitor_checks", "monitor_interval_s", "domains")}


class SelfCheck:
    """The check of this dashboard: its own health address and the services of the status page."""

    min_interval_s = 60
    port = 8090
    START_S = 180  # the services of a new or updated server come up one after another, they count after this time

    def __init__(self):
        self._started = time.monotonic()

    def clean(self, _cur, _config):
        return {}

    def prepare(self, _cur, _config):
        return True

    def wait(self, _reason, _fails):
        return 0

    def ask(self, _check, _public_only, _prepared):
        return monitorprobe.measure(self._look)

    def _look(self, out):
        start = time.monotonic()
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=monitorprobe.TOTAL_S)
        try:
            conn.request("GET", "/healthz")
            out["status"] = conn.getresponse().status
        except (OSError, http.client.HTTPException):
            raise monitorprobe.Failed("connect") from None
        finally:
            conn.close()
        out["ms"] = round((time.monotonic() - start) * 1000)
        if out["status"] != 200:
            raise monitorprobe.Failed("status")
        if time.monotonic() - self._started >= self.START_S and any(s["state"] == "down" for s in service_status()["services"]):
            raise monitorprobe.Failed("service")


SELF_CHECK = SelfCheck()


def monitor_kinds():
    return {monitorlib.SELF: SELF_CHECK, **PLUGINS.monitor_kinds()}


def monitor_prove(handler, domain):
    """Raise JobError unless the domain is one of this dashboard and serves its proof right now."""
    if not domain:  # this dashboard itself
        return
    token = CONTROL.monitor_token(handler, domain)
    if token and monitorprobe.check_proof(domain, token, managed()) is not True:
        raise runnerq.JobError("ownership_unverified")
    _runner_db(monitorlib.proved, domain, token)


def unattended_allow(handler, plugin, on):
    """A plugin starts or stops needing runs without a session. Returns '' or a user-safe reason.

    The permission starts with a plugin that needs it and ends with the last one.
    """
    key = "unattended." + plugin
    others = _runner_db(_unattended_users, key)
    if on or not others:
        reason = CONTROL.unattended_allow(handler, on)
        if reason:
            return reason
    _runner_db(_unattended_mark, key, on)
    return ""


def _unattended_users(conn, but):
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM dash_kv WHERE k LIKE 'unattended.%%' AND k <> %s", (but,))
        return cur.fetchone()[0]


def _unattended_mark(conn, key, on):
    with conn.cursor() as cur:
        if on:
            cur.execute("INSERT INTO dash_kv (k, v) VALUES (%s, '1') ON CONFLICT (k) DO NOTHING", (key,))
        else:
            cur.execute("DELETE FROM dash_kv WHERE k = %s", (key,))
    conn.commit()


def start_unattended(kind, target, origin, spec_uuid="", target_uuid="", urls=None, scope_prefix="", max_urls=0, roles=(), crawl=None):
    """Start one run or, with kind 'set', every check without a session. roles: open the pages once per test role. crawl: follow links
    from these pages, {"max_urls", "max_depth", "cred"}; without roles it signs in with the stored account cred.

    Returns {"runs": [run_uuid, …], "reason": ""}; no runs come with a short, user-safe reason.
    """
    if origin not in unattended.ORIGINS:
        raise ValueError("bad origin")
    try:
        runs = CONTROL.start_unattended(
            kind, target, origin, spec_uuid, target_uuid, urls, scope_prefix, max_urls, *([roles] if roles or crawl else []), *([crawl] if crawl else [])
        )
    except runnerq.JobError as exc:
        reason = str(exc) if str(exc) in UNATTENDED_REASONS else "run_failed"
        dlog("runs", "warn", "unattended start refused", kind=kind, origin=origin, reason=reason)
        return {"runs": [], "reason": reason}
    for run_kind, run_uuid in runs:
        _runner_db(unattended.record_start, run_uuid, run_kind, target, origin, spec_uuid)
    dlog("runs", "info", "unattended start", kind=kind, origin=origin, runs=len(runs))
    return {"runs": [r for _, r in runs], "reason": "" if runs else "duplicate"}


def weekly_available():
    """The weekly test belongs to the core as long as no plugin brings schedules of its own (feature "schedule")."""
    return not managed() and "schedule" not in PLUGINS.usable()


def weekly_job():
    """Start the weekly test when its time has come."""
    plan = _runner_db(weeklylib.claim) if weekly_available() else None
    if not plan:
        return
    try:
        res = start_unattended(plan["kind"], "https://" + plan["domain"], "scheduled", spec_uuid=plan["spec_uuid"])
    except Exception as exc:  # noqa: BLE001 - the plan shows that nothing started
        dlog("runs", "error", "weekly start failed", error=exc.__class__.__name__)
        res = {"runs": [], "reason": "run_failed"}
    _runner_db(weeklylib.note, plan["slot"], (res["runs"] or [""])[0], res["reason"])
    if res["reason"] in ("ownership_unverified", "proof_silent"):  # one lost request must not cost the week
        _runner_db(weeklylib.retry, plan["slot"])


def prove_paired(domain):
    """Check the domain proof of a website that just paired, so that nobody has to ask for it."""
    if managed():
        return

    def check():
        try:
            dlog("runs", "info", "domain proof after pairing", verified=domain_verified(domain))
        except Exception as exc:  # noqa: BLE001 - for example the domain limit; the domains page still offers the check
            dlog("runs", "warning", "domain proof after pairing failed", error=exc.__class__.__name__)

    threading.Thread(target=check, daemon=True).start()


def start_for_website(pairing, origin, urls, scope_prefix, max_urls):
    """The runs a paired website asked for: every check, and where one-time logins exist a QA run over the pages it named."""
    target, at = "https://" + pairing["domain"], {"target_uuid": pairing["target_uuid"]}
    runs = start_unattended("set", target, origin, **at)["runs"]
    if urls and PLUGINS.login_providers:
        runs += start_unattended("qa", target, origin, urls=urls, scope_prefix=scope_prefix, max_urls=max_urls, **at)["runs"]
    return runs


class _TimedReader(io.RawIOBase):
    """Reads a request until its deadline, however slowly it arrives."""

    def __init__(self, sock):
        self.sock, self.deadline = sock, time.monotonic() + REQUEST_WAIT_S

    def readable(self):
        return True

    def readinto(self, buf):
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError("request too slow")
        self.sock.settimeout(left)
        try:
            return self.sock.recv_into(buf)
        finally:
            self.sock.settimeout(None)


class _TimedWriter(io.BufferedIOBase):
    """Every write has the time a slow line needs for it, so nobody holds a connection open by not reading."""

    def __init__(self, sock):
        self.sock = sock

    def writable(self):
        return True

    def write(self, data):
        with memoryview(data) as view:
            self.sock.settimeout(REQUEST_WAIT_S + view.nbytes / SLOWEST_LINE)
            try:
                self.sock.sendall(view)
            finally:
                self.sock.settimeout(None)
            return view.nbytes


class TimedRequests:
    """For request handlers: a request has REQUEST_WAIT_S to arrive, a large body or answer as long as a slow line needs."""

    def setup(self):
        super().setup()
        self._arriving = _TimedReader(self.connection)
        self.rfile.close()
        self.rfile, self.wfile = io.BufferedReader(self._arriving), _TimedWriter(self.connection)

    def parse_request(self):
        ok = super().parse_request()
        if ok:
            length = self.headers.get("Content-Length", "")
            size = min(int(length), JSON_MAX) if length.isdecimal() and len(length) < 20 else 0
            self._arriving.deadline = time.monotonic() + REQUEST_WAIT_S + size / SLOWEST_LINE
        return ok


class RunnerHandler(TimedRequests, BaseHTTPRequestHandler):
    """Internal runner API: bearer RUNNER_TOKEN, JSON in/out, claim/heartbeat/finish only."""

    def log_message(self, *args):  # noqa: D102 — quiet; dlog carries the audit
        pass

    def _reply(self, code, obj=None):
        data = json.dumps(obj or {}).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        self._reply(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        path = urlparse(self.path).path
        if path not in ("/internal/runner/claim", "/internal/runner/heartbeat", "/internal/runner/finish"):
            self._reply(404, {"error": "not found"})
            return
        auth = self.headers.get("Authorization", "")
        presented = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        if not (runner_enabled() and presented and hmac.compare_digest(RUNNER_TOKEN, presented)):
            self._reply(401, {"error": "invalid token"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
            body = json.loads(self.rfile.read(min(length, 65536)) or b"{}") if length > 0 else {}
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            self._reply(400, {"error": "bad json"})
            return
        kind = str(body.get("kind") or "")
        if kind and kind not in PLUGINS.runner_kinds(licensed=False):
            self._reply(400, {"error": "unknown kind"})
            return
        contact = KIND_CONTACT.setdefault(kind, {"seen": None, "stats": {}}) if kind else RUNNER_CONTACT
        contact["seen"] = time.time()
        if isinstance(body.get("stats"), dict):
            contact["stats"] = servicestats.clean(body["stats"])
        try:
            if path == "/internal/runner/claim":
                out = runner_claim_payload(kind)
                if out:
                    dlog("runs", "info", "runner job claimed", job=out["job"]["uuid"], kind=out["job"]["kind"])
                self._reply(200, out or {"job": None})
                return
            job_uuid = str(body.get("uuid") or "")
            if path == "/internal/runner/heartbeat":
                res = _runner_db(runnerq.heartbeat, job_uuid)
                self._reply(200 if res else 409, res or {"error": "not_running"})
                return
            ok = _runner_db(runnerq.finish, job_uuid, bool(body.get("ok")), str(body.get("error_code") or ""))
            dlog("runs", "info", "runner job finished", job=job_uuid, ok=bool(body.get("ok")), error_code=str(body.get("error_code") or "")[:32])
            self._reply(200 if ok else 409, {"ok": True} if ok else {"error": "not_running"})
        except Exception as exc:  # noqa: BLE001
            dlog("runs", "error", "runner api failed", detail=str(exc)[:200])
            self._reply(500, {"error": "db error"})


class DashboardServer(ThreadingHTTPServer):
    """At most MAX_REQUESTS at the same time, one more is told to try again."""

    def __init__(self, *args, **kwargs):
        self._free = threading.BoundedSemaphore(MAX_REQUESTS)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self._free.acquire(blocking=False):
            with contextlib.suppress(OSError):
                request.setblocking(False)
                request.send(b"HTTP/1.0 503 Service Unavailable\r\nRetry-After: 5\r\nContent-Length: 0\r\n\r\n")
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._free.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._free.release()

    def handle_error(self, request, client_address):
        """Someone who closes a page while it loads, or is too slow, is no error worth a stack trace in the log."""
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            super().handle_error(request, client_address)


def start_runner_api():
    """Fail interrupted jobs, then serve the internal runner API and reap stale jobs in the background."""
    n = _runner_db(runnerq.fail_interrupted)
    if n:
        dlog("runs", "warning", "runner jobs interrupted by restart", count=n)
    threading.Thread(target=DashboardServer(("0.0.0.0", RUNNER_PORT), RunnerHandler).serve_forever, daemon=True).start()

    def reap():
        while True:
            time.sleep(runnerq.STALE_AFTER_S / 3)
            try:
                if _runner_db(runnerq.reap_stale):
                    dlog("runs", "warning", "stale runner jobs failed")
            except Exception:  # noqa: BLE001 — DB hiccup: try again next round
                pass

    threading.Thread(target=reap, daemon=True).start()


class Handler(TimedRequests, LoginRequests, SettingsRequests, AiRequests, SiteRequests, RunRequests, ResultRequests, BaseHTTPRequestHandler):
    app = sys.modules[__name__]  # for the parts in api_*.py: they read its settings and helpers at the time of the request

    def version_string(self):
        return "TestBalloon"  # visitors need not know the server software and its version

    def _send(self, code, body, ctype="application/json", headers=None):
        data = body if isinstance(body, (bytes, bytearray)) else str(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in {**SECURITY_HEADERS, **(headers or {})}.items():
            self.send_header(k, v)
        self.end_headers()
        # HEAD must carry the headers (incl. Content-Length + Accept-Ranges) but NO body.
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_HEAD(self):  # noqa: N802
        # The Playwright trace viewer's zip reader probes the trace URL with HEAD (to learn the size + that
        # Range is supported) before issuing range GETs. Run the same routing as GET; _send drops the body.
        self.do_GET()

    def _cookie(self, name="sqa_dash"):
        raw = self.headers.get("Cookie", "")
        for part in raw.split(";"):
            if "=" in part:
                k, v = part.strip().split("=", 1)
                if k == name:
                    return v
        return ""

    def _authed(self):
        return self._session() is not None

    def _session(self):
        """The verified session, or None. Local sessions are checked against the account epoch and never come
        read-only; whether any other session counts is up to CONTROL. The forced-change cookie identity never counts as a session."""
        sess = parse_session(self._cookie())
        if not sess:
            return None
        uid = sess["uid"]
        if uid.startswith(localauth.PWC_PREFIX):
            return None
        if uid.startswith(localauth.LOCAL_PREFIX):
            ids = localauth.parse_uid(uid, localauth.LOCAL_PREFIX)
            access = local_access(*ids) if ids and local_login() else None
            if not access:
                return None
            sess["access"] = access
            sess["read_only"] = False
            sess["local"] = True
            return sess
        if not CONTROL.accepts(sess):
            return None
        sess["local"] = False
        sess["access"] = accesslib.ALL
        return sess

    def _access(self):
        """The rights of this session; without one nothing."""
        return (self._session() or {}).get("access") or accesslib.Access()

    def _refused(self, method, path, params):
        """Answer a signed-in request its account has no right for. True = answered."""
        if not self._authed():
            return False  # the address itself answers 401

        def select(sql, args):
            rows = self._select(sql, args)
            if not isinstance(rows, list):
                raise SessionUnknown
            return [tuple(r.values()) for r in rows]

        if accesslib.allowed(self._access(), method, path, params, select, PLUGIN_RULES):
            return False
        self._send(403, json.dumps({"error": "no_right"}))
        return True

    def _control_userid(self):
        """The user of this session for the control plugin; a local account acts for the one who let it in, else ''."""
        sess = self._session()
        if not sess:
            return ""
        return CONTROL.member_user() if sess["local"] else sess["uid"]

    def _session_userid(self):
        sess = self._session()
        return sess["uid"] if sess else ""

    def _session_read_only(self):
        sess = self._session()
        return bool(sess and sess["read_only"])

    def _refuse_read_only(self):
        """Answer a write of a session that may only look. True = answered."""
        if not self._session_read_only():
            return False
        self._send(403, json.dumps({"error": "read_only"}))
        return True

    @session_guard
    def do_GET(self):  # noqa: N802
        _REQ.handler = self
        parsed = urlparse(self.path)
        path = parsed.path
        if "%00" in (self.path if path.startswith("/api/") else parsed.query):  # no text of the database can hold it
            self._send(400, json.dumps({"error": "bad request"}))
            return
        if path.startswith("/api/public/"):
            self._public("GET", path, parsed.query)
            return
        if path == "/healthz":
            self._send(200, json.dumps({"status": "ok"}))
            return
        if path == "/logout":
            # Clear the session, then go where the sign-in came from. No auth needed: clearing your own
            # cookie is always safe.
            # ?expired=1 (sent by the SPA on a 401): end only the dashboard session, explain it on
            # the login page and remember the page for after the login.
            local = self._cookie().startswith(localauth.LOCAL_PREFIX)  # only picks the page; needs no database
            expired = self._expired()
            if expired:
                log_session(self._end_reason())
                dest = "/login?expired=1&lang=" + self._lang()
            else:
                dest = "/login" if local else CONTROL.logout_url()
            self.send_response(302)
            self.send_header("Set-Cookie", "sqa_dash=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0")
            self.send_header("Set-Cookie", "sqa_pwc=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0")
            for cookie in CONTROL.end_cookies():
                self.send_header("Set-Cookie", cookie)
            back = (parse_qs(parsed.query).get("return") or [""])[0]
            if expired and is_return_target(back):
                self.send_header("Set-Cookie", f"sqa_return={back}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={EXPIRED_RETURN_TTL}")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Location", dest)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/login", "/password"):
            self._get_login(path)
            return
        if CONTROL.closed(self, path):
            return
        if is_page_path(path) and path not in PLUGINS.routes:
            token = (parse_qs(parsed.query).get("auth_token") or [""])[0]
            if token:
                CONTROL.sign_in(self, token)
                return
            if self._authed():
                self._serve_static("index.html")
            else:
                # Cold visit without a session: to the sign-in and back, else 401.
                # With further accounts the sign-in page offers both ways.
                dest = "/login" if CONTROL.member_user() else CONTROL.login_url()
                if dest:
                    self.send_response(302)
                    lang = (parse_qs(parsed.query).get("lang") or [""])[0]
                    target = f"{path}?lang={lang}" if lang in langpack.LANGS else path
                    self.send_header("Set-Cookie", f"sqa_return={target}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={RETURN_TTL}")
                    self.send_header("Location", dest)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                else:
                    self._send(401, json.dumps({"error": "not authenticated"}))
            return
        if path.startswith("/assets/"):
            # Vite emits hashed bundles under dist/assets/ (copied to static/assets/); keep the sub-dir.
            self._serve_static("assets/" + path[len("/assets/") :])
            return
        if path.startswith("/plugins/"):
            # UI files of an Enterprise plugin, only for a signed-in user.
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            name, _, rel = path[len("/plugins/") :].partition("/")
            root = PLUGINS.ui.get(name)
            if not root:
                self._send(404, json.dumps({"error": "not found"}))
                return
            self._serve_file(root, unquote(rel), cache="no-cache")
            return
        query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
        if (path.startswith("/api/") or path in PLUGINS.routes) and self._refused("GET", path, query):
            return
        if path == "/api/config":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            # login_url: where a login starts. session_expires_in: the page checks its session then. Nothing here is secret.
            sess = self._session() or {}
            local = bool(sess.get("local"))
            self._send(
                200,
                json.dumps(
                    {
                        "managed": managed(),
                        "auth": "local" if local else "outside",
                        "session_expires_in": max(0, sess.get("exp", 0) - int(time.time())),
                        "runner": runner_enabled(),
                        "ai": self._ai_ready(),
                        "timezone": self._timezone(),
                        "places": self._places(),
                        "password_url": "/password" if local else "",
                        "account_email": self._local_email() if local else "",
                        "login_url": "/login" if local else CONTROL.login_url(),
                        "version": DASHBOARD_VERSION,
                        "edition": PLUGINS.edition,
                        "unlicensed": PLUGINS.public()["unlicensed"],
                        "features": PLUGINS.public()["features"],
                        "plugins": PLUGINS.public()["plugins"],
                        "control": bool(self._control_userid()),
                        "read_only": self._session_read_only(),
                        "access": self._access().public(),
                        **CONTROL.config(self),
                    }
                ),
            )
            return
        # Read-API for the consumer dashboard. All read-only, session-authed. The
        # `include_hidden` toggle surfaces soft-hidden runs/findings; default hides them.
        q = parse_qs(parsed.query)

        def _one(key, default=""):
            return (q.get(key) or [default])[0]

        def _flag(key):
            return _one(key).lower() in ("1", "true", "yes", "on")

        if path in ("/api/qa-runs", "/api/trend"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            try:
                limit = min(500, max(1, int(_one("limit", "100"))))
            except ValueError:
                limit = 100
            # /api/trend is ascending (for time charts); /api/qa-runs newest-first (for the list).
            self._send(
                200,
                json.dumps(
                    self._runs(
                        _one("suite"),
                        _flag("include_hidden"),
                        limit,
                        asc=(path == "/api/trend"),
                        targets=parse_csv_param(_one("target")),
                        evaluated=_flag("evaluated"),
                    )
                ),
            )
            return
        if path == "/api/sites":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._send(200, json.dumps(self._sites(_one("suite"))))
            return
        if path == "/api/sqa-targets":
            # the configured target registry (switcher source).
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._send(200, json.dumps(CONTROL.target_registry(self)))
            return
        if path == "/api/findings":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            if not run:
                self._send(400, json.dumps({"error": "missing run"}))
                return
            self._send(200, json.dumps(self._findings(run, _flag("include_hidden"))))
            return
        if path == "/api/checks":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            if not run:
                self._send(400, json.dumps({"error": "missing run"}))
                return
            self._send(200, json.dumps(self._checks(run)))
            return
        if path == "/api/ai_eval":
            # AI evaluation of a run: read-only, AI-generated, respects hidden.
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            if not run:
                self._send(400, json.dumps({"error": "missing run"}))
                return
            dlog("ai", "info", "ai_eval read", run=run)
            self._send(200, json.dumps(self._ai_eval(run, _flag("include_hidden"))))
            return
        if path == "/api/ai/prompts":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            try:
                data = {"prompts": self._speclib(aiprompts.prompts, PLUGINS.ai_template, langpack.pick(_one("lang")))}
            except Exception as exc:  # noqa: BLE001
                dlog("ai", "error", "ai read failed", path=path, error=type(exc).__name__)
                self._send(500, json.dumps({"error": "ai_failed"}))
                return
            self._send(200, json.dumps(data))
            return
        if path == "/api/ai/progress":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._send(200, json.dumps(ailib.progress(_one("job") or "")))
            return
        if path == "/api/ai/connection":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            try:
                conn = {**self._speclib(ailib.public), **self._ai_state()}
            except Exception as exc:  # noqa: BLE001
                dlog("ai", "error", "ai connection read failed", error=type(exc).__name__)
                self._send(500, json.dumps({"error": "ai_failed"}))
                return
            self._send(200, json.dumps({"connection": conn, "providers": ailib.PROVIDERS}))
            return
        if path == "/api/compare":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            # Up to 5 runs, order preserved so the UI can treat the first as the baseline.
            uuids = parse_csv_param(_one("runs"))[:5]
            self._send(200, json.dumps({"runs": [self._run_by_uuid(u) for u in uuids]}))
            return
        if path == RUN_DELETED_PATH:  # admins only: accesslib has no rule for it
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._run_deletion(rundelete.list_deleted)
            return
        if path == "/api/ignore/list":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._ignore(ignorelib.list_rules, _one("section"))
            return
        if path == noticelib.SETTINGS_PATH:
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._notice(NOTICES.settings)
            return
        if path in (pairlib.LIST_PATH, versionlib.READ_PATH):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._pairing_read(path)
            return
        if path == "/api/pages":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return

            def pages():
                domains = sorted({t["domain"] for t in CONTROL.targets(self)})
                found, titles = self._speclib(pagelib.found, domains)
                return 200, {
                    "pages": self._speclib(pagelib.listing),
                    "off": self._speclib(pagelib.listing, False),
                    "found": found,
                    "titles": titles,
                    "domains": domains,
                    "exclude": {d: excluded_pages(d) for d in domains},
                    "finds": PLUGINS.limit("crawl_pages") > 1,
                }

            self._pages_answer(pages)
            return
        if path in ("/api/monitor", "/api/monitor/history"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._monitor_read(path, _one)
            return
        if path in ("/api/compare/list", "/api/compare/saved"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._compare_read(path, _one("section"), _one("uuid"), _flag("include_hidden"))
            return
        if path == "/api/run/steps":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            after = _one("after", "0")
            try:
                found = run_log(_one("run"), int(after) if re.fullmatch(r"[0-9]{1,7}", after) else 0)
            except Exception as exc:  # noqa: BLE001
                dlog("data", "error", "live log read failed", detail=str(exc)[:200])
                self._send(500, json.dumps({"error": "db error"}))
                return
            self._send(200 if found else 404, json.dumps(found or {"error": "not_found"}))
            return
        if path in ("/api/load/zones", "/api/load/live"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            if path == "/api/load/zones":
                self._send(200, json.dumps(load_choice()))
                return
            after = _one("after", "-1")
            try:
                live = load_live(_one("run"), int(after) if re.fullmatch(r"-1|[0-9]{1,6}", after) else -1)
            except Exception as exc:  # noqa: BLE001
                dlog("data", "error", "live values read failed", detail=str(exc)[:200])
                self._send(500, json.dumps({"error": "db error"}))
                return
            self._send(200 if live else 404, json.dumps(live or {"error": "not_found"}))
            return
        if path == "/api/engine":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._send(200, json.dumps({"available": False} if managed() else {"available": True, **ENGINE.state()}))
            return
        if path == "/api/weekly":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._weekly()
            return
        if path == "/api/results/download":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._results_download()
            return
        if path == "/api/registration":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            state = _runner_db(registerlib.public, DASH_REGISTER_URL, managed())
            self._send(200, json.dumps({**state, "email": self._local_email()}))
            return
        if path == "/api/news":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            url = newsfeed.feed_url(DASH_NEWS_URL, CONTROL.edition())
            self._send(200, json.dumps({"items": NEWS.items(url)}))
            return
        if path == "/api/status":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._send(200, json.dumps(service_status()))
            return
        # Screenshots: gallery (one run) + cross-run visual compare. Metadata only —
        # the image bytes are streamed by /api/screenshot/<id> below (keys never reach the client).
        if path == "/api/screenshots":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            if not run:
                self._send(400, json.dumps({"error": "missing run"}))
                return
            self._send(200, json.dumps(self._screenshots([run], _flag("include_hidden"), _one("kind"))))
            return
        if path == "/api/screenshots/compare":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            uuids = parse_csv_param(_one("runs"))[:5]
            rows = self._screenshots(uuids, _flag("include_hidden"), _one("kind"))
            groups = pair_screenshots(rows if isinstance(rows, list) else [], uuids)
            self._send(200, json.dumps({"runs": uuids, "groups": groups}))
            return
        if path.startswith("/api/screenshot/"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._serve_screenshot(path[len("/api/screenshot/") :], thumb=_flag("thumb"), include_hidden=_flag("include_hidden"))
            return
        if path == "/api/traces":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            if not run:
                self._send(400, json.dumps({"error": "missing run"}))
                return
            self._send(200, json.dumps(self._traces(run)))
            return
        if path.startswith("/api/trace/"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._serve_trace(path[len("/api/trace/") :])
            return
        # The Playwright trace viewer (static bundle baked into the image). The "View trace"
        # link opens /traceviewer/index.html?trace=/api/trace/<id>; the viewer fetches the zip same-origin.
        if path == "/traceviewer" or path == "/traceviewer/":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._serve_static("traceviewer/index.html")
            return
        if path.startswith("/traceviewer/"):
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            self._serve_static("traceviewer/" + path[len("/traceviewer/") :])
            return
        if path == "/api/annotation":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            group = _one("group")
            if not run or not group:
                self._send(400, json.dumps({"error": "run and group required"}))
                return
            self._send(200, json.dumps(self._annotation(run, group)))
            return
        if path == "/api/annotations":
            if not self._authed():
                self._send(401, json.dumps({"error": "not authenticated"}))
                return
            run = _one("run")
            if not run:
                self._send(400, json.dumps({"error": "run required"}))
                return
            self._send(200, json.dumps(self._annotations(run)))
            return
        plugin_route = PLUGINS.routes.get(path)
        if plugin_route:
            # Enterprise plugin route. Last, so a plugin never shadows a core route; the
            # plugin checks the session itself (handler._session()).
            plugin_route(self, parse_qs(parsed.query))
            return
        self._send(404, json.dumps({"error": "not found"}))

    def ws_tunnel(self, upstream, path="/", extra=()):
        """Tunnel this WebSocket upgrade to `upstream` (host, port) and relay bytes until either side closes.

        For plugins: the caller has checked the session; the upstream gets only the WebSocket
        headers plus `extra`. Returns False (after a 400/502) when nothing was tunnelled.
        """
        if self.headers.get("upgrade", "").lower() != "websocket":
            self._send(400, json.dumps({"error": "websocket upgrade required"}))
            return False
        try:
            up = socket.create_connection(upstream, timeout=10)
        except OSError:
            self._send(502, json.dumps({"error": "upstream unavailable"}))
            return False
        self.close_connection = True  # we own the socket now; never keep-alive after the tunnel
        try:
            up.sendall(build_upgrade_request(self.headers, path, extra))
            self._pump(self.connection, up)
        finally:
            try:
                up.close()
            except OSError:
                pass
        return True

    @staticmethod
    def _pump(a, b):
        """Bidirectional byte relay between two sockets until either side closes."""
        socks = [a, b]
        try:
            a.setblocking(True)
            b.setblocking(True)
            while True:
                readable, _, errored = select.select(socks, [], socks, 300)
                if errored or not readable:
                    break
                for s in readable:
                    data = s.recv(65536)
                    if not data:
                        return
                    (b if s is a else a).sendall(data)
        except OSError:
            pass

    @session_guard
    def do_POST(self):  # noqa: N802
        # Every write needs a
        # session AND a custom CSRF header (a same-origin fetch sets it; a cross-site form
        # cannot), on top of the SameSite=Lax session cookie.
        _REQ.handler = self
        path = urlparse(self.path).path
        if path.startswith("/api/public/"):
            self._public("POST", path)
            return
        if path in ("/login", "/password"):
            self._post_login(path)
            return
        plugin_post = None if path in CORE_POST_PATHS else PLUGINS.post_routes.get(path)
        if not plugin_post and path not in CORE_POST_PATHS:
            self._send(404, json.dumps({"error": "not found"}))
            return
        if not self._authed():
            self._send(401, json.dumps({"error": "not authenticated"}))
            return
        if CONTROL.closed(self, path):
            return
        if not self.headers.get("X-SQA-CSRF"):
            self._send(403, json.dumps({"error": "missing csrf header"}))
            return
        plugin_post = plugin_post or CONTROL.post(path)
        local_run = path in LOCAL_RUN_PATHS and not managed() and runner_enabled()
        if not plugin_post and path not in LOCAL_POST_PATHS and not local_run:
            self._send(403, json.dumps({"error": "runner_unavailable"}))
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            length = 0
        if length > JSON_MAX:
            self.close_connection = True
            self._send(413, json.dumps({"error": "too large"}))
            return
        try:
            body = json.loads(self.rfile.read(length) or b"{}") if length > 0 else {}
        except ValueError:
            self._send(400, json.dumps({"error": "bad json"}))
            return
        if self._refused("POST", path, body if isinstance(body, dict) else {}):
            return
        if plugin_post:
            # Session and CSRF header are checked above, the plugin checks read-only sessions.
            plugin_post(self, body if isinstance(body, dict) else {})
            return
        if local_run:
            self._local_run_post(path, body if isinstance(body, dict) else {})
            return
        if path == "/api/session/renew":
            self._renew_session()
            return
        # Where the tested site is on the map of the live view. The run names the site, so only tested ones can be set.
        if path == "/api/load/continue":
            if self._refuse_read_only():
                return
            try:
                job, engine = load_job(str(body.get("run") or "")), cloud_engine()
                if not job or not engine:
                    self._send(404, json.dumps({"error": "not_found"}))
                    return
                engine.go_on(job["uuid"], body.get("sources"))
            except loadlib.LoadError as exc:
                self._send(200, json.dumps({"status": "rejected", "reason": str(exc)}))
                return
            except Exception as exc:  # noqa: BLE001
                dlog("runs", "error", "load test could not go on", detail=type(exc).__name__)
                self._send(500, json.dumps({"error": "continue_failed"}))
                return
            self._send(200, json.dumps({"status": "queued"}))
            return
        if path == "/api/load/place":
            if self._refuse_read_only():
                return
            try:
                job = load_job(str(body.get("run") or ""))
                if not job:
                    self._send(404, json.dumps({"error": "not_found"}))
                    return
                if body.get("of") == "runner":
                    _runner_db(loadlib.save_runner_place, body.get("place"))
                else:
                    _runner_db(loadlib.save_place, runnerq.domain_of(job["target_url"]), body.get("place"))
            except loadlib.LoadError as exc:
                self._send(400, json.dumps({"error": str(exc)}))
                return
            except Exception as exc:  # noqa: BLE001
                dlog("data", "error", "place write failed", detail=str(exc)[:200])
                self._send(500, json.dumps({"error": "write_failed"}))
                return
            self._send(200, json.dumps({"status": "ok"}))
            return
        if path in RUNNER_PATHS:
            self._runner_post(path, body)
            return
        if path in SPEC_PATHS:
            self._spec_post(path, body)
            return
        if path == COMPARE_SAVE_PATH:
            self._compare_save(body if isinstance(body, dict) else {})
            return
        if path in IGNORE_PATHS:
            body = body if isinstance(body, dict) else {}
            if self._refuse_read_only():
                return
            if path == "/api/ignore/undo":
                self._ignore(ignorelib.remove, str(body.get("uuid") or ""))
            else:
                self._ignore(ignorelib.add, body.get("ids"), body.get("whole_site") is True, body.get("reason"), str(self._session_userid() or ""))
            return
        if path == RUN_DELETE_PATH:
            self._run_delete(body if isinstance(body, dict) else {})
            return
        if path in MONITOR_PATHS:
            self._monitor_post(path, body if isinstance(body, dict) else {})
            return
        if path in pagelib.POST_PATHS:
            self._pages_post(path, body if isinstance(body, dict) else {})
            return
        if path in pairlib.POST_PATHS:
            self._pairing_post(path, body if isinstance(body, dict) else {})
            return
        if path in noticelib.POST_PATHS:
            if self._refuse_read_only():
                return
            self._notice(NOTICES.post, path, body if isinstance(body, dict) else {}, self._session_userid() or "")
            return
        if path == TIMEZONE_PATH:
            self._timezone_post(body if isinstance(body, dict) else {})
            return
        if path in cloudlib.POST_PATHS:
            if managed():  # its plugin brings the engine
                self._send(404, json.dumps({"error": "not_found"}))
                return
            code, answer = ENGINE.change(path, body if isinstance(body, dict) else {})
            self._send(code, json.dumps(answer))
            return
        if path in WEEKLY_PATHS:
            self._weekly_post(path, body if isinstance(body, dict) else {})
            return
        if path in REGISTRATION_PATHS:
            self._registration_post(path, body if isinstance(body, dict) else {})
            return
        if path in AI_PATHS:
            self._ai_post(path, body if isinstance(body, dict) else {})
            return
        if path in CONFIG_PATHS:  # run settings + credential library
            self._config_post(path, body if isinstance(body, dict) else {})
            return
        # Per-page review annotation upsert: rich-text note (sanitised) + vector markup.
        if path == "/api/annotation":
            run = body.get("run")
            group = body.get("group")
            if not run or not group:
                self._send(400, json.dumps({"error": "run and group required"}))
                return
            note = sanitize_html(body.get("note_html") or "")
            markup = body.get("markup")
            markup = markup if isinstance(markup, list) else []
            res = self._execute([build_annotation_upsert(str(run), str(group), note, markup, self._session_userid())])
            if isinstance(res, dict) and res.get("error"):
                self._send(500, json.dumps(res))
                return
            self._send(200, json.dumps({"status": "ok"}))
            return
        scope = body.get("scope")
        ids = body.get("ids")
        reason = body.get("reason", "")
        if scope not in ("run", "finding", "screenshot", "compare") or not isinstance(ids, list) or not ids:
            self._send(400, json.dumps({"error": "bad request"}))
            return
        try:
            stmts = build_hide_query(scope, ids, hidden=(path == "/api/hide"), userid=self._session_userid(), reason=reason if isinstance(reason, str) else "")
        except (ValueError, TypeError):
            self._send(400, json.dumps({"error": "bad ids"}))
            return
        if scope == "run" and path == "/api/unhide":
            stmts.append(ignorelib.apply_query(ids))  # rules made while the run was hidden
        res = self._execute(stmts)
        if isinstance(res, dict) and res.get("error"):
            self._send(500, json.dumps(res))
            return
        self._send(200, json.dumps({"status": "ok", "affected": res}))

    def _select(self, sql, params):
        """Run a read query, return a list of dicts (datetime → str; JSONB → dict via psycopg2)."""
        try:
            conn = psycopg2.connect(**PG)
            conn.autocommit = True
            with conn.cursor() as cur:
                cur.execute(sql, params)
                cols = [c[0] for c in cur.description]
                rows = [dict(zip(cols, r)) for r in cur.fetchall()]
            conn.close()
            for r in rows:
                for k, v in list(r.items()):
                    if hasattr(v, "isoformat"):
                        r[k] = str(v)
            return rows
        except Exception as exc:  # noqa: BLE001
            dlog("data", "error", "select failed", detail=str(exc)[:200])
            return {"error": "db error"}  # the detail stays in the log

    # --- run settings + credential library ------------------------------------------------------

    def _client_ip(self):
        """The address our reverse proxy saw: the last hop it added, never what the client claims before it."""
        hops = [h.strip() for h in self.headers.get("X-Forwarded-For", "").split(",") if h.strip()]
        return hops[-1] if hops else self.client_address[0]

    def _public(self, method, path, query=""):
        """An address without a session (contract v3): size and rate here, the caller check in the plugin."""
        _REQ.handler = None  # a visitor's own login must not count on these routes
        fn = CORE_PUBLIC.get((method, path)) or PLUGINS.public_routes.get((method, path))
        if not fn:
            self.close_connection = True
            self._send(404, json.dumps({"error": "not found"}))
            return
        if not PUBLIC_LIMIT.allow((path, self._client_ip())):
            self.close_connection = True
            self._send(429, json.dumps({"error": "rate limited"}))
            return
        if CONTROL.closed(self, path):
            return
        if method == "GET":
            fn(self, parse_qs(query))
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            length = -1
        if not 0 <= length <= PUBLIC_MAX:
            self.close_connection = True
            self._send(413, json.dumps({"error": "too large"}))
            return
        fn(self, self.rfile.read(length))

    def _execute(self, stmts):
        """Run write statements in one transaction; return total affected rows, or {'error':…}."""
        try:
            conn = psycopg2.connect(**PG)
            try:
                total = 0
                with conn.cursor() as cur:
                    for sql, params in stmts:
                        cur.execute(sql, params)
                        if cur.rowcount and cur.rowcount > 0:
                            total += cur.rowcount
                conn.commit()
            finally:
                conn.close()
            return total
        except Exception as exc:  # noqa: BLE001
            dlog("data", "error", "execute failed", detail=str(exc)[:200])
            return {"error": "db error"}  # the detail stays in the log

    def log_message(self, *args):  # keep the target/token out of stderr logs.
        return


class _NoPlugins:
    """OS default until load_plugins() runs (tests import the module without main())."""

    edition = "os"
    log_sinks = ()
    routes = {}
    post_routes = {}
    cli = {}
    migrations = ()
    tables = {}
    ui = {}
    jobs = ()
    public_routes = {}
    access = None
    files = None
    run_data = ()
    login_providers = ()
    sign_in_option = None
    control = None
    has_engine = False
    notice_sources = ()
    pairing_features = ()
    pairing_consents = ()
    pairing_settings = {}
    context = {}

    @staticmethod
    def usable():
        return set()

    @staticmethod
    def monitor_kinds():
        return {}

    @staticmethod
    def runner_kinds(licensed=True):  # noqa: ARG004
        return {}

    @staticmethod
    def engine():
        return None

    @staticmethod
    def public():
        return {"edition": "os", "unlicensed": False, "features": [], "plugins": []}

    @staticmethod
    def limit(name, licensed=True):  # noqa: ARG004
        return dashplugins.LIMITS[name]

    @staticmethod
    def ai_template(_area, _lang):
        return ""


PLUGINS = _NoPlugins()
PLUGIN_RULES = {}  # (method, path) -> accesslib.Rule


def _db_path():
    """Make the shared db/ modules importable (image layout, then repo layout)."""
    here = os.path.dirname(os.path.abspath(__file__))
    for path in (here, os.path.join(here, "..", "db")):
        if os.path.exists(os.path.join(path, "dbmigrate.py")):
            if path not in sys.path:
                sys.path.insert(0, path)
            return


def run_migrations(retries=30):
    """Apply the shared numbered migrations (db/) before serving.

    Ingest runs the same set; an advisory lock in dbmigrate serialises the two services. A DB newer than
    this image aborts the start (MigrationError) instead of serving against an unknown schema.
    """
    _db_path()
    import dbmigrate  # noqa: E402 — resolved at start, not at import (tests stub the DB)

    last = None
    for _ in range(retries):
        try:
            conn = psycopg2.connect(connect_timeout=3, **PG)
            break
        except Exception as exc:  # noqa: BLE001 — Postgres may still be starting.
            last = exc
            time.sleep(2)
    else:
        raise last
    try:
        dbmigrate.migrate(conn, plugins=PLUGINS.migrations)
    finally:
        conn.close()


def bootstrap_local_admin():
    """Create (or rename) the local admin from the .env values; the password is used only on creation."""
    conn = psycopg2.connect(connect_timeout=3, **PG)
    try:
        return localauth.bootstrap_admin(conn, DASH_ADMIN_EMAIL, os.environ.get("DASH_ADMIN_PASSWORD", ""), rename=not managed())
    finally:
        conn.close()


def reset_admin_cli():
    """`python server.py reset-admin`: print a one-time password for the local admin (forced change)."""
    run_migrations()
    conn = psycopg2.connect(connect_timeout=3, **PG)
    try:
        res = localauth.reset_admin(conn, main_email())
    finally:
        conn.close()
    if not res:
        sys.exit("no local admin yet: set DASH_ADMIN_EMAIL and DASH_ADMIN_PASSWORD and restart")
    print(f"Local admin {res[0]}: one-time password {res[1]}")
    print("Change it at the next login. All sessions of this account have ended.")


CHECKS = configlib.Checks(lambda: psycopg2.connect(connect_timeout=3, **PG), DASH_CRED_KEY)
NOTICES = noticelib.Notices(
    lambda: psycopg2.connect(connect_timeout=3, **PG),
    lambda text: configlib.seal(DASH_CRED_KEY, text, b"notice.stop"),
    lambda blob: configlib.open_secret(DASH_CRED_KEY, blob, b"notice.stop"),
    dlog,
    noticemail.MailServer(
        lambda: psycopg2.connect(connect_timeout=3, **PG),
        lambda text: configlib.seal(DASH_CRED_KEY, text, b"smtp"),
        lambda blob: configlib.open_secret(DASH_CRED_KEY, blob, b"smtp"),
        checks=CHECKS,
    ),
    DASH_PUBLIC_URL,
    mailer=lambda: PLUGINS.context.get("notice_mailer"),
    sources=lambda: PLUGINS.notice_sources,
)

PAIRINGS = pairlib.Pairings(
    lambda: psycopg2.connect(connect_timeout=3, **PG),
    lambda text: configlib.seal(DASH_CRED_KEY, text, b"pairing.code"),
    lambda blob: configlib.open_secret(DASH_CRED_KEY, blob, b"pairing.code"),
    dlog,
    lambda: PLUGINS.pairing_features,
    lambda: PLUGINS.pairing_settings,
    start_for_website,
    prove_paired,
)
VERSIONS = versionlib.Versions(PAIRINGS, dlog)
CORE_PUBLIC = {**NOTICES.public_routes(), **PAIRINGS.public_routes(), **VERSIONS.public_routes()}


def load_plugins():
    """Load the Enterprise plugins; any problem stops the start."""
    global PLUGINS, CONTROL, PLUGIN_RULES
    _db_path()
    try:
        PLUGINS = dashplugins.load(
            "dashboard",
            reserved_cli=("reset-admin",),
            reserved_routes=CORE_POST_PATHS + ("/api/config", noticelib.SETTINGS_PATH),
            is_page=is_page_path,
            context={
                "pg": PG,
                "dirs": {"screenshots": SCREENSHOTS_DIR, "traces": TRACES_DIR},
                "version": DASHBOARD_VERSION,
                # Recorder plugin: ticket key, allowed hosts, test library.
                "runner_token": RUNNER_TOKEN,
                "verified_domains": lambda h: CONTROL.verified_domains(h),
                "spec_save_recorded": lambda h, spec, name: h._speclib(speclib.save_recorded, spec, created_by=h._session_userid(), name=name),
                "spec_save_load": lambda h, har, name: h._speclib(
                    speclib.save_recorded, har, kind=speclib.LOAD_KIND, created_by=h._session_userid(), name=name
                ),
                "spec_start": lambda h, spec_uuid: CONTROL.spec_start(h, spec_uuid),
                # Contract v10: for the control plugin and the engine.
                "engine": cloud_engine,
                "request_cookie": request_cookie,
                "session_ttl": SESSION_TTL,
                "session_cookie": lambda uid, read_only: (
                    "sqa_dash="
                    + sign_session(uid, int(time.time()) + SESSION_TTL, read_only)
                    + f"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={SESSION_TTL}"
                ),
                **engine_context(),
                "queue_run": queue_run,
                "run_states": LOCAL_RUN_STATES,
                "login_tokens": login_tokens,
                # Contract v18: the entered pages of a domain.
                "entered_pages": lambda domain: _speclib(pagelib.of_domain, domain),
                # Contract v24: the patterns of pages that no search on a domain follows.
                "excluded_pages": excluded_pages,
                "has_login_provider": lambda: bool(PLUGINS.login_providers),
                "setting_password": lambda target, kind: _speclib(configlib.setting_password, target, kind, DASH_CRED_KEY),
                "cred_login": lambda cur, label, domain="": configlib.cred_login(cur, label, DASH_CRED_KEY, domain),
                # AI evaluation of a saved comparison: provider, lock, secrets and storage stay in the core.
                # Contract v3: runs without a session and sealed secrets, bound to plugin and purpose.
                "start_unattended": start_unattended,
                "unattended_allow": unattended_allow,
                "seal": lambda purpose, text: configlib.seal(DASH_CRED_KEY, text, ("plugin|" + purpose).encode()),
                "unseal": lambda purpose, blob: configlib.open_secret(DASH_CRED_KEY, blob, ("plugin|" + purpose).encode()),
                "run_targets": lambda h: CONTROL.targets(h),
                "public_url": DASH_PUBLIC_URL,
                "domain_proof": lambda h, domain: CONTROL.domain_proof(h, domain),
                "check_domain": check_domain,
                # Contract v13: after a change to an account, so that it counts at once.
                "forget_account": forget_epoch,
                # Contract v20: the account that has every right, None without one.
                "main_account": lambda conn: localauth.main_account(conn, main_email()) if LOCAL_LOGIN else None,
                "connect_public": ailib.connect_public,
                # Contract v15: sign in through a provider.
                "local_sign_in": lambda h, account_id: h._local_sign_in(account_id),
                "login_page": lambda h, code, message: h._send_login_page(code, message=message),
                "account_seen": lambda account_id: _SEEN.get(account_id, 0),
                # The proof key of the account, delivered with a license.
                "set_account_proof_key": lambda key: _runner_db(runnerq.set_account_proof_key, key),
                "ai_compare": lambda h, compare_uuid, evaluate: h._ai_compare(compare_uuid, evaluate),
                # Contract v6: AI tips, follow-up questions and task lists of a plugin.
                "ai_answer": lambda h, what, answer, job="": h._ai_answer(what, answer, job),
                # Contract v12: the paired Moodles and their versions.
                "pairings": PAIRINGS,
                "site_versions": lambda domain: next(iter(VERSIONS.sites(int(time.time()), domain)), None),
                # Tables of all plugins for the export (contract v2); complete once every plugin is loaded.
                "kind_runner_ready": kind_runner_ready,  # contract v17
                "deleted_runs": lambda uuids: _runner_db(rundelete.deleted_among, uuids),  # contract v22
                "plugin_tables": lambda: PLUGINS.tables,
                "files": lambda: PLUGINS.files,
            },
        )
        PLUGIN_RULES = accesslib.plugin_rules(PLUGINS.needs)
        for name, obj in PLUGINS.runner_kinds(licensed=False).items():
            accesslib.add_kind(name, obj.area)
    except (dashplugins.PluginError, ValueError) as exc:
        sys.exit(f"plugin error: {exc}")
    CONTROL = control_with(PLUGINS.control) if managed() else Control()


def main(argv):
    load_plugins()
    if argv[1:] == ["reset-admin"]:
        reset_admin_cli()
        return
    if argv[1:] and argv[1] in PLUGINS.cli:
        PLUGINS.cli[argv[1]](argv[2:])
        return
    if argv[1:]:
        sys.exit("usage: server.py [reset-admin" + "".join(f" | {c} …" for c in sorted(PLUGINS.cli)) + "]")
    problem = config_problem()
    if problem:
        sys.exit(f"config error: {problem}")
    run_migrations()
    if not DASH_CRED_KEY:
        print("warning: DASH_CRED_KEY missing or not 64 hex chars; test passwords cannot be saved", flush=True)
    if LOCAL_LOGIN:
        try:
            print(f"local admin: {bootstrap_local_admin()}", flush=True)
        except ValueError as exc:
            sys.exit(f"config error: {exc}")
    if not managed() and RUNNER_TOKEN:
        start_runner_api()
    if cloud_engine() or PLUGINS.has_engine:
        start_engine_poller()
    if PLUGINS.jobs:
        unattended.JobRunner(PLUGINS.jobs, lambda: psycopg2.connect(connect_timeout=3, **PG), dlog).start()
    if DASH_REGISTER_URL:
        jobs = [{"name": "core.registration", "every_s": 60, "fn": registration_job}]
        unattended.JobRunner(jobs, lambda: psycopg2.connect(connect_timeout=3, **PG), dlog).start()
    monitorlib.Monitor(lambda: psycopg2.connect(connect_timeout=3, **PG), lambda *a: PLUGINS.limit(*a), managed(), dlog, monitor_kinds).start()
    unattended.JobRunner([{"name": "core.notices", "every_s": 60, "fn": NOTICES.look}], lambda: psycopg2.connect(connect_timeout=3, **PG), dlog).start()
    unattended.JobRunner([{"name": "core.versions", "every_s": 60, "fn": VERSIONS.look}], lambda: psycopg2.connect(connect_timeout=3, **PG), dlog).start()
    unattended.JobRunner(
        [{"name": "core.weekly", "every_s": weeklylib.EVERY_S, "fn": weekly_job}], lambda: psycopg2.connect(connect_timeout=3, **PG), dlog
    ).start()
    DashboardServer(("0.0.0.0", 8090), Handler).serve_forever()


if __name__ == "__main__":
    main(sys.argv)
