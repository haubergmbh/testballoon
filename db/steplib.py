"""Live log of a run: the steps a runner reports while a test runs.

The runner removes passwords, tokens and login links before it sends a step (runner/lib/steps.mjs). Here only known
codes and fields of limited length get in; the texts are up to the frontend.
"""

import json
import re

import loadlib

CODES = ("login", "page", "closed", "error", "test", "retry", "failed", "shot", "certificate", "redirect", "zap", "nuclei", "find", "late", "upload")
TEXT_MAX = {"page": 300, "title": 200, "role": 64, "device": 32}
BATCH_MAX = 1000
KEEP_STEPS = 500  # the newest of a run
KEEP_DAYS = 7  # only for tests that ended well; a stopped or failed one keeps its log until it is deleted
N_MAX = 1_000_000
# What each source of a load test says: its start, the numbers so far, the result or why there is none.
LOAD_CODES = ("load", "loadnow", "loadend", "loadfailed")
LOAD_NUMBERS = ("users", "seconds", "connect_ms", "t", "requests", "errors", "avg_ms", "p95_ms")
LOAD_REASONS = ("certificate", "plan", "empty", "upload")
LOAD_IMAGE = re.compile(r"[\w.-]{1,32}")


class StepError(Exception):
    """str() is a fixed code."""


def _number(value):
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value <= N_MAX


def clean(raw):
    """(n, step) of one reported step, or None."""
    if not isinstance(raw, dict) or not _number(raw.get("n")) or raw.get("step") not in CODES:
        return None
    out = {"step": raw["step"]}
    for key, most in TEXT_MAX.items():
        text = "".join(c for c in raw[key] if c.isprintable())[:most] if isinstance(raw.get(key), str) else ""
        if text:
            out[key] = text
    out.update({key: raw[key] for key in ("i", "of") if _number(raw.get(key))})
    return raw["n"], out


def save(conn, run_uuid, steps):
    """Store steps, sent twice they count once; only the newest KEEP_STEPS of a run stay. Returns how many were valid."""
    if not isinstance(steps, list) or len(steps) > BATCH_MAX:
        raise StepError("bad_steps")
    rows = [r for r in map(clean, steps) if r]
    with conn.cursor() as cur:
        for n, step in rows:
            cur.execute("INSERT INTO run_step (run_uuid, n, step) VALUES (%s, %s, %s::jsonb) ON CONFLICT DO NOTHING", (run_uuid, n, json.dumps(step)))
        cur.execute(
            "DELETE FROM run_step WHERE run_uuid = %s AND n <= (SELECT max(n) FROM run_step WHERE run_uuid = %s) - %s", (run_uuid, run_uuid, KEEP_STEPS)
        )
        if any(n == 1 for n, _ in rows):  # once per run is often enough
            cur.execute(
                "DELETE FROM run_step s USING runner_job j WHERE j.run_uuid = s.run_uuid AND j.status = 'done' AND s.at < now() - make_interval(days => %s)",
                (KEEP_DAYS,),
            )
    conn.commit()
    return len(rows)


def clean_load(raw, source):
    """(k, step) of one step of a source, k = its number there; None when it is not one."""
    if not isinstance(raw, dict) or not _number(raw.get("n")) or raw.get("step") not in LOAD_CODES:
        return None
    out = {"step": raw["step"], "source": source, "k": raw["n"]}
    out.update({key: raw[key] for key in LOAD_NUMBERS if type(raw.get(key)) is int and 0 <= raw[key] < 2**31})
    if raw.get("why") in LOAD_REASONS:
        out["why"] = raw["why"]
    if isinstance(raw.get("image"), str) and LOAD_IMAGE.fullmatch(raw["image"]):
        out["image"] = raw["image"]
    return out["k"], out


def save_load(conn, run_uuid, source, steps, params):
    """Store the steps of one source of a load test. All sources share the numbers of the run, so they take turns; sent twice they
    count once."""
    if source not in loadlib.sources(params) or not isinstance(steps, list) or len(steps) > BATCH_MAX:
        raise StepError("bad_steps")
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM runner_job WHERE run_uuid = %s FOR UPDATE", (run_uuid,))
        cur.execute("SELECT coalesce(max((step->>'k')::int), 0) FROM run_step WHERE run_uuid = %s AND step->>'source' = %s", (run_uuid, source))
        last = cur.fetchone()[0]
        rows = [step for k, step in sorted(filter(None, (clean_load(s, source) for s in steps)), key=lambda r: r[0]) if k > last]
        for step in rows:
            cur.execute(
                "INSERT INTO run_step (run_uuid, n, step) SELECT %s, coalesce(max(n), 0) + 1, %s::jsonb FROM run_step WHERE run_uuid = %s",
                (run_uuid, json.dumps(step), run_uuid),
            )
        cur.execute(
            "DELETE FROM run_step WHERE run_uuid = %s AND n <= (SELECT max(n) FROM run_step WHERE run_uuid = %s) - %s", (run_uuid, run_uuid, KEEP_STEPS)
        )
    conn.commit()
    return len(rows)


def save_waits(conn, job_uuid, places):
    """What a waiting load test waits for, one step per change of a location. places: as in cloudlib.Engine.places_of()."""
    with conn.cursor() as cur:
        cur.execute("SELECT run_uuid FROM runner_job WHERE uuid = %s", (job_uuid,))
        run_uuid = cur.fetchone()[0]
        cur.execute(
            "SELECT DISTINCT ON (step->>'zone') step FROM run_step WHERE run_uuid = %s AND step->>'step' = 'wait' ORDER BY step->>'zone', n DESC", (run_uuid,)
        )
        known = {step["zone"]: step for (step,) in cur.fetchall()}
        for place in places:
            step = {"step": "wait", **place}
            if known.get(place["zone"]) != step:
                cur.execute(
                    "INSERT INTO run_step (run_uuid, n, step) SELECT %s, coalesce(max(n), 0) + 1, %s::jsonb FROM run_step WHERE run_uuid = %s",
                    (run_uuid, json.dumps(step), run_uuid),
                )
        cur.execute(
            "DELETE FROM run_step WHERE run_uuid = %s AND n <= (SELECT max(n) FROM run_step WHERE run_uuid = %s) - %s", (run_uuid, run_uuid, KEEP_STEPS)
        )
    conn.commit()


def read(conn, run_uuid, after=0):
    """The steps with a number above `after`, oldest first: [{"n", "at", "step", ...}]."""
    with conn.cursor() as cur:
        cur.execute("SELECT n, extract(epoch FROM at), step FROM run_step WHERE run_uuid = %s AND n > %s ORDER BY n", (str(run_uuid), int(after)))
        return [{**step, "n": n, "at": int(at)} for n, at, step in cur.fetchall()]
