"""Run settings and the credential library in the dashboard DB.

The only place for the per-kind run settings, the screenshot parameter dimensions and the named credential
sets (cred:<label>). Passwords are stored only as AES-256-GCM ciphertext under DASH_CRED_KEY (.env, never the
DB); the AAD binds a ciphertext to its table and row. No function here returns a password to a caller outside
this module except open_secret(), which only the export and the runner hand-over use.

normalize() applies the rules. With `managed=True` a plugin checks the zones, the presets and the number of crawler URLs.
Every function takes an open psycopg2 connection and commits its own writes. Shared by dashboard + ingest.
"""

import base64
import hmac
import json
import os
import re

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

import loadlib

RUN_KINDS = ("qa", "performance", "security", "accessibility", "lighthouse")
PARAMDIM = "paramdimensions"
KINDS = RUN_KINDS + (PARAMDIM,)
AI = "ai"  # the AI provider (ailib): stored here, but not a run setting, so never served by /api/sqa-config
AI_PROMPTS = "ai_prompts"  # own instructions per section (aiprompts), dashboard only like the provider
STORED_KINDS = KINDS + (AI, AI_PROMPTS)
# The QA presets are the built-in login recipes of the runner.
LOCAL_PRESETS = ("generic", "moodle", "wordpress")
LOGIN_APPS = ("moodle", "wordpress")
ROLES = ("student", "trainer", "admin")
A11Y_PRESETS = ("wcag2a", "wcag21a", "wcag21aa", "wcag22aa")
# 'pwa' is gone from Lighthouse; still accepted because saved settings may name it, the runner drops it.
LH_CATEGORIES = ("performance", "seo", "best-practices", "pwa")
LH_CWV = ("lcp_ms", "cls", "tbt_ms", "fcp_ms", "si_ms")
MAX_CRAWLER_URLS = 25
MAX_PAGES = 500  # pages a check finds by itself, as in runner/lib/find-pages.mjs
MAX_DEPTH = 5  # links away from the start page, 0 = any
PAGES_DEFAULT = {"accessibility": 20, "lighthouse": 10}  # Lighthouse needs about half a minute per page
PASSWORD_MAX = 1024
TEXT_MAX = 255
_LABEL_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_TARGET_RE = re.compile(r"^[A-Za-z0-9_-]{0,64}$")
_TIME_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
_PARAM_RE = re.compile(r"[^a-zA-Z0-9_\-]")
_URL_RE = re.compile(r"^https?://", re.I)
PLAN_AAD = b"load.plan"  # uploaded JMeter plans (planlib.py)
EXPORT_PW_MIN = 12


class ConfigError(Exception):
    """A settings operation was refused; str() is a short, user-safe reason code."""


# --- crypto -------------------------------------------------------------------------------------------------


def load_key(value=None):
    """The 32-byte key from DASH_CRED_KEY (64 hex chars), or None when it is missing or malformed."""
    raw = os.environ.get("DASH_CRED_KEY", "") if value is None else value
    try:
        key = bytes.fromhex(str(raw).strip())
    except ValueError:
        return None
    return key if len(key) == 32 else None


def _b64(b):
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def setting_aad(target, kind):
    return f"sqa_setting|{target}|{kind}".encode()


def cred_aad(label):
    return f"sqa_cred|{label}".encode()


def seal(key, plaintext, aad):
    """'v1:<nonce>:<ciphertext>' (urlsafe base64) of plaintext under key, bound to aad."""
    if not key:
        raise ConfigError("cred_key_missing")
    nonce = os.urandom(12)
    return "v1:" + _b64(nonce) + ":" + _b64(AESGCM(key).encrypt(nonce, str(plaintext).encode(), aad))


def open_secret(key, blob, aad):
    """The plaintext of a sealed blob; '' for an empty blob. Raises ConfigError on a missing/wrong key or AAD."""
    if not blob:
        return ""
    if not key:
        raise ConfigError("cred_key_missing")
    parts = str(blob).split(":")
    if len(parts) != 3 or parts[0] != "v1":
        raise ConfigError("cred_unreadable")
    try:
        return AESGCM(key).decrypt(_unb64(parts[1]), _unb64(parts[2]), aad).decode()
    except (InvalidTag, ValueError):
        raise ConfigError("cred_unreadable") from None


