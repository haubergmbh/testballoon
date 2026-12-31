"""Delete runs for good and keep a short record of them.

The dashboard deletes the rows. Screenshots and traces go a little later: only the ingest may write to that volume, sweep()
runs there. A run on the record never comes back, a late result of it is refused.
"""

import os
import re
import shutil
import threading
import time
from urllib.parse import urlsplit

import runnerq

MAX_RUNS = 200  # per request
LIST_LIMIT = 500
NAME_DAYS = 90  # after that the record no longer says who deleted the run
SWEEP_S = 20
_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
_NO_RUN = ("branding", "traces")  # other folders on the volume of the screenshots
_BY_RUN = ("sqa_findings", "sqa_screenshot", "sqa_annotation", "sqa_trace", "sqa_ai_eval", "run_start", "runner_job", "qa_runs")
_COLS = ("run_uuid", "suite", "test_name", "target", "origin", "status", "passed", "failed", "created_at", "duration_ms", "deleted_by", "deleted_at")


class DeleteError(Exception):
    """str() is a fixed code, safe to show."""


def clean_ids(value):
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_RUNS or not all(isinstance(r, str) and _ID_RE.fullmatch(r) for r in value):
        raise DeleteError("delete_bad_runs")
    return sorted(set(value))


def bare_address(url):
    """An address without what may be personal or secret: login, query and fragment."""
    text = str(url or "").strip()
    try:
        parts = urlsplit(text if "://" in text else "//" + text)
        host = parts.netloc.rsplit("@", 1)[-1]
    except ValueError:
        return ""
    return ((parts.scheme + "://" if parts.scheme else "") + host + parts.path)[:1000]


def _sort(cur, uuids):
    """(ended, open) of the runs that exist, both sorted. The jobs stay locked until the end of the transaction."""
    cur.execute("SELECT run_uuid, status FROM runner_job WHERE run_uuid = ANY(%s) ORDER BY run_uuid FOR UPDATE", (uuids,))
    jobs = dict(cur.fetchall())
    cur.execute("SELECT DISTINCT run_uuid FROM qa_runs WHERE run_uuid = ANY(%s)", (uuids,))
    known = set(jobs) | {r[0] for r in cur.fetchall()}
    running = {u for u, status in jobs.items() if status in runnerq.OPEN}
    return sorted(known - running), sorted(running)


_COMPARES = "run_uuids ?| %s::text[]"


def preview(conn, uuids, plugins=()):
    """What delete() would do: {runs, open, compares, stays}; stays = files that lie where we cannot delete them."""
    uuids = clean_ids(uuids)
    with conn, conn.cursor() as cur:
        ended, running = _sort(cur, uuids)
        cur.execute(f"SELECT count(*) FROM sqa_compare WHERE {_COMPARES}", (ended,))
        return {
            "runs": len(ended),
            "open": len(running),
            "compares": cur.fetchone()[0],
            "stays": sum(int(stays(cur, ended) or 0) for _, stays in plugins if stays),
        }


def delete(conn, uuids, who, suites=None, plugins=()):
    """Delete the runs that have ended, all or none of them; {deleted, open}.

    who: goes on the record. suites: {kind of job: suite} for runs without a result. plugins: [(delete(cur, uuids), stays)].
    """
    uuids = clean_ids(uuids)
    with conn, conn.cursor() as cur:
        for u in uuids:  # the ingest writes a run under the same lock
            cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (u,))
        ended, running = _sort(cur, uuids)
        for u in ended:
            _record(cur, u, who, suites or {})
        cur.execute(f"DELETE FROM sqa_compare WHERE {_COMPARES} RETURNING uuid", (ended,))
        cur.execute("DELETE FROM sqa_ai_eval WHERE compare_uuid = ANY(%s)", ([r[0] for r in cur.fetchall()],))
        for remove, _ in plugins:
            remove(cur, ended)
        cur.execute("UPDATE sqa_spec SET lastrun_task_uuid = NULL WHERE lastrun_task_uuid = ANY(%s)", (ended,))
        for table in _BY_RUN:  # the live values and steps go with the job, the chat with its evaluation
            cur.execute(f"DELETE FROM {table} WHERE run_uuid = ANY(%s)", (ended,))
    return {"deleted": len(ended), "open": len(running)}


