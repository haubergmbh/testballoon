"""Local dashboard accounts.

The first admin is created from DASH_ADMIN_EMAIL + DASH_ADMIN_PASSWORD on first start. The
password must be changed at first login; afterwards only the Argon2id hash in the DB counts. Failed logins lock
the account with an exponential back-off. A forgotten password is reset on the host:
`docker compose exec dashboard python server.py reset-admin`.

DB functions take an open psycopg2 connection. argon2-cffi is imported lazily so modules that never hash
(the stdlib-only test stubs) can import this file without it.
"""

import base64
import contextlib
import html
import os
import secrets
import threading

import langpack

MIN_LEN = 12
MAX_LEN = 256  # caps Argon2 work per request
LOCK_AFTER = 5  # failures before the first lock
LOCK_BASE = 60  # seconds; doubles per further failure
LOCK_MAX = 900
LOCAL_PREFIX = "local:"
PWC_PREFIX = "pwc:"

HASH_SLOTS = 2  # each Argon2 run takes 64 MiB: cap concurrent runs so a login flood cannot exhaust memory
SLOT_WAIT = 15

_hasher = None
_dummy = None
_slots = threading.BoundedSemaphore(HASH_SLOTS)


class Busy(Exception):
    """All hash slots stayed taken for SLOT_WAIT seconds."""


@contextlib.contextmanager
def _slot():
    if not _slots.acquire(timeout=SLOT_WAIT):
        raise Busy()
    try:
        yield
    finally:
        _slots.release()


def _ph():
    global _hasher, _dummy
    if _hasher is None:
        from argon2 import PasswordHasher  # RFC 9106 low-memory profile: argon2id, t=3, m=64 MiB, p=4

        _hasher = PasswordHasher()
        _dummy = _hasher.hash(secrets.token_urlsafe(16))
    return _hasher


def hash_password(password):
    ph = _ph()
    with _slot():
        return ph.hash(password)


def verify_password(stored, password):
    """True iff password matches the stored Argon2id hash. Any malformed hash counts as a mismatch."""
    from argon2.exceptions import Argon2Error, InvalidHashError

    ph = _ph()
    with _slot():
        try:
            return ph.verify(stored, password)
        except (Argon2Error, InvalidHashError):
            return False


def burn_dummy(password):
    """Spend one verify on a throwaway hash so an unknown e-mail costs as much time as a known one."""
    _ph()
    verify_password(_dummy, password)


def normalize_email(email):
    return str(email or "").strip().lower()


def password_problem(new, email, current=""):
    """None if the new password is acceptable, else a short reason code."""
    if len(new) < MIN_LEN:
        return "too_short"
    if len(new) > MAX_LEN:
        return "too_long"
    if normalize_email(new) == normalize_email(email):
        return "equals_email"
    if current and new == current:
        return "unchanged"
    return None


def lock_seconds(failed_count):
    """Lock duration after `failed_count` consecutive failures: 0 below LOCK_AFTER, then 60 s doubling to 15 min."""
    if failed_count < LOCK_AFTER:
        return 0
    return min(LOCK_MAX, LOCK_BASE * 2 ** (failed_count - LOCK_AFTER))


def generate_password():
    return secrets.token_urlsafe(18)


def session_uid(account_id, epoch):
    """Session identity of a local account. The epoch invalidates older sessions after a password change."""
    return f"{LOCAL_PREFIX}{int(account_id)}:{int(epoch)}"


def pwc_uid(account_id, epoch):
    """Identity in the short-lived cookie that only allows the forced password change."""
    return f"{PWC_PREFIX}{int(account_id)}:{int(epoch)}"


def parse_uid(uid, prefix):
    """(account_id, epoch) from a session_uid/pwc_uid with the given prefix, else None."""
    if not isinstance(uid, str) or not uid.startswith(prefix):
        return None
    parts = uid[len(prefix) :].split(":")
    if len(parts) != 2 or not all(p.isdigit() for p in parts):
        return None
    return int(parts[0]), int(parts[1])


# --- DB layer --------------------------------------------------------------------------------------------

_COLS = "id, email, pw_hash, must_change, session_epoch, failed_count"


def _row(cur):
    r = cur.fetchone()
    if not r:
        return None
    return dict(zip(("id", "email", "pw_hash", "must_change", "session_epoch", "failed_count"), r))


