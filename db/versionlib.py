"""Versions of a paired Moodle and its additional plugins: reported by the Moodle once a day, compared here with
the public update service of moodle.org, which also covers the Moodle Marketplace. Other systems bring their own module with the
same functions (clean, look_up, fetch, newer, rate_core, link), see SYSTEMS.

It is the service every Moodle asks itself (core\\update\\api and core\\update\\checker). It learns the names of the plugins,
the version and the branch, never the address of the site.
"""

import http.client
import json
import re
import sys
import urllib.error
import urllib.request
from decimal import Decimal
from urllib.parse import urlencode, urlsplit

import pairlib
from pairlib import Refused

READ_PATH = "/api/versions"
LABEL = "tb-versions-v1"
API = "https://download.moodle.org/api/1.3/"
HOSTS = (".moodle.org", ".moodle.com")
SHOP = "https://marketplace.moodle.com/plugins/"
MAX_PLUGINS = 500
MAX_BYTES = 1024 * 1024
TIMEOUT_S = 15
RETRY_S = 3600
GIVE_UP_AFTER = 3  # failures in a row: the service is down
STALE_S = 3 * 86400  # the Moodle reports daily
STABLE = 200  # MATURITY_STABLE
_COMPONENT_RE = re.compile(r"[a-z][a-z0-9]*_[a-z][a-z0-9_]*")
_VERSION_RE = re.compile(r"[0-9]{1,12}(\.[0-9]{1,4})?")
_BRANCH_RE = re.compile(r"[0-9]{1,2}\.[0-9]{1,2}")
_RELEASE_RE = re.compile(r"([0-9.]+)\+?([^(]*)")


class _Redirects(urllib.request.HTTPRedirectHandler):
    def __init__(self, hosts):
        self._hosts = hosts

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parts = urlsplit(newurl)
        if parts.scheme != "https" or not (parts.hostname or "").endswith(self._hosts):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def read_json(url, hosts):
    """The JSON at an address; redirects only to `hosts`. Raises OSError (HTTPError included) or ValueError."""
    req = urllib.request.Request(url, headers={"User-Agent": "testballoon-dashboard", "Accept": "application/json"})
    try:
        with urllib.request.build_opener(_Redirects(hosts)).open(req, timeout=TIMEOUT_S) as resp:
            raw = resp.read(MAX_BYTES + 1)
    except http.client.HTTPException as exc:
        raise ValueError("broken answer") from exc
    except urllib.error.HTTPError as exc:
        exc.close()
        raise
    return json.loads(raw) if len(raw) <= MAX_BYTES else None


def fetch(name, params):
    """The answer of one address of the update service, None when it knows no such plugin (404). Raises OSError or ValueError."""
    try:
        data = read_json(API + name + "?" + urlencode({**params, "format": "json"}), HOSTS)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise
    if not isinstance(data, dict) or data.get("status") != "OK":
        raise ValueError("unexpected answer")
    return data


# --- the report of the Moodle ---


def plain(value, limit):
    return re.sub(r"[\x00-\x1f\x7f]", " ", value).strip()[:limit] if isinstance(value, str) else ""


def _version(value):
    """A version number as text, '' when it is none. JSON may carry it as a number."""
    text = "" if isinstance(value, bool) or not isinstance(value, (str, int, float)) else str(value)
    return text if _VERSION_RE.fullmatch(text) else ""


def clean(data):
    """(core, plugins) of a report; (None, []) = the Moodle withdrew it. Raises Refused when it is malformed."""
    core, plugins = data.get("core"), data.get("plugins")
    if core is None and plugins == []:
        return None, []
    if not isinstance(core, dict) or not isinstance(plugins, list) or len(plugins) > MAX_PLUGINS:
        raise Refused(400, "bad request")
    branch = core.get("branch")
    core = {"version": _version(core.get("version")), "release": plain(core.get("release"), 100), "branch": branch}
    if not core["version"] or not isinstance(branch, str) or not _BRANCH_RE.fullmatch(branch):
        raise Refused(400, "bad request")
    out = {}
    for p in plugins:
        name, version = (p.get("component"), _version(p.get("version"))) if isinstance(p, dict) else ("", "")
        if isinstance(name, str) and len(name) <= 100 and _COMPONENT_RE.fullmatch(name) and version:
            out[name] = {"component": name, "name": plain(p.get("name"), 255) or name, "version": version, "release": plain(p.get("release"), 100)}
    return core, [out[k] for k in sorted(out)]


