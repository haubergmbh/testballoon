"""All results in one JSON file, for other programs: runs with their findings, checks, AI evaluations and notes, plus the
monitoring. No pictures, traces, saved tests, settings or passwords; the dashboard cannot read the file back.

Hidden entries are in it and marked as hidden. The runs are written in portions, so the size of the memory does not matter.
"""

import datetime
import decimal
import json

import ignorelib

FORMAT = "testballoon-results"
FORMAT_VERSION = 1
PORTION = 100
RUN = "run_uuid, created_at, target, suite, stage, status, passed, failed, skipped, duration_ms, origin, kpis, tool_meta, checks, hidden"
# Key in the run -> (columns, table, condition). Every table has run_uuid and id.
PARTS = {
    "findings": ("tool, severity, name, url, reference, detail, cwe, cve, cvss, owasp, hidden", "sqa_findings", "true"),
    "ai_evaluations": ("verdict, summary_md, model, hidden, created_at", "sqa_ai_eval", "mode = 'evaluate'"),
    "notes": ("group_key AS page, note_html, updated_at", "sqa_annotation", "coalesce(note_html, '') <> ''"),
}
MONITOR_PARTS = {
    "days": ("day, span_s, down_s, checks, good, ms_sum, ms_max", "monitor_day", "day"),
    "outages": ("started_at, confirmed_at, ended_at, recovered, reason", "monitor_outage", "started_at"),
}


def _default(value):
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if isinstance(value, decimal.Decimal):
        return float(value)
    raise TypeError(type(value).__name__)


def _json(value):
    return json.dumps(value, ensure_ascii=False, default=_default)


def _rows(conn, sql, params=()):
    with conn.cursor() as cur:
        cur.execute(sql, params)
        names = [d[0] for d in cur.description]
        return [dict(zip(names, r)) for r in cur.fetchall()]


def _runs(conn, clean_note):
    last = 0
    while rows := _rows(conn, f"SELECT id, {RUN}, {ignorelib.run_sql()} FROM qa_runs WHERE id > %s ORDER BY id LIMIT %s", (last, PORTION)):
        last = rows[-1]["id"]
        uuids = [r["run_uuid"] for r in rows if r["run_uuid"]]
        parts = {
            key: _rows(conn, f"SELECT run_uuid, {cols} FROM {table} WHERE run_uuid = ANY(%s) AND {cond} ORDER BY id", (uuids,))
            for key, (cols, table, cond) in PARTS.items()
        }
        for row in rows:
            run = ignorelib.adjust_run(row)
            del run["id"]
            for key, found in parts.items():
                run[key] = [{k: v for k, v in f.items() if k != "run_uuid"} for f in found if f["run_uuid"] == run["run_uuid"]]
            for entry in run["notes"]:
                entry["note_html"] = clean_note(entry["note_html"])
            yield run


def _monitoring(conn):
    for check in _rows(conn, "SELECT id, domain, path, name, interval_s, slow_ms, paused, created_at FROM monitor_check ORDER BY id"):
        number = check.pop("id")
        for key, (cols, table, order) in MONITOR_PARTS.items():
            check[key] = _rows(conn, f"SELECT {cols} FROM {table} WHERE check_id = %s ORDER BY {order}", (number,))
        yield check


def write(conn, out, version, clean_note=lambda html: html, now=None):
    """Write the file to a text file object; returns the number of runs. clean_note: takes unsafe HTML out of a note."""
    conn.set_session(isolation_level="REPEATABLE READ", readonly=True)  # one state for all parts
    now = now or datetime.datetime.now(datetime.UTC)
    head = _json({"format": FORMAT, "format_version": FORMAT_VERSION, "dashboard_version": version, "exported_at": now.isoformat(timespec="seconds")})
    count = 0
    out.write(head[:-1])
    for key, items in (("runs", _runs(conn, clean_note)), ("monitoring", _monitoring(conn))):
        out.write(f', "{key}": [')
        for n, item in enumerate(items):
            out.write((",\n" if n else "\n") + _json(item))
            count += key == "runs"
        out.write("\n]")
    out.write("}\n")
    return count
