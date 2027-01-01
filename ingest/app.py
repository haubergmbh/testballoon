#!/usr/bin/env python3
"""Ingest: takes the results of the runner and writes them to the local Postgres that the dashboard reads.

The runner sends them with a bearer token; the database itself is never exposed. The schema changes only through the
numbered migrations in db/migrations (run at start).

No framework: Python stdlib http.server + psycopg2. Endpoints:
  GET  /health            -> 200 {"status":"ok"}     (no auth; liveness)
  POST /ingest            -> 201 {"ok":true,"id":N}   (Bearer INGEST_TOKEN; body = result_contract JSON)
  POST /screenshot        -> 201 {"ok":true,"id":N}   (Bearer INGEST_TOKEN; one screenshot,
                             body = {run_uuid, kind, page_url, group_key?, width,
                             height, sha256, image_b64, thumb_b64?} — bytes written under SCREENSHOTS_DIR)

Local runner: /ingest, /screenshot and /trace also accept the per-run write token of a RUNNING
runner_job, only for that job's run_uuid (403 otherwise); every other endpoint needs INGEST_TOKEN. Plugins may add more of those (ingest_route).
  POST /live              -> 201 {"ok":true,"taken":N}  (only with the write token of a running load test:
                             body = {run_uuid, zone, samples: [one entry per 2 s]}; any other running test sends its
                             live log instead, {run_uuid, steps: [{n, step, …}]})
A load test sends one /ingest per zone with `load_part`; the run row is the sum of all zones so far (loadlib).
The body of /ingest is the result of the run. Older runners send only the summary, so everything else is optional:
  run_uuid, target, suite, stage, passed, failed, skipped, duration_ms, status,
  artifact_keys[], origin, kpis{}, severity_counts{}, findings_total, findings[]
where each finding is {tool, severity, name|title, url, reference, detail}. Screenshots come separately (/screenshot).

Env: INGEST_TOKEN (required), PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD, SCREENSHOTS_DIR (default /screenshots).
"""

import base64
import contextlib
import hashlib
import hmac
import json
import os
import re
import shutil
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg2

TOKEN = os.environ.get("INGEST_TOKEN", "")
# Endpoints a per-run write token of the local runner may use: results only, never reads/deletes.
RUNNER_PATHS = ("/ingest", "/screenshot", "/trace", "/live")
LIVE_MAX_BYTES = 1024 * 1024
# Largest request per address: what the runner sends at most (LIMITS in runner/src/jobs.mjs), files as base64.
MIB = 1024 * 1024
FILE_MAX_BYTES = {"/screenshot": 15 * MIB, "/trace": 25 * MIB}
BODY_MAX_BYTES = {"/live": LIVE_MAX_BYTES, "/screenshot": 41 * MIB, "/trace": 34 * MIB}
BODY_MAX_DEFAULT = 20 * MIB
FINDINGS_MAX = 5000
# Files of one run: a crawl keeps up to 1000 pages and 350 MB, each with a small preview, plus the failed tests.
RUN_MAX_FILES = 2100
RUN_MAX_BYTES = 700 * MIB
# Screenshots: written here, read by the dashboard from the same volume. s3_key and thumb_key hold the path below it.
SCREENSHOTS_DIR = os.environ.get("SCREENSHOTS_DIR", "/screenshots")
# Playwright traces, on the same volume; the dashboard shows them in its own viewer.
TRACES_DIR = os.environ.get("TRACES_DIR", os.path.join(SCREENSHOTS_DIR, "_traces"))
PG = {
    "host": os.environ.get("PGHOST", "postgres"),
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}

# Finding severity vocabulary.
SEVERITIES = ("critical", "high", "medium", "low", "info")


def _clamp(value, limit):
    """Coerce to a string and cap its length."""
    return str(value if value is not None else "")[:limit]


# A page that looks different from the previous run becomes a finding (tool = visual) that never decides pass or fail.
# Compared are the 64-bit image hashes of capture.mjs; this many different bits count as a change.
VISUAL_CHANGE_THRESHOLD = int(os.environ.get("VISUAL_CHANGE_THRESHOLD", "10") or "10")


def _hamming_hex(a, b):
    """Bit-distance between two equal-length hex pHash strings, or None if either is missing/unparseable."""
    if not a or not b:
        return None
    try:
        return bin(int(str(a), 16) ^ int(str(b), 16)).count("1")
    except (ValueError, TypeError):
        return None