def _export_kdf(password, salt):
    return Scrypt(salt=salt, length=32, n=2**15, r=8, p=1).derive(str(password).encode())


def encrypt_export(password, data):
    """Encrypt a JSON-able object with an export password (scrypt + AES-256-GCM) → bytes."""
    if len(str(password or "")) < EXPORT_PW_MIN:
        raise ConfigError("export_password_short")
    salt, nonce = os.urandom(16), os.urandom(12)
    ct = AESGCM(_export_kdf(password, salt)).encrypt(nonce, json.dumps(data).encode(), b"testballoon-secrets.v1")
    return json.dumps(
        {"format": "secrets.v1", "kdf": "scrypt", "n": 2**15, "r": 8, "p": 1, "salt": _b64(salt), "nonce": _b64(nonce), "data": _b64(ct)}
    ).encode()


def decrypt_export(password, blob):
    """The object encrypt_export() sealed; ConfigError('export_password_wrong') on a wrong password."""
    try:
        env = json.loads(blob)
        if env.get("format") != "secrets.v1":
            raise ValueError
        key = _export_kdf(password or "", _unb64(env["salt"]))
        return json.loads(AESGCM(key).decrypt(_unb64(env["nonce"]), _unb64(env["data"]), b"testballoon-secrets.v1"))
    except InvalidTag:
        raise ConfigError("export_password_wrong") from None
    except (ValueError, KeyError, TypeError, AttributeError):
        raise ConfigError("export_secrets_invalid") from None


# --- validation --------------------------------------------------------------


def valid_target(target):
    return isinstance(target, str) and bool(_TARGET_RE.match(target))


def valid_label(label):
    return isinstance(label, str) and bool(_LABEL_RE.match(label))


def _int(value, default):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _urls(raw):
    lines = raw if isinstance(raw, list) else str(raw or "").splitlines()
    return [str(x).strip() for x in lines if str(x).strip()]


def _cats(raw):
    if isinstance(raw, list):
        return [str(c) for c in raw if str(c)]
    return [c.strip() for c in str(raw or "").split(",") if c.strip()]


def _zone(config, managed, errors):
    if not managed and str(config.get("zone") or ""):
        errors["zone"] = "invalid"


