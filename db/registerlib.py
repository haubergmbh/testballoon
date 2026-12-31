"""Registration of a dashboard and the switch for anonymous usage data. Stdlib only.

State lives in dash_kv (never exported): two systems must not share one registration. The usage report is a call of its
own that names neither the system nor its registration.
"""

import json
import random
import re
import secrets
import urllib.request
from urllib.parse import urlsplit

import loadlib

NOTICE = "2026-12-27"  # version of the texts reg.notice and reg.usage; change it together with them
ORG_TYPES = ("enterprise", "sme", "school", "university", "public", "nonprofit", "agency", "private", "other")
FIELDS = {"email": 100, "firstname": 100, "lastname": 100, "organisation": 255}
MAX_BYTES = 64 * 1024
HOUR, DAY = 3600, 86400
_UUID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")

# Kind of job -> name in the report. Anything else is never sent.
KINDS = {"qa": "qa", "a11y": "accessibility", "lighthouse": "lighthouse", "basecheck": "security", "loadtest": "performance"}
PRESETS = ("wcag2a", "wcag21a", "wcag21aa", "wcag22aa")
CATEGORIES = ("performance", "seo", "best-practices")
ZONES = ("local", *loadlib.ZONES)
USERS = ((10, "1-10"), (50, "11-50"), (100, "51-100"), (250, "101-250"), (500, "251-500"), (1500, "501-1500"), (4500, "1501-4500"))
MINUTES = ((1, "1"), (5, "2-5"), (15, "6-15"), (60, "16-60"))


class Unreachable(Exception):
    """No usable answer; the caller tries again later."""


# --- calls ---------------------------------------------------------------------------------------------------


def base_url(setting):
    """Where to register; '' (nothing set, "off" or not https) = no registration."""
    url = (setting or "").strip().rstrip("/")
    return url if url.startswith("https://") else ""


def call(opener, base, name, args):
    """POST <address>/<name> (register, sync, unregister or usage) with a JSON object, answered by one with a status. No
    redirects, 10 s, small answers only."""
    req = urllib.request.Request(
        f"{base}/{name}", data=json.dumps(args).encode(), method="POST", headers={"Content-Type": "application/json", "User-Agent": "testballoon-dashboard"}
    )
    try:
        with opener.open(req, timeout=10) as resp:
            answer = json.loads(resp.read(MAX_BYTES).decode("utf-8"))
        if not isinstance(answer["status"], str):
            raise ValueError
        return answer
    except Exception as exc:  # noqa: BLE001 — whatever went wrong, the answer is unusable
        raise Unreachable(type(exc).__name__) from None


# --- state ---------------------------------------------------------------------------------------------------


def _read(conn, name):
    with conn.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = %s", (name,))
        row = cur.fetchone()
    conn.commit()
    return json.loads(row[0]) if row else {}


def _write(conn, name, value):
    with conn.cursor() as cur:
        if value:
            cur.execute("INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (name, json.dumps(value)))
        else:
            cur.execute("DELETE FROM dash_kv WHERE k = %s", (name,))
    conn.commit()


def _change(conn, name, same, **changes):
    """Update a record unless it was replaced while a call was running."""
    now = _read(conn, name)
    if now and all(now.get(k) == v for k, v in same.items()):
        _write(conn, name, {**now, **changes})


def public(conn, base, managed):
    """What the settings page shows. The key never leaves the server."""
    reg = {} if managed else _read(conn, "registration")
    return {
        "available": bool(base),
        "url": base,
        "managed": managed,
        "state": reg.get("state", ""),
        "uuid": reg.get("uuid", ""),
        "form": reg.get("form", {}),
        "move": reg.get("move", ""),
        "org_types": list(ORG_TYPES),
        "usage": bool(_read(conn, "usage")),
    }


def set_usage(conn, on, now):
    """Consent to the usage data. Switching it off forgets everything that was not sent yet."""
    if not on:
        _write(conn, "usage", {})
    elif not _read(conn, "usage"):
        # The first report waits for a random time, so it cannot be matched with a registration.
        _write(conn, "usage", {"since": now, "notice": NOTICE, "sent_to": now, "next": now + random.uniform(DAY, 7 * DAY)})


def _clean(data):
    out, errors = {}, {}
    for name, limit in FIELDS.items():
        out[name] = str(data.get(name) or "").strip()
        if not out[name]:
            errors[name] = "required"
        elif len(out[name]) > limit or any(ord(c) < 32 for c in out[name]):
            errors[name] = "invalid"
    if "email" not in errors and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s.]+", out["email"]):
        errors["email"] = "invalid"
    out["orgtype"], out["country"] = str(data.get("orgtype") or ""), str(data.get("country") or "")
    if out["orgtype"] not in ORG_TYPES:
        errors["orgtype"] = "required"
    if not re.fullmatch(r"[A-Z]{2}", out["country"]):
        errors["country"] = "required"
    move = str(data.get("move") or "").strip().lower()
    if move and not _UUID.fullmatch(move):
        errors["move"] = "invalid"
    return out, move, errors


