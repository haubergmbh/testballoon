"""Test library: saved Playwright specs and recorded load tests (kind "load": a masked HAR as JSON) in the dashboard
DB.

The only place that reads and writes specs. Every function takes an open psycopg2 connection and commits its own writes.
The rules of validate() are tested with fixtures/spec_validator_cases.json.
"""

import json
import re
import time
import uuid as uuidlib
from urllib.parse import urlsplit

import langpack

MAX_BYTES = 102400
NAME_MAX = 255
DESC_MAX = 4000
TARGET_MAX = 255
KINDS = ("recorded", "imported")
LOAD_KIND = "load"
JMX_KIND = "jmx"  # an uploaded JMeter plan, sealed (planlib.py checks it)
LOAD_KINDS = (LOAD_KIND, JMX_KIND)
LOAD_MAX_BYTES = 2 * 1024 * 1024
LOAD_MAX_ENTRIES = 2000
_TRIM = " \t\n\r\0\x0b"

_TEST_RE = re.compile(r"\btest\s*[.(]", re.ASCII)
_GAP = r"(?:\s|/\*(?:[^*]|\*(?!/)){0,500}\*/|//[^\n]{0,500}\n)*"  # spaces and short comments, limited so that no text makes the check slow
_FROM_RE = re.compile(r"\bfrom" + _GAP + r"['\"]([^'\"]+)['\"]", re.ASCII)
_IMPORT_RE = re.compile(r"(?:^|[;}]|\*/)[^\S\n]*import" + _GAP + r"['\"]([^'\"]+)['\"]", re.ASCII | re.MULTILINE)
_REQUIRE_RE = re.compile(r"\brequire" + _GAP + r"\(", re.ASCII)
_DYNIMPORT_RE = re.compile(r"\bimport" + _GAP + r"\(", re.ASCII)
_BUILTIN_RE = re.compile(r"\bgetBuiltinModule\b", re.ASCII)
_EVAL_RE = re.compile(r"\beval\s*\(", re.ASCII)

_COLS = "uuid, name, description, kind, target, source_meta, status, lastrun_task_uuid, last_run_at, created_at, updated_at, archived_at"
# Where a Playwright test starts: its first page.goto() with a full address, without query and login data.
_FILLS = r"""kind IN ('recorded', 'imported') AND spec_content ~ '([''"])\{\{(username|password)\}\}\1'"""  # as PLACEHOLDER in runner/modules/qa.mjs
_ADDRESS = (
    "CASE WHEN kind IN ('recorded', 'imported') THEN "
    r"""substring(spec_content from 'goto\(\s*[''"](https://[^''"\s?#@]{1,255})[''"?#]') END"""
)


class SpecError(Exception):
    """A spec operation was refused; str() is a short, user-safe reason code or validator text."""


def validate(spec):
    """'' when the spec is acceptable, else a short user-safe reason. Catches mistakes; a spec is still code that must be trusted."""
    s = str(spec or "").strip(_TRIM)
    if s == "":
        return "empty spec"
    if len(s.encode("utf-8")) > MAX_BYTES:
        return "spec too large (max 100 KB)"
    if "@playwright/test" not in s:
        return "not a Playwright test (missing @playwright/test import)"
    if not _TEST_RE.search(s):
        return "no test() found"
    for module in _FROM_RE.findall(s) + _IMPORT_RE.findall(s):
        m = module.strip(_TRIM)
        if not (m == "@playwright/test" or m.startswith("@playwright/")):
            return "disallowed import: " + module
    if _REQUIRE_RE.search(s):
        return "require() is not allowed"
    if _DYNIMPORT_RE.search(s):
        return "dynamic import() is not allowed"
    if _EVAL_RE.search(s):
        return "eval() is not allowed"
    if _BUILTIN_RE.search(s):
        return "getBuiltinModule() is not allowed"
    return ""


def validate_load(har_json):
    """'' when the recorded load test is acceptable, else a short reason."""
    s = str(har_json or "")
    if len(s.encode("utf-8")) > LOAD_MAX_BYTES:
        return "too_large"
    try:
        har = json.loads(s)
    except (ValueError, RecursionError):
        return "not_json"
    log = har.get("log") if isinstance(har, dict) else None
    entries = log.get("entries") if isinstance(log, dict) else None
    if not isinstance(entries, list):
        return "no_entries"
    if not entries:
        return "empty"
    if len(entries) > LOAD_MAX_ENTRIES:
        return "too_many_entries"
    for e in entries:
        req = e.get("request") if isinstance(e, dict) else None
        if not isinstance(req, dict) or not isinstance(req.get("url"), str):
            return "bad_entry"
    return ""