def normalize(kind, config, managed=False, max_urls=MAX_CRAWLER_URLS):
    """(entry, errors) for one run-settings kind. entry never holds the password (see put_setting)."""
    if kind not in RUN_KINDS:
        raise ConfigError("bad_kind")
    if not isinstance(config, dict):
        raise ConfigError("bad_payload")
    errors = {}
    path = str(config.get("target_path", "/") or "")
    if path and not path.startswith("/"):
        errors["target_path"] = "invalid"
    if len(path) > 2048:
        errors["target_path"] = "range"
    if kind == "qa":
        if not managed and str(config.get("preset") or "") not in LOCAL_PRESETS:
            errors["preset"] = "invalid"
        role = str(config.get("role") or "")
        if role and role not in ROLES:
            errors["role"] = "invalid"
        urls = _urls(config.get("crawler_urls"))
        if not managed and len(urls) > max_urls:
            errors["crawler_urls"] = "toomany"
        elif any(not _URL_RE.match(u) or len(u) > 2048 for u in urls):
            errors["crawler_urls"] = "invalid"
        schedule = str(config.get("schedule") or "off")
        if schedule not in ("off", "daily", "weekly"):
            errors["schedule"] = "invalid"
        if schedule != "off" and not _TIME_RE.match(str(config.get("schedule_time") or "")):
            errors["schedule_time"] = "invalid"
        _zone(config, managed, errors)
    elif kind == "performance":
        if not loadlib.USERS_MIN <= _int(config.get("threads"), 0) <= 500:
            errors["threads"] = "range"
        if not 0 <= _int(config.get("rampup"), -1) <= loadlib.DURATION_MAX_S:
            errors["rampup"] = "range"
        if not loadlib.DURATION_MIN_S <= _int(config.get("duration"), 0) <= loadlib.DURATION_MAX_S:
            errors["duration"] = "range"
        _zone(config, managed, errors)
    elif kind == "security":
        if str(config.get("preset") or "baseline") != "baseline":
            errors["preset"] = "invalid"
        _zone(config, managed, errors)
    elif kind == "accessibility":
        if str(config.get("preset") or "wcag21aa") not in A11Y_PRESETS:
            errors["preset"] = "invalid"
        _zone(config, managed, errors)
    if kind in PAGES_DEFAULT and config.get("max_pages") not in (None, "") and not 1 <= _int(config["max_pages"], 0) <= MAX_PAGES:
        errors["max_pages"] = "range"
    if kind in PAGES_DEFAULT and config.get("max_depth") not in (None, "") and not 0 <= _int(config["max_depth"], -1) <= MAX_DEPTH:
        errors["max_depth"] = "range"
    if kind == "lighthouse":
        if str(config.get("form_factor") or "mobile") not in ("mobile", "desktop"):
            errors["form_factor"] = "invalid"
        if any(c not in LH_CATEGORIES for c in _cats(config.get("categories"))):
            errors["categories"] = "invalid"
        budgets = config.get("budgets") or {}
        if isinstance(budgets, str):
            try:
                budgets = json.loads(budgets) if budgets.strip() else {}
            except ValueError:
                budgets = None
        if not isinstance(budgets, dict):
            errors["budgets"] = "invalid"
        else:
            for k, v in budgets.items():
                if v is None:
                    continue
                if isinstance(v, bool) or not isinstance(v, (int, float)):
                    errors["budgets"] = "invalid"
                    break
                if k in LH_CATEGORIES:
                    if not 0 <= v <= 100:
                        errors["budgets"] = "range"
                        break
                elif k in LH_CWV:
                    if v < 0:
                        errors["budgets"] = "range"
                        break
                else:
                    errors["budgets"] = "invalid"
                    break
        _zone(config, managed, errors)
    if len(str(config.get("username") or "")) > TEXT_MAX:
        errors["username"] = "range"
    if len(str(config.get("password") or "")) > PASSWORD_MAX:
        errors["password"] = "range"
    if errors:
        return None, errors
    budgets = config.get("budgets") if isinstance(config.get("budgets"), dict) else {}
    if isinstance(config.get("budgets"), str) and config["budgets"].strip():
        budgets = json.loads(config["budgets"])
    entry = {
        "username": str(config.get("username") or "").strip(),
        "crawler_urls": _urls(config.get("crawler_urls")),
        "preset": str(config.get("preset") or ""),
        "role": str(config.get("role") or ""),
        "schedule": str(config.get("schedule") or "off"),
        "schedule_time": str(config.get("schedule_time") or ""),
        "zone": str(config.get("zone") or ""),
        "target_path": str(config.get("target_path", "/") if config.get("target_path") is not None else "/"),
        "threads": max(loadlib.USERS_MIN, min(500, _int(config.get("threads"), 10))),
        "rampup": max(0, min(loadlib.DURATION_MAX_S, _int(config.get("rampup"), 10))),
        "duration": max(loadlib.DURATION_MIN_S, min(loadlib.DURATION_MAX_S, _int(config.get("duration"), loadlib.DEFAULTS["duration"]))),
        "form_factor": str(config.get("form_factor") or ""),
        "categories": _cats(config.get("categories")),
        "budgets": budgets,
        "max_pages": _int(config.get("max_pages"), None) if kind in PAGES_DEFAULT else None,
        "max_depth": _int(config.get("max_depth"), 0) if kind in PAGES_DEFAULT else 0,
    }
    return entry, {}


def normalize_dims(config):
    """The sanitised dimensions list, or None for 'automatic' (dimensions: null)."""
    if not isinstance(config, dict):
        raise ConfigError("bad_payload")
    if "dimensions" in config and config["dimensions"] is None:
        return None
    out = []
    for d in config.get("dimensions") if isinstance(config.get("dimensions"), list) else []:
        if not isinstance(d, dict):
            continue
        param = _PARAM_RE.sub("", str(d.get("param") or ""))[:64]
        values = []
        for v in d.get("values") if isinstance(d.get("values"), list) else []:
            v = str(v).strip()[:64]
            if v and v not in values:
                values.append(v)
        if not param or not values:
            continue
        entry = {"param": param, "values": values[:50]}
        label = str(d.get("label") or "").strip()[:64]
        if label:
            entry["label"] = label
        out.append(entry)
    return out[:20]