def register(conn, ask, data, system, now):
    """Send the form. system: address, edition, version. Returns {status: ok | invalid | failed, errors | reason}."""
    form, move, errors = _clean(data)
    if urlsplit(system["address"]).scheme != "https":
        return {"status": "failed", "reason": "https"}
    if errors:
        return {"status": "invalid", "errors": errors}
    old = _read(conn, "registration")
    if old.get("state") == "confirmed":
        return {"status": "ok"}
    # Kept before the call: after a timeout the next try is the same registration, not a second one.
    reg = {"key": old.get("key") or "tbr_" + secrets.token_urlsafe(32), "state": old.get("state", ""), "uuid": old.get("uuid", ""), "form": form, "move": move}
    _write(conn, "registration", reg)
    lang = str(data.get("lang") or "")[:2]  # any language; the other side falls back to English
    try:
        got = ask("register", {"key": reg["key"], **form, **system, "lang": lang, "notice": NOTICE, "move": move})
    except Unreachable:
        return {"status": "failed", "reason": "unreachable"}
    if got["status"] != "ok":
        reason = got.get("reason")
        return {"status": "failed", "reason": reason if reason in ("invalid", "rate_limited", "mail_failed") else "unreachable"}
    _write(conn, "registration", {**reg, "state": "pending", "uuid": str(got.get("uuid") or ""), "sent": system, "since": now, "tried": now})
    if data.get("usage") is True:
        set_usage(conn, True, now)
    return {"status": "ok"}


def unregister(conn, ask):
    """Delete the registration at our side first, then here. It also ends the consent to the usage data."""
    reg = _read(conn, "registration")
    if reg:
        try:
            if ask("unregister", {"key": reg["key"]})["status"] != "ok":
                raise Unreachable
        except Unreachable:
            return {"status": "failed", "reason": "unreachable"}
    _write(conn, "registration", {"form": reg["form"]} if reg.get("form") else {})
    set_usage(conn, False, 0)
    return {"status": "ok"}


# --- background ----------------------------------------------------------------------------------------------


def _sync_due(reg, system, now):
    waited = now - reg.get("tried", 0)
    if reg["state"] == "pending":
        return waited >= (120 if now - reg.get("since", 0) < HOUR else HOUR)
    return waited >= (HOUR if reg.get("sent") != system or reg.get("failed") else 7 * DAY)


def sync(conn, ask, system, now):
    """Report a new address, edition or version and learn whether the registration is confirmed."""
    reg = _read(conn, "registration")
    if not reg.get("state"):
        return
    system = {**system, "address": system["address"] or reg["sent"]["address"]}
    if not _sync_due(reg, system, now):
        return
    same = {"key": reg["key"]}
    try:
        got = ask("sync", {"key": reg["key"], **system})
    except Unreachable:
        got = {"status": ""}
    if got["status"] in ("pending", "confirmed"):
        _change(conn, "registration", same, state=got["status"], uuid=str(got.get("uuid") or reg["uuid"]), sent=system, tried=now, failed=False)
    elif got["status"] == "unknown":  # expired or deleted: the form again
        if _read(conn, "registration").get("key") == reg["key"]:
            _write(conn, "registration", {"form": reg["form"]})
            set_usage(conn, False, now)
    else:
        _change(conn, "registration", same, tried=now, failed=True)


def _range(steps, value):
    if type(value) is not int or value < 1:
        return None
    return next((name for top, name in steps if value <= top), None)


def job_values(kind, params, automatic, cloud):
    """(field, value) pairs of one run, only from the fixed lists."""
    out = [("runs", ""), ("start", "automatic" if automatic else "manual"), ("place", "cloud" if cloud else "own")]
    if kind == "accessibility":
        out.append(("preset", params.get("preset") or "wcag21aa"))
    elif kind == "lighthouse":
        out.append(("device", params.get("form_factor") or "mobile"))
        picked = params.get("categories") or CATEGORIES
        out += [("category", c) for c in CATEGORIES if c in picked]
        out.append(("budgets", "yes" if params.get("budgets") else "no"))
    elif kind == "performance":
        out.append(("users", _range(USERS, params.get("threads"))))
        seconds = params.get("duration")
        out.append(("minutes", _range(MINUTES, -(-seconds // 60) if type(seconds) is int else None)))
        out += [("zone", z) for z in ZONES if z in (params.get("zones") or [])]
        out.append(("flow", "recording" if params.get("plan") else "address"))
    allowed = {"preset": PRESETS, "device": ("mobile", "desktop")}
    return [(f, v) for f, v in out if v is not None and v in allowed.get(f, (v,))]


def usage_counts(conn, start, end):
    """Sums of the runs created in that time. Reads neither address, name nor result."""
    sums = {}
    with conn.cursor() as cur:
        cur.execute(
            "SELECT kind, params, created_by = 'unattended', engine_jti IS NOT NULL FROM runner_job "
            "WHERE created_at > to_timestamp(%s) AND created_at <= to_timestamp(%s)",
            (start, end),
        )
        for job_kind, params, automatic, cloud in cur.fetchall():
            kind = KINDS.get(job_kind)
            params = params if isinstance(params, dict) else json.loads(params or "{}")
            for field, value in job_values(kind, params, automatic, cloud) if kind else ():
                sums[kind, field, value] = sums.get((kind, field, value), 0) + 1
    conn.commit()
    return [{"kind": k, "field": f, "value": v, "amount": n} for (k, f, v), n in sorted(sums.items())]


def send_usage(conn, ask, edition, now):
    usage = _read(conn, "usage")
    if not usage or now < usage["next"]:
        return
    counts = usage_counts(conn, usage["sent_to"], now)
    try:
        sent = not counts or ask("usage", {"edition": edition, "counts": counts})["status"] == "ok"
    except Unreachable:
        sent = False
    pause = random.uniform(6 * DAY, 8 * DAY) if sent else 6 * HOUR
    _change(conn, "usage", {"since": usage["since"]}, next=now + pause, sent_to=now if sent else usage["sent_to"])


def tick(conn, ask, system, managed, now):
    if not managed:
        sync(conn, ask, system, now)
    send_usage(conn, ask, system["edition"], now)