# Allow-listed, redacted tool/version metadata for the dashboard's "Report based on <tool> vX.Y" infobox
# (never free-form — only these known scalar keys are persisted, each clamped).
TOOL_META_KEYS = ("tool", "tool_version", "checkdb", "checkdb_version", "engine", "engine_version")
# Pretty names for the upstream tools self-reported in the contract's `tool_versions` (the REAL version to
# show the user — never our image ref).
TOOL_PRETTY = {
    "playwright": "Playwright",
    "jmeter": "Apache JMeter",
    "zap": "OWASP ZAP",
    "nuclei": "Nuclei",
    "axe_core": "axe-core",
    "axe-core": "axe-core",
    "basecheck": "TestBalloon base check",
    "testballoon-load": "TestBalloon Load",
}


def normalize_tool_meta(data):
    """Return the redacted tool/version snapshot to persist (JSONB), or None.

    Prefers an explicit `tool_meta` object from the runner; falls back to matching flat top-level keys.
    Only allow-listed scalar keys survive, each clamped to 64 chars. The REAL upstream tool + version then
    OVERRIDE from the contract's self-reported `tool_versions` (e.g. {"playwright":"1.55.0"}) so the infobox
    shows the tool version, never our image ref. Pure function → unit-testable.
    """
    meta = data.get("tool_meta")
    if not isinstance(meta, dict):
        meta = data
    out = {}
    for key in TOOL_META_KEYS:
        value = meta.get(key)
        if value is not None and str(value).strip():
            out[key] = _clamp(value, 64)
    tv = data.get("tool_versions")
    if isinstance(tv, dict) and tv:
        name, ver = next(iter(tv.items()))
        if str(ver).strip():
            out["tool"] = TOOL_PRETTY.get(str(name).lower(), str(name))
            out["tool_version"] = _clamp(ver, 64)
    return out or None


def normalize_finding(finding):
    """Normalise one finding dict to the row tuple
    (tool, severity, name, url, reference, detail, cwe, cve, cvss, owasp).

    Validate the severity against the vocabulary,
    default tool/severity, and clamp every string to the DB column width. The typed security fields
    are optional: cwe/cve/owasp clamp to short strings, cvss is a float or None.
    Pure function → unit-testable without a database.
    """
    finding = finding or {}
    severity = str(finding.get("severity") or "info").lower()
    if severity not in SEVERITIES:
        severity = "info"
    cvss = finding.get("cvss")
    try:
        cvss = float(cvss) if cvss is not None and cvss != "" else None
    except (TypeError, ValueError):
        cvss = None
    return (
        _clamp(finding.get("tool") or "", 32),
        severity,
        _clamp(finding.get("name") or finding.get("title") or "", 255),
        _clamp(finding.get("url") or "", 1333),
        _clamp(finding.get("reference") or finding.get("ref") or "", 255),
        _clamp(finding.get("detail") or "", 8192),
        _clamp(finding.get("cwe") or "", 16),
        _clamp(finding.get("cve") or "", 64),
        cvss,
        _clamp(finding.get("owasp") or "", 8),
    )


# Screenshot kinds: page (QA/A11y full-page), evidence (Security, attached to a finding),
# chart (Perf snapshot — reserved). Anything else falls back to 'page'.
SCREENSHOT_KINDS = ("page", "evidence", "chart")