# --- moodle.org ---


def _offer(item):
    """{version, release} of a stable release, None for anything else."""
    version = _version(item.get("version")) if isinstance(item, dict) else ""
    maturity = item.get("maturity") if version else None
    if not version or (maturity is not None and not (type(maturity) is int and maturity >= STABLE)):
        return None
    return {"version": version, "release": plain(item.get("release"), 100)}


def each(plugins, one):
    """{component: one(plugin)}; a plugin without an answer is missing. Raises when the service is down."""
    found, failed = {}, 0
    for p in plugins:
        try:
            found[p["component"]] = one(p)
            failed = 0
        except (OSError, ValueError):
            failed += 1
            if failed >= GIVE_UP_AFTER:
                raise
    return found


def look_up(core, plugins, ask=fetch):
    """What moodle.org offers for this Moodle: {core: [offer], plugins: {component: offer, {} = nothing for this Moodle, None =
    not listed}}. A plugin without an answer is missing. Raises when the service is down."""
    answer = ask("updates.php", {"version": core["version"], "branch": core["branch"]})
    offers = ((answer or {}).get("updates") or {}).get("core") if answer else None
    if not answer or not isinstance(offers, (list, type(None))):
        raise ValueError("unexpected answer")

    def one(p):
        answer = ask("pluginfo.php", {"plugin": p["component"], "minversion": 0, "branch": core["branch"]})
        info = answer.get("pluginfo") if answer else None
        if answer and not isinstance(info, dict):
            raise ValueError("unexpected answer")
        return (_offer(info.get("version")) or {}) if answer else None

    return {"core": [o for o in map(_offer, offers or []) if o], "plugins": each(plugins, one)}


# --- rating ---


def _same_release(a, b):
    """5.3.2 and 5.3.2+ (weekly build) are the same release, as in Moodle's own check."""
    a, b = (_RELEASE_RE.match(x) for x in (a, b))
    return bool(a and b) and (a[1], a[2].strip()) == (b[1], b[2].strip())


def newer(offer, version):
    return Decimal(offer["version"]) > Decimal(version)


def rate_core(core, found):
    """(state, updates): red = a maintenance release of the installed branch is missing, yellow = only a newer branch exists."""
    updates = []
    for o in sorted(found["core"], key=lambda o: Decimal(o["version"])):
        if not newer(o, core["version"]) or _same_release(o["release"], core["release"]):
            continue
        updates.append({**o, "kind": "fix" if re.match(re.escape(core["branch"]) + r"(?![0-9])", o["release"]) else "branch"})
    fixes = [u for u in updates if u["kind"] == "fix"]
    updates = fixes[-1:] + [u for u in updates if u["kind"] == "branch"]
    return "down" if fixes else "warn" if updates else "ok", updates


def rate_plugin(plugin, found, newer=newer):
    """(state, why, updates); why = '' | unlisted | unsupported | unchecked for a plugin nobody can judge."""
    if plugin["component"] not in found:
        return "unknown", "unchecked", []
    offer = found[plugin["component"]]
    if not offer:
        return "unknown", "unlisted" if offer is None else "unsupported", []
    return ("warn", "", [offer]) if newer(offer, plugin["version"]) else ("ok", "", [])


def link(component):
    return SHOP + component


