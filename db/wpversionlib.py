"""Versions of a paired WordPress, its plugins and themes, compared with the public directory of WordPress.org.

The service learns the names of the plugins and themes, never the versions or the address of the site. Same interface as
versionlib, which picks the module by the app of the pairing.
"""

import functools
import re
import urllib.error
from urllib.parse import urlencode

import versionlib
from pairlib import Refused

API = "https://api.wordpress.org/"
HOSTS = (".wordpress.org",)
CORE = "core/stable-check/1.0/"  # {version: latest | outdated | insecure} for every release
_SLUG_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,99}")
_VERSION_RE = re.compile(r"[0-9][0-9A-Za-z.+_-]{0,49}")
_STABLE_RE = re.compile(r"[0-9]+(\.[0-9]+){1,2}")
_PHP_RE = re.compile(r"[0-9]{1,2}\.[0-9]{1,2}")
KINDS = {"plugin": "plugins", "theme": "themes"}
_ORDER = (("dev",), ("alpha", "a"), ("beta", "b"), ("rc", "c"), ("#",), ("pl", "p"))


def fetch(name, params):
    """The answer of one address, None when the directory does not know the plugin or theme. Raises OSError or ValueError."""
    try:
        data = versionlib.read_json(API + name + ("?" + urlencode(params) if params else ""), HOSTS)
    except urllib.error.HTTPError as exc:
        if exc.code == 404 and params:
            return None
        raise
    if data is False or isinstance(data, dict) and "error" in data:
        if params:
            return None
    elif isinstance(data, dict):
        return data
    raise ValueError("unexpected answer")


# --- comparing, as version_compare() of PHP, which WordPress uses ---


def _parts(version):
    return re.findall(r"[0-9]+|[A-Za-z]+", version)


def _rank(part):
    return next((i for i, names in enumerate(_ORDER) if part.lower() in names), -1)


def compare(a, b):
    """-1, 0 or 1. 1.0 is older than 1.0.0 and newer than 1.0-beta, as in PHP."""
    a, b = _parts(a), _parts(b)
    for x, y in zip(a, b):
        if x.isdigit() and y.isdigit():
            x, y = int(x), int(y)
        else:
            x, y = (_rank("#" if p.isdigit() else p) for p in (x, y))
        if x != y:
            return -1 if x < y else 1
    if len(a) == len(b):
        return 0
    more, sign = (a[len(b)], 1) if len(a) > len(b) else (b[len(a)], -1)
    return sign if more.isdigit() or _rank(more) > _rank("#") else -sign


def newer(offer, version):
    return compare(offer["version"], version) > 0


def _branch(version):
    """6.7 of 6.7.1 and of 6.7-beta2."""
    return re.match(r"[0-9]+(\.[0-9]+)?", version)[0]


# --- the report ---


def _version(value):
    return value if isinstance(value, str) and _VERSION_RE.fullmatch(value) else ""


def clean(data):
    """(core, plugins) of a report; (None, []) = withdrawn. Plugins and themes may share a name, so the kind is part of it."""
    core, items = data.get("core"), data.get("plugins")
    if core is None and items == []:
        return None, []
    if not isinstance(core, dict) or not isinstance(items, list) or len(items) > versionlib.MAX_PLUGINS or not _version(core.get("version")):
        raise Refused(400, "bad request")
    php = core.get("php")
    out = {}
    for p in items:
        kind, slug, version = (p.get("type"), p.get("component"), _version(p.get("version"))) if isinstance(p, dict) else ("", "", "")
        if isinstance(kind, str) and kind in KINDS and isinstance(slug, str) and _SLUG_RE.fullmatch(slug) and version:
            key = f"{kind}/{slug}"
            out[key] = {
                "component": key,
                "name": versionlib.plain(p.get("name"), 255) or slug,
                "version": version,
                "release": "",
                **({"external": True} if p.get("external") is True else {}),
            }
    return (
        {"version": core["version"], "release": "", "branch": _branch(core["version"]), "php": php if isinstance(php, str) and _PHP_RE.fullmatch(php) else ""},
        [out[k] for k in sorted(out)],
    )


# --- WordPress.org ---


def _fits(need, have):
    """Whether a requirement like 6.5 is met; no or an unreadable requirement is none."""
    return not (isinstance(need, str) and _STABLE_RE.fullmatch(need) and have) or compare(need, have) <= 0


def _offer(info, core):
    """The newest version when it runs on this WordPress and PHP, else {}."""
    version = _version(info.get("version"))
    if not version:
        raise ValueError("unexpected answer")
    return {"version": version, "release": ""} if _fits(info.get("requires"), core["version"]) and _fits(info.get("requires_php"), core["php"]) else {}


def look_up(core, plugins, ask=fetch):
    """As versionlib.look_up. insecure = WordPress.org calls the installed release insecure. Raises when the service is down."""
    releases = {v: s for v, s in (ask(CORE, {}) or {}).items() if _STABLE_RE.fullmatch(v)}
    if "latest" not in releases.values():
        raise ValueError("unexpected answer")
    newest = functools.cmp_to_key(compare)
    same = [v for v in releases if _branch(v) == core["branch"]]
    best = {max(group, key=newest) for group in (same, [v for v, s in releases.items() if s == "latest"]) if group}

    def one(p):
        if p.get("external"):
            return None  # updated by its publisher: a namesake in the directory is another plugin
        kind, slug = p["component"].split("/", 1)
        info = ask(f"{KINDS[kind]}/info/1.2/", {"action": f"{kind}_information", "slug": slug})
        return None if info is None else _offer(info, core)

    return {
        "core": [{"version": v, "release": ""} for v in sorted(best, key=newest)],
        "insecure": releases.get(core["version"]) == "insecure",
        "plugins": versionlib.each(plugins, one),
    }


# --- rating ---


def rate_core(core, found):
    """(state, updates): red = a maintenance release is missing or WordPress.org calls the installed one insecure."""
    updates = [{**o, "kind": "fix" if _branch(o["version"]) == core["branch"] else "branch"} for o in found["core"] if newer(o, core["version"])]
    red = updates and (found.get("insecure") or updates[0]["kind"] == "fix")
    return "down" if red else "warn" if updates else "ok", updates


def link(component):
    kind, slug = component.split("/", 1)
    return f"https://wordpress.org/{KINDS[kind]}/{slug}/"