def shape(entry, has_password):
    """The read form of a stored entry."""
    e = entry or {}
    return {
        "username": str(e.get("username") or ""),
        "crawler_urls": [u for u in (e.get("crawler_urls") or []) if u],
        "preset": str(e.get("preset") or ""),
        "role": str(e.get("role") or ""),
        "schedule": str(e.get("schedule") or "off"),
        "schedule_time": str(e.get("schedule_time") or ""),
        "zone": str(e.get("zone") or ""),
        "target_path": str(e.get("target_path") if e.get("target_path") is not None else "/"),
        "threads": max(loadlib.USERS_MIN, _int(e.get("threads"), 10)),  # stored before there was a minimum
        "rampup": _int(e.get("rampup"), 10),
        "duration": max(loadlib.DURATION_MIN_S, _int(e.get("duration"), loadlib.DEFAULTS["duration"])),
        "form_factor": str(e.get("form_factor") or "mobile"),
        "categories": [c for c in (e.get("categories") or []) if c],
        "budgets": e.get("budgets") if isinstance(e.get("budgets"), dict) else {},
        "max_pages": _int(e.get("max_pages"), None),
        "max_depth": _int(e.get("max_depth"), 0),
        "has_password": bool(has_password),
    }


def page_count(kind, entry, limit):
    """How many pages a run checks: the start page, the entered ones and those it finds by following links."""
    return max(1, min(limit, _int((entry or {}).get("max_pages"), None) or PAGES_DEFAULT[kind]))


def search_params(excluded, max_depth=0):
    """What every search for pages takes besides the number: the patterns of the domain and how many links deep it goes."""
    depth = max(0, min(MAX_DEPTH, _int(max_depth, 0)))
    return {**({"max_depth": depth} if depth else {}), **({"exclude": list(excluded)} if excluded else {})}


def page_params(kind, entry, limit, excluded):
    """Job parameters of a check that looks for pages by itself."""
    most = page_count(kind, entry, limit)
    return {"max_urls": most, **(search_params(excluded, (entry or {}).get("max_depth")) if most > 1 else {})}


def runner_params(kind, entry):
    """The stored settings as job parameters of the runner module; unset ones are left out (module defaults)."""
    e = shape(entry, False)
    if kind == "accessibility":
        return {"preset": e["preset"]} if e["preset"] else {}
    if kind == "lighthouse":
        budgets = {k: v for k, v in e["budgets"].items() if v is not None}
        params = {"form_factor": e["form_factor"], "categories": e["categories"], "budgets": budgets}
        return {k: v for k, v in params.items() if v}
    return {}


def local_meta(kind):
    """What the settings page offers: no zones, the built-in presets and the local URL cap."""
    meta = {"zones": [], "max_crawler_urls": MAX_CRAWLER_URLS if kind == "qa" else 0, "zone_required": False}
    if kind == "qa":
        meta["qa_presets"] = list(LOCAL_PRESETS)
    return meta


# --- storage ------------------------------------------------------------------------------------------------


def get_setting(conn, target, kind):
    """(config dict, has_password) of one stored row, or None when there is none."""
    with conn.cursor() as cur:
        cur.execute("SELECT config, secret FROM sqa_setting WHERE target = %s AND kind = %s", (target, kind))
        rec = cur.fetchone()
    if not rec:
        return None
    cfg = rec[0] if isinstance(rec[0], dict) else json.loads(rec[0] or "{}")
    return cfg, bool(rec[1])


def setting_password(conn, target, kind, key):
    """The stored login password of one run-settings row for a run, '' without one. Never logged, never stored."""
    with conn.cursor() as cur:
        cur.execute("SELECT secret FROM sqa_setting WHERE target = %s AND kind = %s", (target, kind))
        rec = cur.fetchone()
    return open_secret(key, rec[0], setting_aad(target, kind)) if rec and rec[0] and key else ""