def _int_or_none(value):
    """Coerce to int, or None when absent/non-numeric (nullable numeric columns)."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _screenshot_group_key(screenshot):
    """The cross-run pairing/grouping key: an explicit group_key, else the normalised
    page_url (fragment + trailing slash dropped so the same page pairs across runs), else meta.chart_key, else the name."""
    explicit = screenshot.get("group_key")
    if explicit and str(explicit).strip():
        return _clamp(explicit, 1333)
    url = screenshot.get("page_url")
    if url and str(url).strip():
        norm = str(url).strip().split("#", 1)[0]
        if len(norm) > 1 and norm.endswith("/"):
            norm = norm[:-1]
        return _clamp(norm, 1333)
    meta = screenshot.get("meta")
    if isinstance(meta, dict) and meta.get("chart_key"):
        return _clamp(meta.get("chart_key"), 1333)
    # No page (failure shots of the local runner): the name keeps the shots of one run apart.
    return _clamp(screenshot.get("name") or "", 1333)


def safe_name(value, fallback="page"):
    """A filesystem-safe path component (no traversal): drop the scheme, keep [A-Za-z0-9_.-], cap length.
    Pure → unit-testable. Guarantees no '/', '..', or leading dot survives into a stored path."""
    stripped = re.sub(r"^https?://", "", str(value or ""))
    cleaned = re.sub(r"[^A-Za-z0-9_.-]", "_", stripped)[:80]
    return cleaned.strip("._") or fallback


def unique_name(value, fallback="page"):
    """safe_name() plus a short hash of the full value, so values that only differ in dropped characters
    (long URLs, device prefix) never share a file. Deterministic → a retry replaces its own file."""
    digest = hashlib.sha256(str(value or "").encode()).hexdigest()[:10]
    return f"{safe_name(value, fallback)[:69]}-{digest}"


class TooLarge(Exception):
    """A file or the files of a run are over the limit."""


def _decoded(value, limit):
    """The bytes of a base64 file, refused before decoding when they are over the limit."""
    if not isinstance(value, str):
        raise ValueError("not base64")
    if len(value) > limit * 4 // 3 + 4:
        raise TooLarge
    return base64.b64decode(value)


def _write_files(base, files):
    """Write the files {relative path: bytes} of one run below base, all or none; the same name replaces its file."""
    folder = os.path.join(base, os.path.dirname(next(iter(files))))
    names = {os.path.basename(rel) for rel in files}
    count, size = len(files), sum(len(data) for data in files.values())
    if os.path.isdir(folder):
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.name not in names:
                    count, size = count + 1, size + entry.stat().st_size
    if count > RUN_MAX_FILES or size > RUN_MAX_BYTES:
        raise TooLarge
    os.makedirs(folder, exist_ok=True)
    for rel, data in files.items():
        with open(os.path.join(base, rel), "wb") as fh:
            fh.write(data)


def _remove_files(base, *files):
    for rel in filter(None, files):
        with contextlib.suppress(OSError):
            os.remove(os.path.join(base, rel))


def store_screenshot_files(run_uuid, name, image_b64, thumb_b64):
    """Decode + write the full (and optional thumb) PNG under SCREENSHOTS_DIR/<run>/<name>.png. Returns (rel_full, rel_thumb|None) — the RELATIVE paths stored in the row. Both path
    components are safe_name()'d, so nothing can escape the store dir. Raises on decode/write error."""
    run_dir = safe_name(run_uuid, "run")
    base = unique_name(name)
    rel_full = f"{run_dir}/{base}.png"
    files = {rel_full: _decoded(image_b64, FILE_MAX_BYTES["/screenshot"])}
    rel_thumb = None
    if thumb_b64:
        rel_thumb = f"{run_dir}/{base}.thumb.png"
        files[rel_thumb] = _decoded(thumb_b64, FILE_MAX_BYTES["/screenshot"])
    _write_files(SCREENSHOTS_DIR, files)
    return rel_full, rel_thumb


def trace_rel_path(run_uuid, label):
    """The safe RELATIVE path (under TRACES_DIR) for a run's trace.zip — <run>/<label>-<hash>.zip, both safe_name()'d
    so nothing escapes the store dir. Pure → unit-testable."""
    return f"{safe_name(run_uuid, 'run')}/{unique_name(label, 'trace')}.zip"


def store_trace_file(run_uuid, label, zip_b64):
    """Decode + write a Playwright trace.zip under TRACES_DIR/<run>/<label>.zip.
    Returns the RELATIVE path stored in the row. Raises on decode/write error."""
    rel = trace_rel_path(run_uuid, label)
    _write_files(TRACES_DIR, {rel: _decoded(zip_b64, FILE_MAX_BYTES["/trace"])})
    return rel


def normalize_screenshot(screenshot):
    """Normalise one screenshot dict to the sqa_screenshot row tuple. Pure function →
    unit-testable without a database. `kind` is validated; group_key is derived when absent; page_url/
    thumb_key/sha256/phash/fingerprint collapse empty→None; width/height/finding_id coerce to int|None;
    meta is JSON-encoded when it is a non-empty dict. An integer finding_id is accepted, a finding_ref is not
    resolved.

    Order: (kind, page_url, group_key, s3_key, thumb_key, width, height, sha256, phash, finding_id,
    fingerprint, meta_json)."""
    screenshot = screenshot or {}
    kind = str(screenshot.get("kind") or "page").lower()
    if kind not in SCREENSHOT_KINDS:
        kind = "page"
    meta = screenshot.get("meta")
    meta_json = json.dumps(meta) if isinstance(meta, dict) and meta else None
    return (
        kind,
        _clamp(screenshot.get("page_url") or "", 1333) or None,
        _screenshot_group_key(screenshot),
        _clamp(screenshot.get("s3_key") or "", 1333),
        _clamp(screenshot.get("thumb_key") or "", 1333) or None,
        _int_or_none(screenshot.get("width")),
        _int_or_none(screenshot.get("height")),
        _clamp(screenshot.get("sha256") or "", 128) or None,
        _clamp(screenshot.get("phash") or "", 128) or None,
        _int_or_none(screenshot.get("finding_id")),
        _clamp(screenshot.get("fingerprint") or "", 128) or None,
        meta_json,
    )