def bootstrap_admin(conn, email, password, rename=True):
    """Make sure the local admin exists. Returns 'created', 'exists' or 'email_updated'.

    The .env password is used only when the account is created. A changed DASH_ADMIN_EMAIL renames the single
    admin and keeps its password; without `rename` the other accounts are not touched and it gets its own.
    Raises ValueError when the first start has no usable password.
    """
    email = normalize_email(email)
    with conn:
        with conn.cursor() as cur:
            cur.execute("LOCK TABLE dash_local_account IN EXCLUSIVE MODE")
            cur.execute("SELECT id, email FROM dash_local_account ORDER BY id")
            rows = cur.fetchall()
            if any(r[1] == email for r in rows):
                return "exists"
            if rows and rename:
                cur.execute("UPDATE dash_local_account SET email = %s, updated_at = now() WHERE id = %s", [email, rows[0][0]])
                return "email_updated"
            problem = password_problem(password or "", email)
            if problem:
                raise ValueError(f"DASH_ADMIN_PASSWORD not usable for the first start ({problem})")
            cur.execute("INSERT INTO dash_local_account (email, pw_hash, must_change) VALUES (%s, %s, TRUE)", [email, hash_password(password)])
            return "created"


def attempt_login(conn, email, password):
    """Check a login. Returns (status, account) with status ok | must_change | locked | invalid.

    Unknown e-mail and wrong password look the same. A locked account is not verified at all, so the lock
    cannot be extended or probed by further guesses.
    """
    email = normalize_email(email)
    if not email or not password or len(password) > MAX_LEN:
        burn_dummy("x")
        return "invalid", None
    with conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT {_COLS}, COALESCE(locked_until > now(), FALSE) FROM dash_local_account WHERE email = %s FOR UPDATE", [email])
            r = cur.fetchone()
            if not r:
                burn_dummy(password)
                return "invalid", None
            acct = dict(zip(("id", "email", "pw_hash", "must_change", "session_epoch", "failed_count"), r[:6]))
            if r[6]:
                return "locked", None
            if not verify_password(acct["pw_hash"], password):
                failed = acct["failed_count"] + 1
                lock = lock_seconds(failed)
                cur.execute(
                    "UPDATE dash_local_account SET failed_count = %s, locked_until = CASE WHEN %s > 0 "
                    "THEN now() + make_interval(secs => %s) ELSE NULL END, updated_at = now() WHERE id = %s",
                    [failed, lock, lock, acct["id"]],
                )
                return ("locked" if lock else "invalid"), None
            new_hash = hash_password(password) if _ph().check_needs_rehash(acct["pw_hash"]) else acct["pw_hash"]
            cur.execute(
                "UPDATE dash_local_account SET failed_count = 0, locked_until = NULL, last_login_at = now(), pw_hash = %s, updated_at = now() WHERE id = %s",
                [new_hash, acct["id"]],
            )
            return ("must_change" if acct["must_change"] else "ok"), acct


def change_password(conn, account_id, epoch, current, new):
    """Change the password of a local account. Returns (problem, new_epoch); problem None on success.

    Requires the current password and the epoch of the caller's session. Success clears must_change and bumps
    the epoch, which ends every other session of this account.
    """
    with conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT {_COLS} FROM dash_local_account WHERE id = %s FOR UPDATE", [account_id])
            acct = _row(cur)
            if not acct or acct["session_epoch"] != epoch:
                return "session", None
            if len(current) > MAX_LEN or not verify_password(acct["pw_hash"], current):
                return "wrong_current", None
            problem = password_problem(new, acct["email"], current)
            if problem:
                return problem, None
            cur.execute(
                "UPDATE dash_local_account SET pw_hash = %s, must_change = FALSE, "
                "session_epoch = session_epoch + 1, updated_at = now() WHERE id = %s "
                "RETURNING session_epoch",
                [hash_password(new), account_id],
            )
            return None, cur.fetchone()[0]


def reset_admin(conn, email=None):
    """CLI reset: new one-time password with forced change, lock cleared, all sessions ended.

    Returns (email, password), or None when no local admin exists yet. `email` as in main_account().
    """
    password = generate_password()
    ident = main_account(conn, email)
    with conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE dash_local_account SET pw_hash = %s, must_change = TRUE, failed_count = 0, "
                "locked_until = NULL, session_epoch = session_epoch + 1, updated_at = now() "
                "WHERE id = %s RETURNING email",
                [hash_password(password), ident],
            )
            r = cur.fetchone()
    return (r[0], password) if r else None


def main_account(conn, email=None):
    """Id of the account that always has every right: the first one, or with `email` the one with this address. None = there is none."""
    with conn.cursor() as cur:
        if email is None:
            cur.execute("SELECT min(id) FROM dash_local_account")
        else:
            cur.execute("SELECT id FROM dash_local_account WHERE email = %s", [normalize_email(email)])
        row = cur.fetchone()
    return row[0] if row else None


