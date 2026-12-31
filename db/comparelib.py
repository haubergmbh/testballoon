"""Saved run comparisons. The first run of a comparison is its baseline.

Pure validation plus DB functions on an open psycopg2 connection; every write commits.
"""

import json
import re
import uuid as uuidlib

import ailib

SECTIONS = ("smoke", "load", "security", "accessibility", "lighthouse")
MIN_RUNS, MAX_RUNS = 2, 5
MAX_NAME = 120
LIST_LIMIT = 200
_ID_RE = re.compile(r"[A-Za-z0-9._-]{1,64}")
_COLS = "uuid, section, name, run_uuids, hidden, created_at, updated_at"
_EVAL_COLS = "id, verdict, summary_md, model, tokens_in, tokens_out, hidden, created_at"


class CompareError(Exception):
    """A fixed code, safe to show."""


def clean_name(value):
    name = " ".join(str(value or "").split())
    if not name or len(name) > MAX_NAME:
        raise CompareError("compare_bad_name")
    return name


def clean_runs(value):
    if (
        not isinstance(value, list)
        or not MIN_RUNS <= len(value) <= MAX_RUNS
        or len(set(map(str, value))) != len(value)
        or not all(isinstance(r, str) and _ID_RE.fullmatch(r) for r in value)
    ):
        raise CompareError("compare_bad_runs")
    return value


def _dicts(cur):
    names = [c[0] for c in cur.description]
    return [dict(zip(names, row)) for row in cur.fetchall()]


def list_compares(conn, section, include_hidden=False):
    """Newest first, each with the number of visible AI evaluations."""
    with conn, conn.cursor() as cur:
        cur.execute(
            f"SELECT {_COLS}, (SELECT count(*) FROM sqa_ai_eval e WHERE e.compare_uuid = c.uuid "
            "AND NOT e.hidden) AS evals FROM sqa_compare c WHERE section = %s AND (%s OR NOT hidden) "
            "ORDER BY created_at DESC, id DESC LIMIT %s",
            (section, bool(include_hidden), LIST_LIMIT),
        )
        return _dicts(cur)


def get_compare(conn, compare_uuid):
    """The comparison with its AI evaluations (newest first), or None."""
    with conn, conn.cursor() as cur:
        cur.execute(f"SELECT {_COLS} FROM sqa_compare WHERE uuid = %s", (str(compare_uuid),))
        rows = _dicts(cur)
        if not rows:
            return None
        cur.execute(f"SELECT {_EVAL_COLS} FROM sqa_ai_eval WHERE compare_uuid = %s AND NOT hidden ORDER BY created_at DESC, id DESC", (str(compare_uuid),))
        return {**rows[0], "evals": _dicts(cur)}


def save(conn, section, name, runs, compare_uuid="", created_by=""):
    """Create, rename or re-base a comparison; returns its uuid.

    An evaluated comparison keeps its runs: other runs or another baseline make a new one. The same runs in the same
    order are stored once per section.
    """
    name, runs = clean_name(name), clean_runs(runs)
    if section not in SECTIONS:
        raise CompareError("compare_bad_section")
    packed = json.dumps(runs)
    with conn, conn.cursor() as cur:
        cur.execute("LOCK TABLE sqa_compare IN SHARE ROW EXCLUSIVE MODE")  # two tabs must not store it twice
        cur.execute("SELECT count(DISTINCT run_uuid) FROM qa_runs WHERE run_uuid = ANY(%s)", (runs,))
        known = cur.fetchone()[0]
        if compare_uuid:
            cur.execute(
                "SELECT section, run_uuids = %s::jsonb, EXISTS (SELECT 1 FROM sqa_ai_eval e WHERE e.compare_uuid = c.uuid) FROM sqa_compare c WHERE uuid = %s",
                (packed, str(compare_uuid)),
            )
            row = cur.fetchone()
            if not row or row[0] != section:
                raise CompareError("compare_not_found")
            same_runs, evaluated = row[1], row[2]
            if same_runs:  # renaming works even when a run is gone
                cur.execute("UPDATE sqa_compare SET name = %s, updated_at = now() WHERE uuid = %s", (name, str(compare_uuid)))
                return str(compare_uuid)
        if known != len(runs):
            raise CompareError("compare_bad_runs")
        cur.execute("SELECT uuid FROM sqa_compare WHERE section = %s AND run_uuids = %s::jsonb AND NOT hidden LIMIT 1", (section, packed))
        twin = cur.fetchone()
        if twin:
            return twin[0]
        if compare_uuid and not evaluated:
            cur.execute("UPDATE sqa_compare SET name = %s, run_uuids = %s::jsonb, updated_at = now() WHERE uuid = %s", (name, packed, str(compare_uuid)))
            return str(compare_uuid)
        new = str(uuidlib.uuid4())
        cur.execute(
            "INSERT INTO sqa_compare (uuid, section, name, run_uuids, created_by) VALUES (%s, %s, %s, %s::jsonb, %s)",
            (new, section, name, packed, str(created_by)[:64]),
        )
        return new


def add_eval(conn, compare_uuid, task_uuid, res):
    """Store one AI evaluation of a comparison; older ones stay."""
    with conn, conn.cursor() as cur:
        cur.execute("SELECT 1 FROM sqa_compare WHERE uuid = %s FOR SHARE", (str(compare_uuid),))
        if not cur.fetchone():  # deleted with one of its runs while the provider was answering
            raise ailib.AiError("ai_no_compare")
        cur.execute(
            "INSERT INTO sqa_ai_eval (compare_uuid, task_uuid, mode, verdict, summary_md, model, "
            "tokens_in, tokens_out, origin, context) VALUES (%s, %s, 'compare', %s, %s, %s, %s, %s, 'manual', %s) RETURNING id",
            (str(compare_uuid), task_uuid, res["verdict"], res["summary_md"], res["model"], res["tokens_in"], res["tokens_out"], res.get("context")),
        )
        return cur.fetchone()[0]
