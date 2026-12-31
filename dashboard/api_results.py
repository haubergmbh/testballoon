"""Results of runs as the pages read them, with screenshots and traces.

Part of the Handler in server.py; self.app is that module.
"""

import json
import os
import shutil
import tempfile
import threading
import time

import accesslib
import ignorelib
import resultexport
from resultqueries import RUN_COLS, SITE_SQL, SUITE_GROUPS, build_runs_query, build_screenshots_query, sanitize_html

_DOWNLOAD = threading.Lock()  # one file at a time


class ResultRequests:
    def _results_download(self):
        """All results as one JSON file. Written to a temporary file first, so that an error is no half file."""
        with tempfile.TemporaryFile("w+", encoding="utf-8") as tmp:
            if not _DOWNLOAD.acquire(blocking=False):
                self._send(429, json.dumps({"error": "download running"}), headers={"Retry-After": "30"})
                return
            try:
                runs = self.app._runner_db(resultexport.write, tmp, self.app.DASHBOARD_VERSION, sanitize_html)
                tmp.flush()
            except Exception as exc:  # noqa: BLE001
                self.app.dlog("data", "error", "download of the results failed", error=type(exc).__name__)
                self._send(500, json.dumps({"error": "download failed"}))
                return
            finally:
                _DOWNLOAD.release()  # before the answer: whoever has it may ask again
            size = os.fstat(tmp.fileno()).st_size
            tmp.buffer.seek(0)
            self.app.dlog("data", "info", "results downloaded", runs=runs, bytes=size)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(size))
            self.send_header("Content-Disposition", time.strftime('attachment; filename="testballoon-results-%Y%m%d-%H%M%S.json"', time.gmtime()))
            self.send_header("Cache-Control", "no-store")
            for key, value in self.app.SECURITY_HEADERS.items():
                self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(tmp.buffer, self.wfile, 1024 * 1024)

    def _suites(self):
        """The suites this session may see, None = all."""
        areas = self._access().readable()
        return None if areas is None else accesslib.suites_of(areas)

    def _runs(self, suite="", include_hidden=False, limit=100, asc=False, targets=None, evaluated=False):
        rows = self._select(*build_runs_query(suite, targets, include_hidden, limit, asc, self._suites(), evaluated))
        return [ignorelib.adjust_run(r) for r in rows] if isinstance(rows, list) else rows

    def _sites(self, suite=""):
        """The sites (hosts) to choose from, each with its runs of the section, latest first; then the proven domains without one."""
        allowed = self._suites()
        rows = self._select(
            f"SELECT {SITE_SQL} AS site, count(*) FILTER (WHERE NOT hidden) AS runs, count(*) FILTER (WHERE hidden) AS hidden, "
            f"max(created_at) FILTER (WHERE NOT hidden) AS last FROM qa_runs WHERE {SITE_SQL} IS NOT NULL "
            "AND (%s::text[] IS NULL OR suite = ANY(%s)) AND (%s::text[] IS NULL OR suite = ANY(%s)) "
            "GROUP BY 1 ORDER BY 4 DESC NULLS LAST, 1",
            [allowed] * 2 + [list(SUITE_GROUPS.get(suite, (suite,))) if suite else None] * 2,
        )
        if not isinstance(rows, list):
            return rows
        if not self.app.managed():
            known = {r["site"] for r in rows}
            proven = self._select("SELECT domain FROM dash_target WHERE verified_at IS NOT NULL ORDER BY domain", [])
            rows += [
                {"site": r["domain"], "runs": 0, "hidden": 0, "last": None} for r in (proven if isinstance(proven, list) else []) if r["domain"] not in known
            ]
        return rows

    def _run_by_uuid(self, run_uuid):
        if not run_uuid:
            return None
        rows = self._select(f"SELECT {RUN_COLS} FROM qa_runs WHERE run_uuid = %s ORDER BY created_at DESC LIMIT 1", [run_uuid])
        return ignorelib.adjust_run(rows[0]) if isinstance(rows, list) and rows else (rows if isinstance(rows, dict) else None)

    def _findings(self, run_uuid, include_hidden=False):
        # Severity-ordered (critical→info) so the register reads worst-first.
        return self._select(
            "SELECT id, tool, severity, name, url, reference, detail, cwe, cve, cvss, owasp, hidden, ignore_uuid "
            "FROM sqa_findings "
            "WHERE run_uuid = %s AND (%s OR NOT hidden) ORDER BY CASE severity "
            "WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 "
            "ELSE 4 END, id",
            [run_uuid, include_hidden],
        )

    def _checks(self, run_uuid):
        """The single checks of a run, null when it brought no list."""
        rows = self._select("SELECT checks FROM qa_runs WHERE run_uuid = %s ORDER BY id LIMIT 1", [run_uuid])
        return {"checks": rows[0]["checks"] if rows else None} if isinstance(rows, list) else rows

    def _ai_eval(self, run_uuid, include_hidden=False):
        """AI evaluations of a run: newest-first, respects soft-hide. Read-only;
        the summary is rendered read-only + clearly marked AI-generated in the SPA."""
        return self._select(
            "SELECT id, task_uuid, mode, verdict, summary_md, model, tokens_in, tokens_out, origin, "
            "hidden, created_at FROM sqa_ai_eval WHERE run_uuid = %s AND mode = 'evaluate' AND (%s OR NOT hidden) "
            "ORDER BY created_at DESC, id DESC",
            [run_uuid, include_hidden],
        )

    def _screenshots(self, run_uuids, include_hidden=False, kind=""):
        return self._select(*build_screenshots_query(run_uuids, include_hidden, kind))

    def _annotation(self, run_uuid, group_key):
        rows = self._select("SELECT note_html, markup, author, updated_at FROM sqa_annotation WHERE run_uuid = %s AND group_key = %s", [run_uuid, group_key])
        if not isinstance(rows, list):
            return rows  # error dict
        if not rows:
            return {}
        return {**rows[0], "note_html": sanitize_html(rows[0].get("note_html"))}

    def _annotations(self, run_uuid):
        """All annotations for a run, keyed by group_key — for the mosaic thumbnail markup."""
        rows = self._select("SELECT group_key, note_html, markup FROM sqa_annotation WHERE run_uuid = %s", [run_uuid])
        if not isinstance(rows, list):
            return rows
        return {r["group_key"]: {"note_html": sanitize_html(r.get("note_html")), "markup": r.get("markup")} for r in rows}

    def _serve_screenshot(self, raw_id, thumb=False, include_hidden=False):
        """Send one screenshot. The client only names the row; the stored path must stay inside SCREENSHOTS_DIR."""
        try:
            sid = int(raw_id)
        except (TypeError, ValueError):
            self._send(404, json.dumps({"error": "not found"}))
            return
        rows = self._select("SELECT s3_key, thumb_key, hidden FROM sqa_screenshot WHERE id = %s", [sid])
        row = rows[0] if isinstance(rows, list) and rows else None
        if not row:
            self._send(404, json.dumps({"error": "not found"}))
            return
        if row.get("hidden") and not include_hidden:
            self._send(404, json.dumps({"error": "not found"}))
            return
        key = row.get("thumb_key") if (thumb and row.get("thumb_key")) else row.get("s3_key")
        try:
            found = self.app.stored_file("screenshots", self.app.SCREENSHOTS_DIR, self.app.safe_screenshot_path(key))
            body = found[1](0, found[0]) if found else None
        except OSError:
            body = None
        if body is None:
            self._send(404, json.dumps({"error": "not found"}))
            return
        self._send(200, body, ctype="image/png", headers={"Cache-Control": "private, max-age=300"})

    def _traces(self, run_uuid):
        """The Playwright traces recorded for a run — id + label for the 'View trace' links."""
        return self._select("SELECT id, label FROM sqa_trace WHERE run_uuid = %s ORDER BY label", [run_uuid])

    def _serve_trace(self, raw_id):
        """Stream one trace.zip from the local store to the trace viewer. Client sends
        only the row id; we resolve the stored relative path, validate it stays inside TRACES_DIR (no
        traversal), then read the file. Same-origin as /traceviewer/ so the viewer loads it CORS-free."""
        try:
            tid = int(raw_id)
        except (TypeError, ValueError):
            self._send(404, json.dumps({"error": "not found"}))
            return
        rows = self._select("SELECT path FROM sqa_trace WHERE id = %s", [tid])
        row = rows[0] if isinstance(rows, list) and rows else None
        try:
            found = self.app.stored_file("traces", self.app.TRACES_DIR, self.app.safe_trace_path(row.get("path"))) if row else None
        except OSError:
            found = None
        if not found:
            self._send(404, json.dumps({"error": "not found"}))
            return
        size, read = found
        # The Playwright trace viewer reads the zip via HTTP Range requests (central directory at the end +
        # per-entry byte ranges). We MUST honour Range or the viewer's zip reader fails → /contexts 500.
        rng = self.headers.get("Range", "")
        base = {"Accept-Ranges": "bytes", "Cache-Control": "private, max-age=300"}
        if rng.startswith("bytes="):
            spec = rng[len("bytes=") :].split(",")[0].strip()
            start_s, _, end_s = spec.partition("-")
            try:
                if start_s == "":  # suffix range: bytes=-N (last N bytes)
                    start, end = max(0, size - int(end_s)), size - 1
                else:
                    start, end = int(start_s), (int(end_s) if end_s else size - 1)
            except ValueError:
                start, end = 0, size - 1
            end = min(end, size - 1)
            if start > end or start >= size:
                self._send(416, b"", ctype="application/zip", headers={**base, "Content-Range": f"bytes */{size}"})
                return
            try:
                body = read(start, end + 1)
            except OSError:
                self._send(404, json.dumps({"error": "not found"}))
                return
            self._send(206, body, ctype="application/zip", headers={**base, "Content-Range": f"bytes {start}-{end}/{size}"})
            return
        try:
            body = read(0, size)
        except OSError:
            self._send(404, json.dumps({"error": "not found"}))
            return
        self._send(200, body, ctype="application/zip", headers=base)

    def _serve_static(self, name):
        # The names under assets/ carry a hash of the content.
        self._serve_file(self.app.STATIC_DIR, name, cache="public, max-age=31536000, immutable" if name.startswith("assets/") else None)

    def _serve_file(self, root, name, cache=None):
        # Prevent path traversal; only serve files inside root.
        safe = os.path.normpath(os.path.join(root, name.lstrip("/")))
        if "\x00" in name or not safe.startswith(root + os.sep) or not os.path.isfile(safe):
            self._send(404, json.dumps({"error": "not found"}))
            return
        ctype = (
            "text/html"
            if safe.endswith(".html")
            else "application/javascript"
            if safe.endswith(".js")
            else "text/css"
            if safe.endswith(".css")
            else "font/woff2"
            if safe.endswith(".woff2")
            else "font/woff"
            if safe.endswith(".woff")
            else "font/ttf"
            if safe.endswith(".ttf")
            else "image/svg+xml"
            if safe.endswith(".svg")
            else "image/png"
            if safe.endswith(".png")
            else "image/x-icon"
            if safe.endswith(".ico")
            else "application/json"
            if safe.endswith(".json")
            else "application/wasm"
            if safe.endswith(".wasm")
            else "application/octet-stream"
        )
        with open(safe, "rb") as fh:
            # The page itself is never cached, so "Back" after a logout cannot show old data.
            cache = "no-store" if ctype == "text/html" else cache
            self._send(200, fh.read(), ctype=ctype, headers={"Cache-Control": cache} if cache else None)