def current_epoch(conn, account_id):
    """The session epoch of an account, None if it no longer exists."""
    with conn.cursor() as cur:
        cur.execute("SELECT session_epoch FROM dash_local_account WHERE id = %s", [account_id])
        row = cur.fetchone()
    return row[0] if row else None


def account_email(conn, account_id):
    with conn.cursor() as cur:
        cur.execute("SELECT email FROM dash_local_account WHERE id = %s", [account_id])
        r = cur.fetchone()
    return r[0] if r else ""


# --- Pages (server-rendered, texts login.* of the language pack) ---------------------------------------------------------------


def _brand(name):
    """A logo file: beside this module in the image, in the frontend of the repository."""
    here = os.path.dirname(os.path.abspath(__file__))
    folder = next(d for d in (os.path.join(here, "brand"), os.path.join(here, "frontend", "brand")) if os.path.isdir(d))
    with open(os.path.join(folder, name), encoding="utf-8") as f:
        return f.read()


LOGO = _brand("logo-slogan.svg").replace("<svg ", '<svg role="img" ', 1)
ICON = base64.b64encode(_brand("tb-logo.svg").encode()).decode()

_PAGE = """<!doctype html>
<html lang="{lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · TestBalloon</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,{icon}">
<style>
  :root{{--tb-paper:#f6f2eb;--tb-surface:#fffdf9;--tb-ink:#24221e;--tb-muted:#686158;--tb-line:#ded7cc;--tb-field:#8a8073;
        --tb-primary:#71513e;--tb-danger:#9b2c2c;--tb-danger-bg:#fbeaea;--tb-on-primary:#fff;color-scheme:light dark}}
  @media (prefers-color-scheme:dark){{
    :root{{--tb-paper:#1a1815;--tb-surface:#25221e;--tb-ink:#f1ebe1;--tb-muted:#b8aea1;--tb-line:#443e37;--tb-field:#94897b;
          --tb-primary:#d9b08c;--tb-danger:#f3b39d;--tb-danger-bg:#4a2a20;--tb-on-primary:#24180f}}
    input{{background:var(--tb-paper);color:var(--tb-ink)}}
    .brand [fill="#71513e"]{{fill:#c9a58c}}
    .brand :is([fill="#24221e"],[fill="#4a4a4a"]){{fill:#efe0c4}}
  }}
  @media (prefers-contrast:more){{:root{{--tb-paper:#fff;--tb-surface:#fff;--tb-ink:#000;--tb-muted:#3b362f;--tb-line:#6b6258;--tb-field:#3b362f;--tb-primary:#4d3323}}}}
  @media (prefers-contrast:more){{ @media (prefers-color-scheme:dark){{
    :root{{--tb-paper:#000;--tb-surface:#0c0b0a;--tb-ink:#fff;--tb-muted:#ddd5ca;--tb-line:#9a9083;--tb-field:#ddd5ca;--tb-primary:#f0cda9;--tb-on-primary:#000}}
  }} }}
  *{{box-sizing:border-box}}
  body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1.5rem;
       font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
       background:var(--tb-paper);color:var(--tb-ink)}}
  main{{max-width:26rem;width:100%;background:var(--tb-surface);border:1px solid var(--tb-line);
       border-radius:.75rem;padding:2rem 1.5rem;box-shadow:0 8px 24px rgba(36,34,30,.06)}}
  .brand svg{{display:block;max-width:100%;height:4.5rem;margin:0 auto 1rem}}
  h1{{font-size:1.3rem;margin:0 0 1rem;text-align:center}}
  p{{color:var(--tb-muted);margin:0 0 1rem}}
  label{{display:block;font-size:.9rem;margin:.75rem 0 .25rem}}
  input{{width:100%;padding:.6rem .7rem;font-size:1rem;border:1px solid var(--tb-field);border-radius:.4rem}}
  button{{width:100%;margin-top:1.25rem;padding:.7rem;font-size:1rem;border:0;border-radius:.4rem;
         background:var(--tb-primary);color:var(--tb-on-primary);cursor:pointer}}
  .err{{color:var(--tb-danger);background:var(--tb-danger-bg);border-radius:.4rem;padding:.6rem .7rem;margin-bottom:.5rem}}
  .hint{{font-size:.85rem;color:var(--tb-muted)}}
  a.btn{{display:block;margin-top:1.25rem;padding:.7rem;border-radius:.4rem;background:var(--tb-primary);
        color:var(--tb-on-primary);text-align:center;text-decoration:none}}
  .alt{{text-align:center;margin:1rem 0 0;font-size:.9rem}}
  .alt a{{color:var(--tb-primary)}}
  .langs{{text-align:center;margin-top:1rem;font-size:.85rem}}
  .langs a{{color:var(--tb-muted);padding:0 .2rem}}
</style></head>
<body><main>
<div class="brand">{logo}</div>
<h1>{title}</h1>
{body}
<div class="langs">{langs}</div>
</main></body></html>
"""