def derive_kpis(data, passed, failed):
    """Return the per-run KPI snapshot to persist (JSONB), or None.

    Prefer an explicit `kpis` object from the runner (e.g. performance peak-rps/p95/error%); otherwise
    synthesise a minimal snapshot from the contract (severity_counts + findings_total for scanners, a
    pass_rate for functional suites) so the dashboard has a uniform per-run summary to trend/compare.
    """
    kpis = data.get("kpis")
    if isinstance(kpis, dict) and kpis:
        return kpis
    derived = {}
    if isinstance(data.get("severity_counts"), dict):
        derived["severity_counts"] = data["severity_counts"]
    if data.get("findings_total") is not None:
        derived["findings_total"] = int(data.get("findings_total") or 0)
    total = passed + failed
    if total > 0:
        derived["pass_rate"] = round(passed / total, 4)
    return derived or None


def stopped_pages(kpis, checks):
    """{"checked", "total"} pages of a run its user stopped, None for every other run."""
    crawl = kpis.get("crawl") if isinstance(kpis, dict) else None
    if not isinstance(crawl, dict) or crawl.get("stopped") is not True:
        return None
    pages = kpis.get("pages") or ([] if kpis.get("scores") else None)
    if isinstance(pages, list):  # SEO & speed: the start page is not in the list, which is missing without further pages
        return {"checked": 1 + sum(1 for p in pages if isinstance(p, dict) and (p.get("scores") or p.get("error"))), "total": 1 + len(pages)}
    roles = kpis.get("roles")
    if not checks and isinstance(roles, dict) and isinstance(roles.get("pages"), list):  # capture of all pages: only what was opened
        return {"checked": len(roles["pages"]), "total": len(roles["pages"])}
    checks = checks or []
    return {"checked": len({c["url"] for c in checks if c.get("url") and c["state"] != "skipped"}), "total": len({c["url"] for c in checks if c.get("url")})}


CHECK_STATES = ("ok", "failed", "flaky", "warn", "closed", "skipped")
MAX_CHECKS = 2000  # as in runner/modules/util.mjs
MAX_CHECK_PARTS = 50  # steps or findings of one check


def normalize_checks(checks):
    """The single checks of a run with known fields only, or None. A state we do not know never reads as passed."""
    if not isinstance(checks, list):
        return None
    out = []
    for check in checks[:MAX_CHECKS]:
        if not isinstance(check, dict):
            continue
        row = {"state": check["state"] if check.get("state") in CHECK_STATES else "skipped"}
        for key, limit in (("name", 200), ("url", 2000), ("role", 50), ("device", 50), ("note", 300)):
            if check.get(key):
                row[key] = _clamp(check[key], limit)
        for key in ("ms", "rules"):
            if type(check.get(key)) in (int, float) and 0 <= check[key] < 1e12:
                row[key] = int(check[key])
        if isinstance(check.get("finds"), list):
            row["finds"] = [_clamp(name, 500) for name in check["finds"][:MAX_CHECK_PARTS]]
        if isinstance(check.get("steps"), list):
            row["steps"] = [
                {"name": _clamp(s.get("name"), 200), **({"failed": True} if s.get("failed") else {})}
                for s in check["steps"][:MAX_CHECK_PARTS]
                if isinstance(s, dict)
            ]
        out.append(row)
    return out or None


def connect(retries=30):
    """Connect to Postgres, retrying while the DB container comes up."""
    last = None
    for _ in range(retries):
        try:
            conn = psycopg2.connect(**PG)
            conn.autocommit = True
            return conn
        except Exception as exc:  # noqa: BLE001 — retry any connection error at startup.
            last = exc
            time.sleep(2)
    raise last


SPEC_BATCH_MAX = 16 * 1024 * 1024  # decompressed bytes of one /specs batch


def _db_path_setup():
    """Make the shared db/ modules importable (image layout, then repo layout)."""
    here = os.path.dirname(os.path.abspath(__file__))
    for path in (here, os.path.join(here, "..", "db")):
        if os.path.exists(os.path.join(path, "dbmigrate.py")):
            if path not in sys.path:
                sys.path.insert(0, path)
            break


PLUGINS = None  # set at start (load_plugins)


def run_migrations():
    """Bring the DB schema up to date via the shared numbered migrations (db/)."""
    _db_path_setup()
    import dbmigrate  # noqa: E402 — resolved at start, not at import (tests stub the DB)

    conn = connect()
    try:
        dbmigrate.migrate(conn, plugins=PLUGINS.migrations if PLUGINS else ())
    finally:
        conn.close()


def loadlib_error():
    _db_path_setup()
    import loadlib  # noqa: PLC0415 — shared db/ module

    return loadlib.LoadError


