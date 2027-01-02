"""The weekly test: one saved appointment that starts a run without anybody at the dashboard.

A job looks every 30 s for an appointment that began less than WINDOW_S ago. It is claimed in the database before the start, so it
runs at most once. One that passed while the dashboard was off is made up for within that window, a later one waits a week.
"""

import re
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

import speclib

EVERY_S = 30
WINDOW_S = 6 * 3600
RETRY_S = 540  # a missed proof of the domain is asked for again this long after the appointment
KINDS = ("set", "qa", "security", "accessibility", "lighthouse")
FIELDS = ("kind", "spec_uuid", "domain", "day", "at", "tz", "enabled")


class Invalid(Exception):
    """A bad field; str() is its name."""


def zone(name):
    try:
        return ZoneInfo(str(name))
    except Exception:  # noqa: BLE001 - unknown or malformed names
        raise Invalid("tz") from None


def due_slot(day, at, tz, now):
    """The appointment (UTC) that began within the last WINDOW_S seconds, or None. `now` is an aware datetime."""
    local = now.astimezone(zone(tz))
    for back in (0, 1):  # the window of a late hour reaches into the next day
        date = local.date() - timedelta(days=back)
        if date.isoweekday() == day:
            slot = datetime.combine(date, time.fromisoformat(at), local.tzinfo).astimezone(UTC)
            if 0 <= (now - slot).total_seconds() < WINDOW_S:
                return slot
    return None


def clean(body, domains, specs):
    """The checked fields of a save request; Invalid names the first bad one."""
    kind = body.get("kind")
    if kind not in KINDS:
        raise Invalid("kind")
    spec_uuid = body.get("spec_uuid") if kind == "qa" else ""
    if kind == "qa" and spec_uuid not in [s["uuid"] for s in specs]:
        raise Invalid("spec_uuid")
    if body.get("domain") not in domains:
        raise Invalid("domain")
    if kind == "qa" and next(s["site"] for s in specs if s["uuid"] == spec_uuid) not in ("", body["domain"]):
        raise Invalid("spec_uuid")
    day = body.get("day")
    if type(day) is not int or not 1 <= day <= 7:
        raise Invalid("day")
    at = str(body.get("at") or "")
    if not re.fullmatch(r"([01][0-9]|2[0-3]):[0-5][0-9]", at):
        raise Invalid("at")
    tz = str(body.get("tz") or "")
    zone(tz)
    return {"kind": kind, "spec_uuid": spec_uuid, "domain": body["domain"], "day": day, "at": at, "tz": tz, "enabled": body.get("enabled") is not False}


def specs(conn):
    """The saved tests that can run: load tests need somebody who confirms them."""
    return [{"uuid": s["uuid"], "name": s["name"], "site": speclib.site_of(s)} for s in sorted(speclib.list_specs(conn), key=lambda s: s["name"])]


def get(conn):
    """The plan, None without one. last_slot (Unix seconds) only once an appointment has passed."""
    with conn.cursor() as cur:
        cur.execute(f"SELECT {', '.join(FIELDS)}, last_run_uuid, last_reason, extract(epoch FROM last_slot)::bigint FROM weekly_run")
        row = cur.fetchone()
    if not row:
        return None
    plan = dict(zip((*FIELDS, "last_run_uuid", "last_reason", "last_slot"), row))
    if not (plan["last_run_uuid"] or plan["last_reason"]):
        plan["last_slot"] = None
    return plan


def save(conn, row, by):
    """Create or replace the plan. last_slot = now: a time that has just passed counts from next week on."""
    sets = ", ".join(f"{f} = EXCLUDED.{f}" for f in FIELDS)
    with conn, conn.cursor() as cur:
        cur.execute(
            f"INSERT INTO weekly_run ({', '.join(FIELDS)}, created_by, last_slot) VALUES ({', '.join(['%s'] * len(FIELDS))}, %s, now()) "
            f"ON CONFLICT (id) DO UPDATE SET {sets}, last_slot = now(), last_run_uuid = '', last_reason = '', updated_at = now()",
            [*(row[f] for f in FIELDS), str(by)[:64]],
        )


def delete(conn):
    with conn, conn.cursor() as cur:
        cur.execute("DELETE FROM weekly_run")
        return bool(cur.rowcount)


def claim(conn, now=None):
    """The plan when its appointment is due, and only for one caller; None otherwise."""
    plan = get(conn)
    slot = due_slot(plan["day"], plan["at"], plan["tz"], now or datetime.now(UTC)) if plan and plan["enabled"] else None
    if not slot:
        return None
    with conn, conn.cursor() as cur:
        # The fields again: a change since the read above has its own appointment.
        cur.execute(
            "UPDATE weekly_run SET last_slot = %s, last_run_uuid = '', last_reason = '' "
            "WHERE enabled AND (last_slot IS NULL OR last_slot < %s) AND (day, at, tz) = (%s, %s, %s)",
            (slot, slot, plan["day"], plan["at"], plan["tz"]),
        )
        return {**plan, "slot": slot} if cur.rowcount else None


def retry(conn, slot, now=None):
    """Make an appointment due again that failed for a reason which may pass. Only while it is young, then the reason stands."""
    if ((now or datetime.now(UTC)) - slot).total_seconds() < RETRY_S:
        with conn, conn.cursor() as cur:
            cur.execute("UPDATE weekly_run SET last_slot = NULL WHERE last_slot = %s AND last_run_uuid = ''", (slot,))


def note(conn, slot, run_uuid, reason):
    """What came of an appointment, unless the plan was changed since."""
    with conn, conn.cursor() as cur:
        cur.execute("UPDATE weekly_run SET last_run_uuid = %s, last_reason = %s WHERE last_slot = %s", (run_uuid, reason, slot))