def load_host(har_json):
    """The site a recording belongs to: the host of its first HTML page, else of its first request."""
    first = ""
    for e in json.loads(har_json)["log"]["entries"]:
        try:
            host = (urlsplit(e["request"]["url"]).hostname or "").lower()
        except ValueError:
            continue
        first = first or host
        res = e.get("response")
        headers = res.get("headers") if isinstance(res, dict) else None
        for h in headers if isinstance(headers, list) else []:
            if isinstance(h, dict) and str(h.get("name")).lower() == "content-type" and "text/html" in str(h.get("value")).lower():
                return host
    return first


def _clean(kind, spec):
    s = str(spec or "").strip(_TRIM)
    if kind == JMX_KIND:
        return s
    reason = validate_load(s) if kind == LOAD_KIND else validate(s)
    if reason:
        raise SpecError(reason)
    return s


def _epoch(value):
    return int(value.timestamp()) if value is not None else 0


def _meta(value):
    if isinstance(value, dict):
        return value
    try:
        out = json.loads(value or "{}")
    except (TypeError, ValueError):
        return {}
    return out if isinstance(out, dict) else {}


def identities(meta):
    """The saved default identity refs (role:/cred:) of a spec's source_meta."""
    ids = _meta(meta).get("default_identities") or []
    return [str(x) for x in ids if str(x)] if isinstance(ids, list) else []


def takes_screenshots(meta):
    """Whether a run of this saved test photographs the pages; on unless switched off."""
    return _meta(meta).get("screenshots") is not False


def _row(rec):
    d = dict(zip([c.strip() for c in _COLS.split(",")], rec))
    return {
        "uuid": d["uuid"],
        "name": d["name"],
        "description": d["description"],
        "kind": d["kind"],
        "target": d["target"],
        "address": rec[len(d)] or "",
        "status": d["status"],
        "created": _epoch(d["created_at"]),
        "modified": _epoch(d["updated_at"]),
        "archived": _epoch(d["archived_at"]),
        "lastrun": _epoch(d["last_run_at"]),
        "lastrun_taskuuid": d["lastrun_task_uuid"] or "",
        "default_identities": identities(d["source_meta"]),
        "screenshots": takes_screenshots(d["source_meta"]),
    }


def list_specs(conn, archived=False, load=False):
    """Active (or archived) Playwright specs, or the load tests; newest change first. No spec text (see get_spec)."""
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT {_COLS}, {_ADDRESS}, {_FILLS} FROM sqa_spec WHERE status = %s AND (kind IN ('load', 'jmx')) = %s ORDER BY updated_at DESC, id DESC",
            ("archived" if archived else "active", bool(load)),
        )
        return [{**_row(r[:-1]), "signs_in": r[-1]} for r in cur.fetchall()]


def site_of(rec):
    """The host a saved test belongs to: where it starts, else its target. '' = it names none and fits every website."""
    for address in (rec.get("address"), rec.get("target")):
        address = str(address or "").strip()
        try:
            host = urlsplit(address if "://" in address else "https://" + address).hostname
        except ValueError:
            continue
        if host:
            return host
    return ""


def fits(rec, domain):
    return site_of(rec) in ("", str(domain or "").lower())


def get_spec(conn, spec_uuid, status="active"):
    """One spec or load test (check its kind before a run) incl. its text, or None (unknown uuid or other status)."""
    with conn.cursor() as cur:
        cur.execute(f"SELECT {_COLS}, {_ADDRESS}, spec_content FROM sqa_spec WHERE uuid = %s AND status = %s", (str(spec_uuid), status))
        rec = cur.fetchone()
    if not rec:
        return None
    out = _row(rec[:-1])
    out["spec"] = rec[-1]
    return out


def _default_name():
    return "Test " + time.strftime("%Y-%m-%d %H:%M", time.gmtime())