def upsert_run(cur, run_row):
    """Write one run row idempotently per run_uuid and return its id.

    A retried POST /ingest (runner retry, proxy/CDN origin retry) must not create a second run. Within the
    caller's transaction: take a per-run_uuid advisory lock (serialises concurrent retries), update the
    oldest existing row for that run_uuid, or insert when there is none. created_at and the soft-hide
    fields (hidden*) are left untouched on update. An empty run_uuid cannot be matched, so it always inserts
    (legacy behaviour). run_row is the 13-tuple in INSERT column order (run_uuid first).
    """
    run_uuid = run_row[0]
    if run_uuid:
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (run_uuid,))
        cur.execute(
            "UPDATE qa_runs SET target=%s,suite=%s,stage=%s,passed=%s,failed=%s,skipped=%s,"
            "duration_ms=%s,status=%s,artifact_keys=%s,origin=%s,kpis=%s,tool_meta=%s "
            "WHERE id = (SELECT min(id) FROM qa_runs WHERE run_uuid = %s) RETURNING id",
            tuple(run_row[1:]) + (run_uuid,),
        )
        row = cur.fetchone()
        if row:
            return row[0]
    cur.execute(
        "INSERT INTO qa_runs (run_uuid,target,suite,stage,passed,failed,"
        "skipped,duration_ms,status,artifact_keys,origin,kpis,tool_meta) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
        run_row,
    )
    return cur.fetchone()[0]