def rate(row, now):
    """One paired website as the browser gets it. Without a current report and check nothing is called good."""
    system = SYSTEMS[row["app"]]()
    site = {
        "domain": row["domain"],
        "app": row["app"],
        "reported_at": row["reported"],
        "checked_at": row["checked"],
        "problem": "",
        "state": "unknown",
        "core": None,
        "plugins": [],
    }
    if not row["reported"]:
        return {**site, "problem": "off"}
    checked = row["checked"] is not None
    if now - row["reported"] > STALE_S:
        site["problem"] = "stale"
    elif not checked or row["checked"] < row["reported"]:
        site["problem"] = "failed" if row["tried"] and row["tried"] >= row["reported"] else "waiting"
    found = row["found"]
    state, updates = system.rate_core(row["core"], found) if checked else ("unknown", [])
    site["core"] = {**row["core"], "state": state, "updates": updates}
    for p in row["plugins"]:
        state, why, updates = rate_plugin(p, found["plugins"] if checked else {}, system.newer)
        site["plugins"].append(
            {**p, "state": state, "why": why, "updates": updates, "url": "" if why in ("unlisted", "unchecked") else system.link(p["component"])}
        )
    # What nobody can judge (own plugins) does not hide that the rest is current.
    states = [site["core"]["state"], *(p["state"] for p in site["plugins"])]
    if site["problem"] != "stale":
        site["state"] = next((s for s in ("down", "warn") if s in states), site["core"]["state"])
    return site


def _wordpress():
    import wpversionlib  # noqa: PLC0415 — it builds on this module

    return wpversionlib


SYSTEMS = {"moodle": lambda: sys.modules[__name__], "wordpress": _wordpress}  # one for every pairlib.APPS


class Versions:
    """pairings = pairlib.Pairings; ask(name, params) replaces the fetch of the system in tests."""

    def __init__(self, pairings, dlog, ask=None):
        self._pairings, self._db, self._dlog, self._ask = pairings, pairings.db, dlog, ask

    def report(self, h, raw):
        pairing, data = self._pairings.signed(h, raw, LABEL)
        core, plugins = SYSTEMS[pairing["app"]]().clean(data)
        # Strictly newer only: a replayed report must not bring back a withdrawn one.
        if not self._db(
            "INSERT INTO site_versions AS v (pairing_id, report_ts, reported_at, core, plugins) "
            "VALUES (%s, %s, CASE WHEN %s THEN now() END, %s, %s) ON CONFLICT (pairing_id) DO UPDATE SET "
            "report_ts = excluded.report_ts, reported_at = excluded.reported_at, core = excluded.core, plugins = excluded.plugins"
            + ("" if core else ", found = '{}', checked_at = NULL, tried_at = NULL")
            + " WHERE v.report_ts < excluded.report_ts",
            (pairing["id"], data["ts"], bool(core), json.dumps(core) if core else None, json.dumps(plugins)),
        ):
            raise Refused(400, "stale")
        return {"accepted": True, "features": self._pairings.features()}

    def public_routes(self):
        return {("POST", pairlib.PUBLIC + "versions"): pairlib.public(self.report)}

    def look(self):
        """The background job: one look at the update service per report, again after an hour when it failed."""
        rows = self._db(
            "UPDATE site_versions v SET tried_at = now() FROM site_pairing p WHERE p.id = v.pairing_id AND reported_at IS NOT NULL "
            "AND (checked_at IS NULL OR checked_at < reported_at) "
            "AND (tried_at IS NULL OR tried_at < now() - make_interval(secs => %s)) "
            "RETURNING pairing_id, report_ts, core, plugins, app",
            (RETRY_S,),
        )
        for row in rows:
            try:
                system = SYSTEMS[row["app"]]()
                found = system.look_up(row["core"], row["plugins"], self._ask or system.fetch)
            except (OSError, ValueError, AttributeError) as exc:
                self._dlog("system", "warning", "version check failed", pairing=row["pairing_id"], error=exc.__class__.__name__)
                continue
            self._db(
                "UPDATE site_versions SET found = %s, checked_at = now() WHERE pairing_id = %s AND report_ts = %s",
                (json.dumps(found), row["pairing_id"], row["report_ts"]),
            )

    def sites(self, now, domain=None):
        """All paired websites with their rating, or the one of a domain."""
        at = "extract(epoch FROM v.{}_at)::bigint AS {}"
        rows = self._db(
            "SELECT p.domain, p.app, v.core, v.plugins, v.found, "
            + ", ".join(at.format(c, c) for c in ("reported", "checked", "tried"))
            + " FROM site_pairing p LEFT JOIN site_versions v "
            "ON v.pairing_id = p.id WHERE p.confirmed_at IS NOT NULL AND (%s::text IS NULL OR p.domain = %s) ORDER BY p.domain",
            (domain, domain),
        )
        return [rate(r, now) for r in rows]