def save(conn, name, spec, kind="recorded", created_by="", target="", description="", source_meta=None):
    """Validate and store a new active spec; return its uuid."""
    text = _clean(kind, spec)
    name = str(name or "").strip()[:NAME_MAX] or _default_name()
    new = str(uuidlib.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO sqa_spec (uuid, name, description, kind, spec_content, target, source_meta, created_by) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s)",
            (
                new,
                name,
                str(description or "")[:DESC_MAX],
                kind if kind in (*KINDS, *LOAD_KINDS) else "recorded",
                text,
                str(target or (load_host(text) if kind == LOAD_KIND else ""))[:TARGET_MAX],
                json.dumps(source_meta or {}),
                str(created_by)[:255],
            ),
        )
    conn.commit()
    return new


def save_recorded(conn, spec, created_by="", name="", target="", kind="recorded"):
    """Recorder save: reuse an identical active spec of the same name instead of storing it twice. Returns the uuid."""
    text = _clean(kind, spec)
    name = str(name or "").strip()[:NAME_MAX]
    with conn.cursor() as cur:
        cur.execute(
            "SELECT uuid FROM sqa_spec WHERE status = 'active' AND spec_content = %s AND (%s = '' OR name = %s) ORDER BY id LIMIT 1", (text, name, name)
        )
        rec = cur.fetchone()
    if rec:
        return rec[0]
    return save(conn, name, text, kind, created_by, target)


def update(conn, spec_uuid, name=None, description=None, ids=None, screenshots=None):
    """Rename / describe / set the default identity set or the screenshots of an active spec. False when not found."""
    cur_spec = get_spec(conn, spec_uuid)
    if not cur_spec:
        return False
    sets, params = ["updated_at = now()"], []
    if name is not None and str(name).strip():
        sets.append("name = %s")
        params.append(str(name).strip()[:NAME_MAX])
    if description is not None:
        sets.append("description = %s")
        params.append(str(description)[:DESC_MAX])
    meta = {}
    if ids is not None:
        meta["default_identities"] = [str(x).strip() for x in ids if str(x).strip()][:50]
    if screenshots is not None:
        meta["screenshots"] = bool(screenshots)
    if meta:
        sets.append("source_meta = source_meta || %s::jsonb")
        params.append(json.dumps(meta))
    with conn.cursor() as cur:
        cur.execute(f"UPDATE sqa_spec SET {', '.join(sets)} WHERE uuid = %s AND status = 'active'", (*params, str(spec_uuid)))
        ok = cur.rowcount > 0
    conn.commit()
    return ok


def duplicate(conn, spec_uuid, created_by="", lang="en"):
    """Copy an active spec into a new active one named as a copy; run history is not carried. None when not found."""
    src = get_spec(conn, spec_uuid)
    if not src:
        return None
    meta = {"default_identities": src["default_identities"]} if src["default_identities"] else {}
    if not src["screenshots"]:
        meta["screenshots"] = False
    return save(
        conn,
        langpack.text(lang, "template.copyName", name=src["name"])[:NAME_MAX],
        src["spec"],
        src["kind"],
        created_by,
        src["target"],
        src["description"],
        meta,
    )


def _set_status(conn, spec_uuid, frm, to):
    archived = "now()" if to == "archived" else "NULL"
    with conn.cursor() as cur:
        cur.execute(f"UPDATE sqa_spec SET status = %s, archived_at = {archived}, updated_at = now() WHERE uuid = %s AND status = %s", (to, str(spec_uuid), frm))
        ok = cur.rowcount > 0
    conn.commit()
    return ok


def archive(conn, spec_uuid):
    """Hide a test from the list (restorable)."""
    return _set_status(conn, spec_uuid, "active", "archived")


def restore(conn, spec_uuid):
    return _set_status(conn, spec_uuid, "archived", "active")


def purge(conn, spec_uuid):
    """Final delete, from the list or the archive; its runs and results stay."""
    with conn.cursor() as cur:
        cur.execute("DELETE FROM sqa_spec WHERE uuid = %s", (str(spec_uuid),))
        ok = cur.rowcount > 0
    conn.commit()
    return ok


def mark_run(conn, spec_uuid, task_uuid):
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE sqa_spec SET lastrun_task_uuid = %s, last_run_at = now(), updated_at = now() WHERE uuid = %s", (str(task_uuid)[:64], str(spec_uuid))
        )
    conn.commit()


_UUID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")


def _ts(value):
    try:
        v = int(value or 0)
    except (TypeError, ValueError):
        return None
    return v if v > 0 else None