def put_setting(conn, target, kind, entry, password="", key=None, by=""):
    """Upsert one settings row. An empty password keeps the stored one; a new one needs the key."""
    if not valid_target(target) or kind not in STORED_KINDS:
        raise ConfigError("bad_kind")
    secret = seal(key, password, setting_aad(target, kind)) if password else None
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO sqa_setting (target, kind, config, secret, updated_by) VALUES (%s, %s, %s::jsonb, %s, %s) "
            "ON CONFLICT (target, kind) DO UPDATE SET config = EXCLUDED.config, "
            "secret = COALESCE(%s, sqa_setting.secret), updated_by = EXCLUDED.updated_by, updated_at = now()",
            (target, kind, json.dumps(entry), secret or "", str(by)[:TEXT_MAX], secret),
        )
    conn.commit()


def delete_setting(conn, target, kind):
    with conn.cursor() as cur:
        cur.execute("DELETE FROM sqa_setting WHERE target = %s AND kind = %s", (target, kind))
    conn.commit()


def forget_target(conn, target):
    """Drop every setting of one further domain with its sealed login; those of the main domain ('') are never meant."""
    if not target:
        return
    with conn.cursor() as cur:
        cur.execute("DELETE FROM sqa_setting WHERE target = %s", (target,))
    conn.commit()


def list_creds(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT label, username, target_app, secret <> '', domain FROM sqa_cred ORDER BY label")
        return [{"label": r[0], "username": r[1], "target_app": r[2], "has_password": bool(r[3]), "domain": r[4]} for r in cur.fetchall()]


def get_cred(conn, label, key, domain):
    """{'username', 'password', 'target_app'} of one stored credential set for a run on this website, or None: an account signs in
    only on the website it belongs to. Never logged, never stored."""
    if not valid_label(label) or not domain:
        return None
    with conn.cursor() as cur:
        cur.execute("SELECT username, secret, target_app FROM sqa_cred WHERE label = %s AND domain = %s", (label, domain))
        rec = cur.fetchone()
    if not rec:
        return None
    return {"username": rec[0], "password": open_secret(key, rec[1], cred_aad(label)), "target_app": rec[2]}


def run_identities(conn, refs, key, role_logins, domain):
    """[{label, ...login data}] for the `cred:<label>` and `role:<role>` references of a saved test on this website, one run each.

    role_logins(roles): one-time logins, [{label, ...}]. An identity without login data keeps its label only: the runner
    then refuses the run instead of testing as a guest.
    """
    refs = list(dict.fromkeys(str(r) for r in refs or []))
    roles = [r[5:] for r in refs if r.startswith("role:")]
    logins = {x["label"]: x for x in role_logins(roles)} if roles else {}
    out = []
    for ref in refs:
        kind, _, label = ref.partition(":")
        if kind == "role":
            out.append(logins.get(label) or {"label": label})
        elif kind == "cred":
            cred = get_cred(conn, label, key, domain) if key else None
            out.append({"label": f"{label} (login)" if label in roles else label, **(cred or {})})
    return out


def cred_errors(label, username, target_app, password="", login_apps=LOGIN_APPS):
    errors = {}
    if not valid_label(label):
        errors["label"] = "invalid"
    if not str(username or "").strip():
        errors["username"] = "required"
    elif len(str(username)) > TEXT_MAX:
        errors["username"] = "range"
    if target_app and (login_apps is not None and target_app not in login_apps):
        errors["target_app"] = "invalid"
    if len(str(password or "")) > PASSWORD_MAX:
        errors["password"] = "range"
    return errors


def cred_login(cur, label, key, domain):
    """(user name, password) of a credential set of this website, None without a stored password or when it cannot be read."""
    if not domain:
        return None
    cur.execute("SELECT username, secret FROM sqa_cred WHERE label = %s AND domain = %s", (label, domain))
    rec = cur.fetchone()
    try:
        password = open_secret(key, rec[1], cred_aad(label)) if rec else ""
    except ConfigError:
        return None
    return (rec[0], password) if password else None


def put_cred(conn, label, username, target_app="", password="", key=None, by="", domain=""):
    """Upsert one credential set for the website `domain`. An empty password keeps the stored one; a new one needs the key."""
    if not valid_label(label):
        raise ConfigError("bad_label")
    secret = seal(key, password, cred_aad(label)) if password else None
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO sqa_cred (label, username, target_app, domain, secret, updated_by) VALUES (%s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (label) DO UPDATE SET username = EXCLUDED.username, target_app = EXCLUDED.target_app, domain = EXCLUDED.domain, "
            "secret = COALESCE(%s, sqa_cred.secret), updated_by = EXCLUDED.updated_by, updated_at = now()",
            (label, str(username).strip()[:TEXT_MAX], str(target_app or "")[:64], domain, secret or "", str(by)[:TEXT_MAX], secret),
        )
    conn.commit()


def delete_cred(conn, label):
    with conn.cursor() as cur:
        cur.execute("DELETE FROM sqa_cred WHERE label = %s", (label,))
    conn.commit()


# --- export helpers -----------------------------------------------------------------------------------------


def export_secrets(conn, key, targets=None):
    """Plaintext passwords of all rows for the password-protected export: [{table, target, kind | label, password}],
    and the uploaded JMeter plans: [{table, uuid, plan}].

    targets limits sqa_setting rows (the 'for OS' export never calls this). Rows that do not open are skipped.
    """
    out = []
    with conn.cursor() as cur:
        cur.execute("SELECT target, kind, secret FROM sqa_setting WHERE secret <> ''")
        for target, kind, blob in cur.fetchall():
            if targets is not None and target not in targets:
                continue
            try:
                out.append({"table": "sqa_setting", "target": target, "kind": kind, "password": open_secret(key, blob, setting_aad(target, kind))})
            except ConfigError:
                continue
        cur.execute("SELECT label, secret FROM sqa_cred WHERE secret <> ''")
        for label, blob in cur.fetchall():
            try:
                out.append({"table": "sqa_cred", "label": label, "password": open_secret(key, blob, cred_aad(label))})
            except ConfigError:
                continue
        cur.execute("SELECT uuid, spec_content FROM sqa_spec WHERE kind = 'jmx'")
        for uuid, blob in cur.fetchall():
            try:
                out.append({"table": "sqa_spec", "uuid": str(uuid), "plan": open_secret(key, blob, PLAN_AAD)})
            except ConfigError:
                continue
    return out


def import_secrets_sql(cur, key, items):
    """Re-seal imported passwords with this dashboard's key, inside the caller's import transaction."""
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict) or not it.get("password"):
            continue
        pw = str(it["password"])[:PASSWORD_MAX]
        if it.get("table") == "sqa_setting" and valid_target(str(it.get("target") or "")) and it.get("kind") in STORED_KINDS:
            t, k = str(it.get("target") or ""), it["kind"]
            cur.execute("UPDATE sqa_setting SET secret = %s WHERE target = %s AND kind = %s", (seal(key, pw, setting_aad(t, k)), t, k))
        elif it.get("table") == "sqa_cred" and valid_label(str(it.get("label") or "")):
            cur.execute("UPDATE sqa_cred SET secret = %s WHERE label = %s", (seal(key, pw, cred_aad(it["label"])), it["label"]))


