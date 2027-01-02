"""Pairing with the user's Moodle or WordPress: the TestBalloon plugin there proves that it holds the pairing code.

The website always calls us. A code of 160 bits is the shared secret; it is shown once and never travels again. The core uses
the pairing for the proof of the domain, the versions (versionlib), runs after an update of Moodle or WordPress and the settings
of the website; plugins add more through api.pairing_feature and api.pairing_setting.
"""

import hashlib
import hmac
import json
import re
import secrets
import time
from urllib.parse import urlsplit

NEW_S = 3600  # a pairing counts as new for this long
NONCE_S = 600
CLOCK_S = 300  # how far a signed request may be off
LIST_PATH = "/api/pairing"
POST_PATHS = ("/api/pairing/create", "/api/pairing/remove", "/api/pairing/settings")
PUBLIC = "/api/public/companion/"  # fixed: installed plugins call it
APPS = ("moodle", "wordpress")
SETTINGS = {"versions": (False, True), "run_on_update": (False, True)}  # name -> allowed values, the first is the default
TEST_ROLES = ("student", "trainer")  # accounts the plugin creates
EVENT_KEEP_DAYS = 30
MAX_URLS = 500
# What started a run, and whether that needs the feature "trigger" of a plugin.
ORIGINS = {
    "app_update": ("event:app_update", False),
    "plugin_update": ("event:plugin_update", True),
    "scheduled": ("scheduled", True),
    "manual": ("manual", True),
}
_EVENT_RE = re.compile(r"[A-Za-z0-9_-]{1,128}")
_PLUGIN_RE = re.compile(r"[0-9A-Za-z.+-]{1,32}")


class Refused(Exception):
    """A request that is answered with (code, error)."""

    def __init__(self, code=403, error="rejected"):
        super().__init__(error)
        self.code, self.error = code, error


def pairing_id(code):
    return hashlib.sha256(code.encode()).hexdigest()


def mac(key, message):
    return hmac.new(key.encode(), message, hashlib.sha256).hexdigest()


def signature(code, label, message):
    """What the plugin puts into X-TB-Signature: HMAC with a subkey of the code, one label per purpose."""
    return "sha256=" + mac(mac(code, label.encode()), message)


def equal(a, b):
    return hmac.compare_digest(a.encode(), b.encode())


def parse(raw):
    try:
        data = json.loads(raw)
    except ValueError:
        data = None
    if not isinstance(data, dict):
        raise Refused(400, "bad request")
    return data


def fresh(ts):
    if type(ts) is not int or abs(time.time() - ts) > CLOCK_S:
        raise Refused(400, "stale")


def filter_urls(urls, domain):
    """Page URLs on the paired host only, without duplicates and capped. The runner splits on commas and whitespace."""
    out = {}
    for url in urls if isinstance(urls, list) else []:
        if not isinstance(url, str) or len(url) > 2000 or re.search(r"[\s\\\x00-\x1f\x7f]", url):
            continue
        url = url.replace(",", "%2C")
        try:
            parts = urlsplit(url)
            ok = parts.scheme in ("http", "https") and "@" not in parts.netloc and parts.port in (None, 80, 443) and (parts.hostname or "") == domain
        except ValueError:
            ok = False
        if ok:
            out[url] = True
        if len(out) >= MAX_URLS:
            break
    return list(out)


def allowed(value, values):
    """Whether it is one of the values, of the same type: True is not 1."""
    return any(type(value) is type(v) and value == v for v in values)


def public(fn):
    """A public address as the core calls it: fn(handler, query or raw bytes) returns the answer or raises Refused."""

    def handle(h, given):
        try:
            code, out = 200, fn(h, given)
        except Refused as exc:
            code, out = exc.code, {"error": exc.error}
        h._send(code, json.dumps(out), "application/json", {"Cache-Control": "no-store"})

    return handle