def in_appearance(page, look):
    """The page in the appearance chosen in the dashboard. look: its cookie sqa_look (theme.js), "dark.high" for example; anything
    unknown keeps the choice of the system. The colours stand in media queries, a choice turns these on or off."""
    theme, _, contrast = (look or "").partition(".")
    head, end, body = page.partition("</style>")
    if theme in ("light", "dark"):
        head = head.replace("(prefers-color-scheme:dark)", "all" if theme == "dark" else "not all").replace("color-scheme:light dark", "color-scheme:" + theme)
    if contrast in ("high", "normal"):
        head = head.replace("(prefers-contrast:more)", "all" if contrast == "high" else "not all")
    return head + end + body


def _texts(lang):
    """The texts login.*, escaped for the page."""
    return lambda key, **values: html.escape(langpack.text(lang, "login." + key, **values))


def _page(lang, title, body, path, keep):
    def current(code):
        return ' aria-current="true"' if code == lang else ""

    langs = " · ".join(f'<a href="{path}?{keep}lang={code}" lang="{code}"{current(code)}>{code.upper()}</a>' for code in langpack.LANGS)
    return _PAGE.format(lang=lang, title=title, body=body, langs=langs, logo=LOGO, icon=ICON)


def _way(t, way):
    label = t("with", name=way["name"]) if way["name"] else t("submit_login")
    return f'<a class="btn" href="{html.escape(way["path"])}">{label}</a>'


def render_login(lang, csrf, error="", email="", option=None, message=None, outside=None):
    """option: another way to sign in, {"name", "path"}. outside: a sign-in outside of the dashboard, {"name", "path"}. message: a text of a plugin per language instead of an own error."""
    t = _texts(lang)
    text = html.escape(message.get(lang) or message["en"]) if message else t("err." + error) if error else ""
    err = f'<div class="err" role="alert">{text}</div>' if text else ""
    ways = [way for way in (outside, option) if way]
    other = "".join(_way(t, way) for way in ways)
    other += f'<p class="alt">{t("or")}</p>' if ways else ""
    body = (
        f'{err}{other}<form method="post" action="/login">'
        f'<input type="hidden" name="csrf" value="{html.escape(csrf)}">'
        f'<label for="email">{t("email")}</label>'
        f'<input id="email" name="email" type="email" autocomplete="username" required '
        f'value="{html.escape(email)}">'
        f'<label for="password">{t("password")}</label>'
        f'<input id="password" name="password" type="password" autocomplete="current-password" required>'
        f'<button type="submit">{t("submit_login")}</button></form>'
    )
    return _page(lang, t("login_title"), body, path="/login", keep="expired=1&amp;" if error == "session" else "")


def render_expired(lang, csrf, outside, local):  # noqa: ARG001 — same signature as the form pages
    """The session expired. Sign in again outside of the dashboard, or locally where that is possible."""
    t = _texts(lang)
    body = f'<div class="err" role="alert">{t("err.session")}</div>'
    if outside:
        body += _way(t, outside)
    if local:
        body += f'<p class="alt"><a href="login?lang={lang}">{t("local")}</a></p>'
    return _page(lang, t("login_title"), body, path="/login", keep="expired=1&amp;")


def render_password(lang, csrf, error="", forced=False):
    t = _texts(lang)
    err = f'<div class="err" role="alert">{t("err." + error)}</div>' if error else ""
    intro = f"<p>{t('pw_intro')}</p>" if forced else ""
    body = (
        f'{intro}{err}<form method="post" action="password">'
        f'<input type="hidden" name="csrf" value="{html.escape(csrf)}">'
        f'<label for="current">{t("current")}</label>'
        f'<input id="current" name="current" type="password" autocomplete="current-password" required>'
        f'<label for="new">{t("new")}</label>'
        f'<input id="new" name="new" type="password" autocomplete="new-password" minlength="{MIN_LEN}" aria-describedby="hint" required>'
        f'<div id="hint" class="hint">{t("hint")}</div>'
        f'<label for="confirm">{t("confirm")}</label>'
        f'<input id="confirm" name="confirm" type="password" autocomplete="new-password" required>'
        f'<button type="submit">{t("submit_pw")}</button></form>'
    )
    return _page(lang, t("pw_title"), body, path="/password", keep="")