# --- checked connections -------------------------------------------------------------------------------------


class Checks:
    """Whether the settings of a connection worked or failed at their last use. Kept as an HMAC over the exact values
    (dash_kv, not exported): with other settings or another key the connection counts as not checked."""

    def __init__(self, connect, key):
        self._connect, self._key = connect, key or os.urandom(32)

    def _mac(self, name, values):
        return hmac.new(self._key, json.dumps(["checked", name, values]).encode(), "sha256").hexdigest()

    def _db(self, sql, params):
        conn = self._connect()
        try:
            with conn, conn.cursor() as cur:
                cur.execute(sql, params)
                return cur.fetchone() if cur.description else None
        finally:
            conn.close()

    def _is(self, what, name, values):
        row = self._db("SELECT v FROM dash_kv WHERE k = %s", (what + name,))
        return bool(row) and hmac.compare_digest(row[0], self._mac(name, values))

    def state(self, name, values):
        """For the browser; both False = not checked."""
        return {"works": self._is("checked.", name, values), "failed": self._is("failed.", name, values)}

    def note(self, name, values, ok):
        """A failure of other values than the checked ones (a test before saving) changes nothing."""
        now, before = ("checked.", "failed.") if ok else ("failed.", "checked.")
        mac = self._mac(name, values)
        self._db("INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (now + name, mac))
        self._db("DELETE FROM dash_kv WHERE k = %s AND v = %s", (before + name, mac))