class Pairings:
    """connect() -> database, seal/unseal(text) with the key of this dashboard, features() -> what a paired Moodle may use,
    settings() -> {name: allowed values} of the plugins, start(pairing, origin, urls, prefix, most) -> started runs,
    paired(domain) after the first contact of a new pairing: from then on the website serves the domain proof."""

    def __init__(self, connect, seal, unseal, dlog, features=lambda: (), settings=dict, start=lambda *_: [], paired=lambda _domain: None):
        self._connect, self._seal, self._unseal, self._dlog, self._features = connect, seal, unseal, dlog, features
        self._settings, self._start, self._paired = settings, start, paired

    def db(self, sql, params=()):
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

    def _find(self, column, value, confirmed=True):
        """The pairing with its opened code, or None. `column` is a constant from this file."""
        if not isinstance(value, str) or not value:
            return None
        rows = self.db(f"SELECT * FROM site_pairing WHERE {column} = %s" + (" AND confirmed_at IS NOT NULL" if confirmed else ""), (value,))
        code = self._unseal(rows[0]["code_sealed"]) if rows else None
        return {**rows[0], "code": code} if code else None

    def of_domain(self, domain):
        """The confirmed pairing of a domain, None without one."""
        return self._find("domain", domain)

    def signed(self, h, raw, label):
        """(pairing, body) of a signed and current POST."""
        data = parse(raw)
        pairing = self._find("pid", data.get("pid"))
        if not pairing or not equal(signature(pairing["code"], label, raw), h.headers.get("X-TB-Signature") or ""):
            raise Refused()
        fresh(data.get("ts"))
        return pairing, data

    def signed_query(self, h, query, label):
        """The pairing of a signed and current GET with pid and ts."""
        pid, ts = ((query.get(k) or [""])[0] for k in ("pid", "ts"))
        pairing = self._find("pid", pid)
        if not pairing or not equal(signature(pairing["code"], label, f"{pid}.{ts}".encode()), h.headers.get("X-TB-Signature") or ""):
            raise Refused()
        fresh(int(ts) if re.fullmatch(r"[0-9]{1,12}", ts) else None)
        return pairing

    def features(self):
        return sorted({"versions", "updates", *self._features()})

    def choices(self):
        """{name: allowed values} of every setting that exists in this edition."""
        return {**SETTINGS, **self._settings()}

    def _effective(self, stored):
        return {name: stored[name] if allowed(stored.get(name), values) else values[0] for name, values in self.choices().items()}

    # --- called by the website ---

    def nonce(self, _h, query):
        value = secrets.token_hex(24)
        if not self.db(
            "UPDATE site_pairing SET nonce = %s, nonce_expires = now() + make_interval(secs => %s) WHERE pid = %s",
            (value, NONCE_S, (query.get("pid") or [""])[0]),
        ):
            raise Refused(404)
        return {"nonce": value}

    def confirm(self, _h, raw):
        data = parse(raw)
        pairing = self._find("pid", data.get("pid"), confirmed=False)
        sent, proof, wwwroot = (data.get(k) if isinstance(data.get(k), str) else "" for k in ("nonce", "proof", "wwwroot"))
        if not pairing or not sent or not equal(mac(pairing["code"], sent.encode()), proof):
            raise Refused()
        app = data.get("app", APPS[0])  # the Moodle plugin does not name it
        if app not in APPS:
            raise Refused(400, "bad request")
        try:
            parts = urlsplit(wwwroot)
            same = parts.scheme == "https" and (parts.hostname or "") == pairing["domain"] and "@" not in parts.netloc and parts.port in (None, 443)
        except ValueError:
            same = False
        if not same:
            raise Refused(403, "wrong domain")
        # The nonce is used up with the confirmation, so a recorded request cannot confirm again.
        if not self.db(
            "UPDATE site_pairing SET confirmed_at = now(), app = %s, wwwroot = %s, nonce = '', nonce_expires = NULL "
            "WHERE pid = %s AND nonce = %s AND nonce_expires > now()",
            (app, f"https://{pairing['domain']}{parts.path.rstrip('/')}"[:255], pairing["pid"], sent),
        ):
            raise Refused()
        self._dlog("runs", "info", "website paired", pairing=pairing["id"], app=app)
        return {"confirmed": True, "proof": pairing["proof"], "features": self.features()}

    def sync(self, h, raw):
        """The settings for the website. The answer is signed and names the request, so it cannot be used a second time."""
        try:
            pairing, data = self.signed(h, raw, "tb-sync-v1")
            rev, plugin = data.get("rev"), data.get("plugin")
            if type(rev) is not int or not 0 <= rev < 2**31 or not isinstance(plugin, str) or not _PLUGIN_RE.fullmatch(plugin):
                raise Refused(400, "bad request")
        except Refused as exc:
            h._send(exc.code, json.dumps({"error": exc.error}), "application/json", {"Cache-Control": "no-store"})
            return
        # An older pairing brings with its first request what was set on the website before, so nobody loses a setting with the update
        # of the plugin. A new one starts with everything off: old switches of the website must not start runs here.
        current = data.get("current") if rev == 0 and isinstance(data.get("current"), dict) else {}
        first = {name: current[name] for name, values in self.choices().items() if allowed(current.get(name), values)}
        accounts = data.get("accounts")
        accounts = [r for r in TEST_ROLES if r in accounts] if isinstance(accounts, list) else None
        row = self.db(
            "UPDATE site_pairing SET settings = CASE WHEN settings_rev = 0 AND confirmed_at < now() - make_interval(secs => %s) "
            "THEN %s::jsonb ELSE settings END, "
            "settings_rev = greatest(settings_rev, 1), applied_rev = %s, plugin_version = %s, accounts = %s, synced_at = now() WHERE pid = %s "
            "RETURNING settings, settings_rev",
            (NEW_S, json.dumps(first), rev, plugin, None if accounts is None else json.dumps(accounts), pairing["pid"]),
        )
        if not row:  # removed meanwhile
            h._send(403, json.dumps({"error": "rejected"}), "application/json", {"Cache-Control": "no-store"})
            return
        body = json.dumps(
            {
                "v": 1,
                "re": hashlib.sha256(h.headers["X-TB-Signature"].encode()).hexdigest(),
                "rev": row[0]["settings_rev"],
                "features": self.features(),
                "settings": self._effective(row[0]["settings"]),
            }
        ).encode()
        h._send(200, body, "application/json", {"Cache-Control": "no-store", "X-TB-Signature": signature(pairing["code"], "tb-sync-answer-v1", body)})
        if rev == 0:
            self._paired(pairing["domain"])

    def trigger(self, h, raw):
        """Start runs after an update; the reasons beyond an update of Moodle or WordPress itself need a plugin."""
        pairing, data = self.signed(h, raw, "tb-trigger-v1")
        event, reported, reason = data.get("event_id"), data.get("seed_urls") or [], data.get("reason")
        if not isinstance(event, str) or not _EVENT_RE.fullmatch(event):
            raise Refused(400, "bad request")
        origin, extra = ORIGINS.get(reason, ("webhook", True)) if isinstance(reason, str) else ("webhook", True)
        if extra and "trigger" not in self._features():
            raise Refused(403, "not available")
        urls = filter_urls(reported, pairing["domain"])
        if reported and not urls:
            raise Refused(400, "bad request")  # only foreign pages: never test something else instead
        prefix, most = (filter_urls([data.get("scope_prefix")], pairing["domain"]) or [""])[0], data.get("max_urls")
        self.db("DELETE FROM site_event WHERE created_at < now() - make_interval(days => %s)", (EVENT_KEEP_DAYS,))
        if not self.db("INSERT INTO site_event (pairing_id, event_id) VALUES (%s, %s) ON CONFLICT DO NOTHING", (pairing["id"], event)):
            return {"accepted": True, "duplicate": True}
        try:
            runs = self._start(pairing, origin, urls, prefix if urls else "", max(0, min(MAX_URLS, most)) if type(most) is int else 0)
        except Exception as exc:  # noqa: BLE001 — the website may ask again with the same event
            self._dlog("runs", "error", "start for a paired website failed", pairing=pairing["id"], error=exc.__class__.__name__)
            runs = []
        if not runs:
            self.db("DELETE FROM site_event WHERE pairing_id = %s AND event_id = %s", (pairing["id"], event))
        return {"accepted": bool(runs)}

    def public_routes(self):
        return {
            ("GET", PUBLIC + "nonce"): public(self.nonce),
            ("POST", PUBLIC + "confirm"): public(self.confirm),
            ("POST", PUBLIC + "sync"): self.sync,
            ("POST", PUBLIC + "trigger"): public(self.trigger),
        }

    # --- settings ---

    def listing(self):
        """The pairings; settings is None while the plugin there is too old to take them."""
        rows = self.db(
            "SELECT domain, app, extract(epoch FROM confirmed_at)::bigint AS since, extract(epoch FROM synced_at)::bigint AS synced, "
            "settings, settings_rev = applied_rev AS applied FROM site_pairing ORDER BY domain"
        )
        return [{**r, "settings": self._effective(r["settings"]) if r["synced"] else None} for r in rows]

    def change(self, domain, name, value):
        """Set one setting; '' or a reason. The website fetches it with its next request."""
        values = self.choices().get(name) if isinstance(name, str) else None
        if values is None or not allowed(value, values):
            return "invalid_setting"
        return (
            ""
            if self.db(
                "UPDATE site_pairing SET settings = settings || %s::jsonb, settings_rev = settings_rev + 1 WHERE domain = %s AND synced_at IS NOT NULL",
                (json.dumps({name: value}), domain),
            )
            else "not_synced"
        )

    def create(self, domain, target_uuid, proof, user):
        """A new code for a domain; an earlier one stops working."""
        code = secrets.token_hex(20)
        sealed = self._seal(code)
        conn = self._connect()
        try:
            with conn, conn.cursor() as cur:
                cur.execute("DELETE FROM site_pairing WHERE domain = %s", (domain,))
                cur.execute(
                    "INSERT INTO site_pairing (domain, target_uuid, pid, code_sealed, proof, created_by) VALUES (%s, %s, %s, %s, %s, %s)",
                    (domain, target_uuid, pairing_id(code), sealed, proof, str(user)[:64]),
                )
        finally:
            conn.close()
        self._dlog("runs", "info", "pairing code created")
        return code

    def remove(self, domain):
        """(removed, one is left)"""
        n = self.db("DELETE FROM site_pairing WHERE domain = %s", (domain,))
        return bool(n), bool(self.db("SELECT 1 FROM site_pairing LIMIT 1"))

    def adopt(self, code, row):
        """Take over a pairing that a plugin stored before the core did (contract v11 and older)."""
        self.db(
            "INSERT INTO site_pairing (domain, target_uuid, pid, code_sealed, proof, wwwroot, confirmed_at, created_by, created_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
            (
                row["domain"],
                row["target_uuid"],
                pairing_id(code),
                self._seal(code),
                row["proof"],
                row["wwwroot"],
                row["confirmed_at"],
                row["created_by"],
                row["created_at"],
            ),
        )