class Handler(BaseHTTPRequestHandler):
    timeout = 60  # seconds without a byte from the other side

    def _reply(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802 — stdlib naming.
        if self.path == "/health":
            self._reply(200, {"status": "ok"})
            return
        self._reply(404, {"error": "not found"})

    def _runner_job(self):
        """The running job behind a per-run write token, or None (any error fails closed)."""
        auth = self.headers.get("Authorization", "")
        presented = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        if not presented:
            return None
        _db_path_setup()
        import runnerq  # noqa: PLC0415 — shared db/ module

        try:
            conn = psycopg2.connect(**PG)
            try:
                return runnerq.token_job(conn, presented)
            finally:
                conn.close()
        except Exception:  # noqa: BLE001
            return None

    def _check_auth(self):
        """Constant-time bearer check; fail closed when no token is configured."""
        auth = self.headers.get("Authorization", "")
        presented = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        return bool(TOKEN) and bool(presented) and hmac.compare_digest(TOKEN, presented)

    def do_POST(self):  # noqa: N802 — stdlib naming.
        own = PLUGINS.ingest_routes.get(self.path) if PLUGINS else None
        if self.path not in RUNNER_PATHS and not own:
            self._reply(404, {"error": "not found"})
            return
        job = None
        if not self._check_auth():
            # Per-run write token of the local runner: results of its own running job only.
            job = self._runner_job() if self.path in RUNNER_PATHS else None
            if not job:
                self._reply(401, {"error": "invalid token"})
                return
        if self.path == "/live" and not job:
            self._reply(403, {"error": "token not valid for this run"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0:
                raise ValueError
            if length > BODY_MAX_BYTES.get(self.path, BODY_MAX_DEFAULT):
                self._reply(413, {"error": "too large"})
                return
            data = json.loads(self.rfile.read(length) or b"{}")
        except Exception:  # noqa: BLE001
            self._reply(400, {"error": "invalid json"})
            return
        if not isinstance(data, dict) and not own and not job:
            self._reply(400, {"error": "invalid json"})
            return
        if job and (not isinstance(data, dict) or str(data.get("run_uuid", "")) != job["run_uuid"]):
            self._reply(403, {"error": "token not valid for this run"})
            return
        if own:
            try:
                answer = own(data)
            except Exception as exc:  # noqa: BLE001 - its text may hold data
                print(f"ingest: {self.path} failed: {exc.__class__.__name__}", file=sys.stderr, flush=True)
                answer = 500, {"error": "failed"}
            self._reply(*answer)
            return
        if self.path == "/screenshot":
            self._handle_screenshot(data)
            return
        if self.path == "/trace":
            self._handle_trace(data)
            return
        if self.path == "/live":
            self._handle_live(data, job)
            return
        passed = int(data.get("passed", 0) or 0)
        failed = int(data.get("failed", 0) or 0)
        # The result_contract carries no explicit status string — derive it (0 passed = failed, matching
        # the suites contract's "no silent green" rule) unless the client sent one.
        status = str(data.get("status") or ("passed" if (passed > 0 and failed == 0) else "failed"))
        run_uuid = str(data.get("run_uuid", ""))
        # The runner does not know who started a job, the queue does.
        origin = job["origin"] if job else _clamp(data.get("origin") or "manual", 64)
        kpis = derive_kpis(data, passed, failed)
        lost_traces = data.get("traces_too_large")
        if type(lost_traces) is int and lost_traces > 0:
            kpis = {**(kpis or {}), "traces_too_large": lost_traces}
        checks = normalize_checks(data.get("checks"))
        stopped = stopped_pages(kpis, checks)
        if stopped:  # only a part was checked, so there is no verdict
            status = "cancelled"
            kpis = {**kpis, "crawl": {**kpis["crawl"], "pages": stopped}}
        tool_meta = normalize_tool_meta(data)
        findings = data.get("findings")
        replace_findings = isinstance(findings, list)  # an empty list too: the run has none any more
        findings = findings[:FINDINGS_MAX] if replace_findings else []
        run_row = (
            run_uuid,
            str(data.get("target", "")),
            str(data.get("suite", "")),
            str(data.get("stage", "")),
            passed,
            failed,
            int(data.get("skipped", 0) or 0),
            int(data.get("duration_ms", 0) or 0),
            status,
            json.dumps(data.get("artifact_keys", [])),
            origin,
            json.dumps(kpis) if kpis is not None else None,
            json.dumps(tool_meta) if tool_meta is not None else None,
        )
        try:
            # One transaction: the run row + its findings land together (or not at all). The run row is
            # idempotent per run_uuid (upsert_run) and so are its findings (delete-then-insert), so a retried POST replaces instead of duplicating.
            conn = psycopg2.connect(**PG)
            conn.autocommit = False
            try:
                with conn.cursor() as cur:
                    if self._refuse_deleted(conn, cur, run_uuid):
                        return
                    if job and job["kind"] == "loadtest":
                        run_row = self._load_row(cur, run_row, data, job)
                    newid = upsert_run(cur, run_row)
                    if isinstance(data.get("checks"), list):  # sent, even without a single one
                        cur.execute("UPDATE qa_runs SET checks = %s WHERE id = %s", (json.dumps(checks) if checks else None, newid))
                    if replace_findings and run_uuid:
                        # The visual findings came with the screenshots, before this result.
                        cur.execute("DELETE FROM sqa_findings WHERE run_uuid = %s AND tool <> 'visual'", (run_uuid,))
                    for finding in findings:
                        tool, severity, name, url, reference, detail, cwe, cve, cvss, owasp = normalize_finding(finding)
                        cur.execute(
                            "INSERT INTO sqa_findings (run_uuid,tool,severity,name,url,"
                            "reference,detail,cwe,cve,cvss,owasp) "
                            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                            (run_uuid, tool, severity, name, url, reference, detail, cwe, cve, cvss, owasp),
                        )
                    if run_uuid:
                        self._hide_ignored(cur, run_uuid)
                conn.commit()
            finally:
                conn.close()
        except loadlib_error() as exc:
            self._reply(400, {"error": str(exc)})
            return
        except Exception as exc:  # noqa: BLE001
            self._reply(500, {"error": "db error", "detail": str(exc)[:200]})
            return
        self._reply(201, {"ok": True, "id": newid, "findings": len(findings)})

    def _refuse_deleted(self, conn, cur, run_uuid, *files):
        """A run that was deleted for good does not come back, nor do its files (folder, names). True = answered."""
        _db_path_setup()
        import rundelete  # noqa: PLC0415 — shared db/ module

        if not run_uuid or not rundelete.is_deleted(cur, run_uuid):
            return False
        conn.commit()
        if files:
            _remove_files(*files)
        self._reply(403, {"error": "run deleted"})
        return True

    @staticmethod
    def _hide_ignored(cur, run_uuid):
        """Findings the user ignores for good stay hidden in new runs too."""
        _db_path_setup()
        import ignorelib  # noqa: PLC0415 — shared db/ module

        ignorelib.apply_to_runs(cur, [run_uuid])

    @staticmethod
    def _load_row(cur, run_row, data, job):
        """The run row of a load test, computed from every source that has reported (loadlib.add_part)."""
        import loadlib  # noqa: PLC0415 — shared db/ module

        passed, kpis = loadlib.add_part(cur, job["run_uuid"], data.get("load_part"), job["params"])
        row = list(run_row)
        row[2], row[3], row[4], row[5] = "load", "load", int(passed), int(not passed)
        row[8], row[11] = "passed" if passed else "failed", json.dumps(kpis)
        return tuple(row)

    def _handle_live(self, data, job):
        """Live values and steps of one source of a running load test, or the steps of any other run."""
        import loadlib  # noqa: PLC0415 — shared db/ module
        import steplib  # noqa: PLC0415 — shared db/ module

        if job["kind"] != "loadtest" and "steps" not in data:
            self._reply(403, {"error": "token not valid for this run"})
            return
        try:
            conn = psycopg2.connect(**PG)
            try:
                if job["kind"] == "loadtest":
                    taken = loadlib.save_live(conn, job["run_uuid"], data.get("zone"), data.get("samples"), job["params"])
                    if "steps" in data:
                        steplib.save_load(conn, job["run_uuid"], data["zone"], data["steps"], job["params"])
                else:
                    taken = steplib.save(conn, job["run_uuid"], data["steps"])
            finally:
                conn.close()
        except (loadlib.LoadError, steplib.StepError) as exc:
            self._reply(400, {"error": str(exc)})
            return
        except Exception:  # noqa: BLE001
            self._reply(500, {"error": "db error"})
            return
        self._reply(201, {"ok": True, "taken": taken})

    def _handle_screenshot(self, data):
        """Store one screenshot. Sent twice, the later one replaces the first (run and group_key)."""
        run_uuid = str(data.get("run_uuid", ""))
        image_b64 = data.get("image_b64")
        if not run_uuid or not image_b64:
            self._reply(400, {"error": "run_uuid and image_b64 required"})
            return
        try:
            rel_full, rel_thumb = store_screenshot_files(run_uuid, _screenshot_group_key(data) or run_uuid, image_b64, data.get("thumb_b64"))
        except TooLarge:
            self._reply(413, {"error": "too large"})
            return
        except ValueError:
            self._reply(400, {"error": "not base64"})
            return
        except Exception as exc:  # noqa: BLE001
            self._reply(500, {"error": "store failed", "detail": str(exc)[:120]})
            return
        row = normalize_screenshot(
            {
                "kind": data.get("kind") or "page",
                "page_url": data.get("page_url"),
                "group_key": data.get("group_key"),
                "name": data.get("name"),
                "s3_key": rel_full,
                "thumb_key": rel_thumb,
                "width": data.get("width"),
                "height": data.get("height"),
                "sha256": data.get("sha256"),
                "phash": data.get("phash"),
                "meta": data.get("meta"),
            }
        )
        group_key = row[2]
        try:
            conn = psycopg2.connect(**PG)
            conn.autocommit = False
            try:
                with conn.cursor() as cur:
                    if self._refuse_deleted(conn, cur, run_uuid, SCREENSHOTS_DIR, rel_full, rel_thumb):
                        return
                    if group_key:
                        cur.execute("DELETE FROM sqa_screenshot WHERE run_uuid = %s AND group_key = %s", (run_uuid, group_key))
                    cur.execute(
                        "INSERT INTO sqa_screenshot (run_uuid,kind,page_url,group_key,"
                        "s3_key,thumb_key,width,height,sha256,phash,finding_id,fingerprint,meta) "
                        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
                        (run_uuid,) + row,
                    )
                    newid = cur.fetchone()[0]
                    # Visual-change finding (record-only): compare this page's pHash to the SAME group_key's
                    # most recent screenshot from a PRIOR run (the baseline of this dashboard). Divergence beyond
                    # the threshold → a `tool=visual` finding, so a post-update visual drift shows up in the
                    # findings/trend, not only the gallery. `page` screenshots only (skip evidence/charts).
                    phash = row[8]
                    if row[0] == "page" and phash and group_key:
                        cur.execute(
                            "SELECT phash FROM sqa_screenshot WHERE group_key = %s "
                            "AND run_uuid <> %s AND phash IS NOT NULL AND phash <> '' "
                            "ORDER BY created_at DESC LIMIT 1",
                            (group_key, run_uuid),
                        )
                        prev = cur.fetchone()
                        dist = _hamming_hex(phash, prev[0]) if prev else None
                        if dist is not None and dist >= VISUAL_CHANGE_THRESHOLD:
                            device = (data.get("meta") or {}).get("device") if isinstance(data.get("meta"), dict) else None
                            label = f"Visual change [{device}]" if device else "Visual change"
                            page_url = _clamp(data.get("page_url") or "", 1333) or None
                            cur.execute(
                                "DELETE FROM sqa_findings WHERE run_uuid = %s AND tool = 'visual' AND name = %s AND url IS NOT DISTINCT FROM %s",
                                (run_uuid, _clamp(label, 255), page_url),
                            )
                            cur.execute(
                                "INSERT INTO sqa_findings (run_uuid,tool,severity,name,url,reference,detail) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                                (
                                    run_uuid,
                                    "visual",
                                    "medium" if dist >= 2 * VISUAL_CHANGE_THRESHOLD else "low",
                                    _clamp(label, 255),
                                    page_url,
                                    f"Δ{dist}",
                                    _clamp(f"Perceptual hash changed by {dist}/64 vs the previous run", 8192),
                                ),
                            )
                            self._hide_ignored(cur, run_uuid)
                conn.commit()
            finally:
                conn.close()
        except Exception as exc:  # noqa: BLE001
            self._reply(500, {"error": "db error", "detail": str(exc)[:120]})
            return
        self._reply(201, {"ok": True, "id": newid})

    def _handle_trace(self, data):
        """Store one Playwright trace. Sent twice, the later one replaces the first (run and label)."""
        run_uuid = str(data.get("run_uuid", ""))
        zip_b64 = data.get("zip_b64")
        if not run_uuid or not zip_b64:
            self._reply(400, {"error": "run_uuid and zip_b64 required"})
            return
        label = _clamp(data.get("label") or "trace", 255)
        try:
            rel = store_trace_file(run_uuid, label, zip_b64)
        except TooLarge:
            self._reply(413, {"error": "too large"})
            return
        except ValueError:
            self._reply(400, {"error": "not base64"})
            return
        except Exception as exc:  # noqa: BLE001
            self._reply(500, {"error": "store failed", "detail": str(exc)[:120]})
            return
        try:
            conn = psycopg2.connect(**PG)
            conn.autocommit = False
            try:
                with conn.cursor() as cur:
                    if self._refuse_deleted(conn, cur, run_uuid, TRACES_DIR, rel):
                        return
                    cur.execute("DELETE FROM sqa_trace WHERE run_uuid = %s AND label = %s", (run_uuid, label))
                    cur.execute("INSERT INTO sqa_trace (run_uuid,label,path) VALUES (%s,%s,%s) RETURNING id", (run_uuid, label, rel))
                    newid = cur.fetchone()[0]
                conn.commit()
            finally:
                conn.close()
        except Exception as exc:  # noqa: BLE001
            self._reply(500, {"error": "db error", "detail": str(exc)[:120]})
            return
        self._reply(201, {"ok": True, "id": newid})

    def log_message(self, *args):  # silence default stderr access logging (may carry the target URL).
        return


def archive_import_cli(source, max_domains=None, label="restore", secrets_password=None, adapt=None):
    """Import a dashboard export into this EMPTY dashboard.

    Core command `restore` (return from Enterprise): at most one domain. The Enterprise plugin registers
    `import` with max_domains=None. Runs in the ingest container because only it mounts the file stores
    writable. `-` reads stdin (`docker compose exec -T ingest python app.py restore - < export.tar.gz`).
    secrets_password opens the passwords of an Enterprise export (sealed again with DASH_CRED_KEY).
    adapt changes the rows on their way in (dataexport.import_archive).
    """
    run_migrations()
    import tempfile

    import dataexport  # noqa: E402 — path set up by run_migrations

    with tempfile.NamedTemporaryFile(suffix=".tar.gz") as spool:
        if source == "-":
            shutil.copyfileobj(sys.stdin.buffer, spool, 1024 * 1024)
            spool.flush()
            path = spool.name
        else:
            path = source
        conn = psycopg2.connect(**PG)
        try:
            cred_key = None
            if secrets_password:
                import configlib  # noqa: PLC0415 — shared db/ module

                cred_key = configlib.load_key()
            counts = dataexport.import_archive(
                conn,
                {"screenshots": SCREENSHOTS_DIR, "traces": TRACES_DIR},
                path,
                max_domains=max_domains,
                secrets_password=secrets_password,
                cred_key=cred_key,
                plugin_tables=PLUGINS.tables if PLUGINS else {},
                adapt=adapt,
            )
        except dataexport.ExportError as exc:
            sys.exit(f"{label} refused: {exc}")
        finally:
            conn.close()
    print(f"{label} ok: " + ", ".join(f"{k}={v}" for k, v in counts.items()))


def load_plugins():
    """The plugins of the ingest service (commands and addresses of their own); any problem stops the start."""
    _db_path_setup()
    import dashplugins  # noqa: E402

    try:
        return dashplugins.load(
            "ingest",
            reserved_cli=("restore",),
            context={
                "archive_import_cli": archive_import_cli,
                "safe_name": safe_name,
                "connect": lambda: psycopg2.connect(**PG),
                "dirs": {"screenshots": SCREENSHOTS_DIR},
            },
        )
    except dashplugins.PluginError as exc:
        sys.exit(f"plugin error: {exc}")


if __name__ == "__main__":
    PLUGINS = load_plugins()
    if sys.argv[1:2] == ["restore"] and len(sys.argv) == 3:
        archive_import_cli(sys.argv[2], max_domains=1, label="restore")
        sys.exit(0)
    if sys.argv[1:] and sys.argv[1] in PLUGINS.cli:
        PLUGINS.cli[sys.argv[1]](sys.argv[2:])
        sys.exit(0)
    if sys.argv[1:]:
        sys.exit("usage: app.py [restore FILE|-" + "".join(f" | {c} …" for c in sorted(PLUGINS.cli)) + "]")
    run_migrations()
    import servicestats  # noqa: E402 — db/, path set by run_migrations()

    # Not connect(): its retry loop is for the start only.
    servicestats.start_reporter("ingest", lambda: psycopg2.connect(connect_timeout=3, **PG), os.environ.get("SERVICE_VERSION", ""))
    import rundelete  # noqa: E402

    rundelete.start_sweeper(lambda: psycopg2.connect(connect_timeout=3, **PG), (SCREENSHOTS_DIR, TRACES_DIR))
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