def _record(cur, run_uuid, who, suites):
    cur.execute(
        "SELECT suite, target, coalesce(origin, 'manual'), coalesce(status, ''), passed, failed, created_at, duration_ms FROM qa_runs "
        "WHERE run_uuid = %s ORDER BY id LIMIT 1",
        (run_uuid,),
    )
    run = cur.fetchone()
    cur.execute(
        "SELECT j.kind, j.target_url, coalesce(s.origin, 'manual'), j.status, NULL::int, NULL::int, j.created_at, "
        "(extract(epoch FROM j.finished_at - j.started_at) * 1000)::bigint, j.params->>'name' "
        "FROM runner_job j LEFT JOIN run_start s ON s.run_uuid = j.run_uuid WHERE j.run_uuid = %s",
        (run_uuid,),
    )
    job = cur.fetchone()
    suite, target, *rest = run or job[:8]
    if not run:
        suite = suites.get(suite, suite)
    cur.execute(
        "INSERT INTO run_deleted (run_uuid, suite, target, origin, status, passed, failed, created_at, duration_ms, test_name, deleted_by) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (run_uuid) DO UPDATE "  # an import brought it back
        "SET deleted_by = excluded.deleted_by, deleted_at = now(), files_gone = false",
        (run_uuid, suite or "", bare_address(target), *rest, ((job and job[8]) or "")[:200], str(who)[:255]),
    )


def is_deleted(cur, run_uuid):
    """For whoever stores something about a run, in the same transaction; waits for a deletion that is under way. Commit also when
    it is true: a file that came along is then removed by the next sweep."""
    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (run_uuid,))
    cur.execute("UPDATE run_deleted SET files_gone = false WHERE run_uuid = %s RETURNING 1", (run_uuid,))
    return cur.fetchone() is not None


def deleted_among(conn, uuids):
    with conn, conn.cursor() as cur:
        cur.execute("SELECT run_uuid FROM run_deleted WHERE run_uuid = ANY(%s)", (list(uuids),))
        return {r[0] for r in cur.fetchall()}


def list_deleted(conn):
    """The record, newest first."""
    with conn, conn.cursor() as cur:
        cur.execute(f"SELECT {', '.join(_COLS)} FROM run_deleted ORDER BY deleted_at DESC, run_uuid LIMIT %s", (LIST_LIMIT,))
        return [{k: v.isoformat() if hasattr(v, "isoformat") else v for k, v in zip(_COLS, row)} for row in cur.fetchall()]


def sweep(conn, roots):
    """Remove the files of deleted runs and names that are old enough. Returns the number of runs whose files are gone."""
    with conn, conn.cursor() as cur:
        cur.execute("UPDATE run_deleted SET deleted_by = '' WHERE deleted_by <> '' AND deleted_at < now() - make_interval(days => %s)", (NAME_DAYS,))
        cur.execute("SELECT run_uuid FROM run_deleted WHERE NOT files_gone ORDER BY deleted_at LIMIT 500")
        waiting = [r[0] for r in cur.fetchall()]
    done = 0
    for run_uuid in waiting:
        folder = run_uuid.strip("_")  # as the ingest names it (safe_name)
        if _ID_RE.fullmatch(run_uuid) and folder not in _NO_RUN:
            for root in roots:
                path = os.path.join(root, folder)
                if os.path.isdir(path) and not os.path.islink(path):
                    shutil.rmtree(path)
        with conn, conn.cursor() as cur:
            cur.execute("UPDATE run_deleted SET files_gone = true WHERE run_uuid = %s", (run_uuid,))
        done += 1
    return done


def start_sweeper(connect, roots):
    def loop():
        while True:
            try:
                conn = connect()
                try:
                    sweep(conn, roots)
                finally:
                    conn.close()
            except Exception as exc:  # noqa: BLE001 — the next round tries again
                print(f"files of deleted runs not removed: {type(exc).__name__}", flush=True)
            time.sleep(SWEEP_S)

    threading.Thread(target=loop, daemon=True, name="run-files").start()
