#!/usr/bin/env python3
"""Pure-function tests for the ingest normalisers (no DB, no pytest required).

Run: `python3 test_app.py` → exits 0 and prints OK on success. Not shipped in the image (the Dockerfile
leaves tests out). psycopg2 is stubbed so app.py imports without the driver installed.
"""

import sys
import types

# Stub psycopg2 so importing app.py needs no native driver / database.
sys.modules.setdefault("psycopg2", types.ModuleType("psycopg2"))

import app  # noqa: E402


def test_clamp():
    assert app._clamp("abcdef", 3) == "abc"
    assert app._clamp(None, 5) == ""
    assert app._clamp(123, 10) == "123"


def test_hamming_hex():
    # Identical hashes → 0; missing/unparseable → None.
    assert app._hamming_hex("ffff", "ffff") == 0
    assert app._hamming_hex("", "ffff") is None
    assert app._hamming_hex("ffff", None) is None
    assert app._hamming_hex("zz", "ffff") is None
    # 0x0 vs 0xf differ in 4 bits; 0x00 vs 0xff differ in 8.
    assert app._hamming_hex("0", "f") == 4
    assert app._hamming_hex("00", "ff") == 8


def test_trace_rel_path_is_safe():
    # <run>/<label>.zip, both safe_name()'d — no traversal, no absolute escape.
    assert app.trace_rel_path("r1", "desktop-login") == "r1/desktop-login-06bb9404ca.zip"
    assert app.trace_rel_path("../../etc", "a/b/../c") == "etc/a_b_.._c-f5c9a581ff.zip"
    # Empty/none fall back to safe defaults.
    assert app.trace_rel_path("", "") == "run/trace-e3b0c44298.zip"


def test_normalize_finding_defaults_and_caps():
    # 10-tuple: tool, severity, name, url, reference, detail, cwe, cve, cvss, owasp.
    row = app.normalize_finding({})
    assert row == ("", "info", "", "", "", "", "", "", None, "")
    # Unknown severity falls back to info; title aliases name; ref aliases reference.
    row = app.normalize_finding({"severity": "BOGUS", "title": "X", "ref": "CVE-1"})
    assert row[1] == "info" and row[2] == "X" and row[4] == "CVE-1"
    # Valid severity is lower-cased and kept; caps applied.
    row = app.normalize_finding({"severity": "Critical", "name": "n" * 300, "url": "u" * 2000})
    assert row[1] == "critical" and len(row[2]) == 255 and len(row[3]) == 1333


def test_normalize_finding_typed_security_fields():
    # Typed fields: cwe/cve/owasp clamp to strings, cvss parses to float (bad → None).
    row = app.normalize_finding({"tool": "nuclei", "severity": "high", "name": "SSRF", "cwe": "918", "cve": "CVE-2026-1", "cvss": "9.1", "owasp": "A10"})
    assert row[6] == "918" and row[7] == "CVE-2026-1" and row[8] == 9.1 and row[9] == "A10"
    bad = app.normalize_finding({"name": "x", "cvss": "n/a"})
    assert bad[8] is None  # unparseable cvss → None, not a crash


def test_derive_kpis():
    # Explicit kpis win.
    assert app.derive_kpis({"kpis": {"p95": 12}}, 0, 0) == {"p95": 12}
    # Scanner contract → severity_counts + findings_total.
    k = app.derive_kpis({"severity_counts": {"high": 2}, "findings_total": 5}, 1, 0)
    assert k["severity_counts"] == {"high": 2} and k["findings_total"] == 5
    # Functional suite → pass_rate.
    assert app.derive_kpis({}, 3, 1)["pass_rate"] == 0.75
    # Nothing derivable → None.
    assert app.derive_kpis({}, 0, 0) is None


def test_stopped_pages():
    crawl = {"crawl": {"stopped": True}}
    checks = [{"url": "a", "state": "ok"}, {"url": "a", "state": "failed"}, {"url": "b", "state": "skipped"}]
    assert app.stopped_pages(crawl, checks) == {"checked": 1, "total": 2}
    assert app.stopped_pages({**crawl, "pages": [{"scores": {"seo": 90}}, {"scores": {}, "error": True}, {"scores": {}}]}, None) == {"checked": 3, "total": 4}
    # Stopped during the search: the start page is done, further ones are not known yet.
    assert app.stopped_pages({**crawl, "scores": {"seo": 90}}, None) == {"checked": 1, "total": 1}
    assert app.stopped_pages({**crawl, "roles": {"pages": [{"url": "a"}, {"url": "b"}]}}, None) == {"checked": 2, "total": 2}
    assert app.stopped_pages({**crawl, "roles": {"pages": [{"url": "a"}]}}, checks) == {"checked": 1, "total": 2}
    assert app.stopped_pages({"crawl": {"truncated": True}}, checks) is None  # out of time is not stopped
    assert app.stopped_pages(None, checks) is None


def test_normalize_tool_meta():
    # Nothing present → None.
    assert app.normalize_tool_meta({}) is None
    # Explicit tool_meta object, only allow-listed keys survive, clamped.
    m = app.normalize_tool_meta({"tool_meta": {"tool": "JMeter", "tool_version": "5.6.3", "secret": "drop-me", "checkdb_version": "v" * 100}})
    assert m == {"tool": "JMeter", "tool_version": "5.6.3", "checkdb_version": "v" * 64}
    assert "secret" not in m
    # Flat top-level fallback when no tool_meta object.
    assert app.normalize_tool_meta({"tool": "axe-core", "engine": "chromium"}) == {"tool": "axe-core", "engine": "chromium"}
    # Real upstream tool_versions OVERRIDES any leaked ref (shows Playwright 1.55.0, not our v0.3.0 tag).
    m3 = app.normalize_tool_meta({"tool_versions": {"playwright": "1.55.0"}, "tool_version": "v0.3.0"})
    assert m3["tool"] == "Playwright" and m3["tool_version"] == "1.55.0"
    # The runner sends both: the tool and the browser it used.
    both = app.normalize_tool_meta({"tool_versions": {"axe_core": "4.14.1"}, "tool_meta": {"engine": "Chromium", "engine_version": "161.0.1"}})
    assert both == {"tool": "axe-core", "tool_version": "4.14.1", "engine": "Chromium", "engine_version": "161.0.1"}
    # The runner's basic check is not ZAP.
    assert app.normalize_tool_meta({"tool_versions": {"basecheck": "1"}})["tool"] == "TestBalloon base check"


def test_normalize_screenshot_defaults_and_kind():
    # Empty → kind defaults to page, group_key empty, s3_key empty, all nullables None.
    row = app.normalize_screenshot({})
    kind, page_url, group_key, s3_key, thumb_key = row[0], row[1], row[2], row[3], row[4]
    assert kind == "page" and page_url is None and group_key == "" and s3_key == "" and thumb_key is None
    assert row[5] is None and row[6] is None and row[11] is None  # width, height, meta
    # Unknown kind falls back to page; a known kind is kept (lower-cased).
    assert app.normalize_screenshot({"kind": "BOGUS"})[0] == "page"
    assert app.normalize_screenshot({"kind": "Evidence"})[0] == "evidence"
    assert app.normalize_screenshot({"kind": "chart"})[0] == "chart"


def test_normalize_screenshot_group_key_derivation():
    # Explicit group_key wins.
    assert app.normalize_screenshot({"group_key": "gk", "page_url": "https://x/a"})[2] == "gk"
    # Derived from page_url: fragment dropped, trailing slash trimmed (so it pairs across runs).
    assert app.normalize_screenshot({"page_url": "https://x/a/#frag"})[2] == "https://x/a"
    assert app.normalize_screenshot({"page_url": "https://x/"})[2] == "https://x"
    # Chart with no url falls back to meta.chart_key.
    assert app.normalize_screenshot({"kind": "chart", "meta": {"chart_key": "rps"}})[2] == "rps"


def test_normalize_screenshot_types_and_meta():
    row = app.normalize_screenshot(
        {
            "kind": "page",
            "page_url": "https://x/a",
            "s3_key": "qa/b/r/a.png",
            "thumb_key": "qa/b/r/a.thumb.png",
            "width": "1280",
            "height": 720,
            "sha256": "d" * 200,
            "finding_id": "5",
            "fingerprint": "fp",
            "meta": {"boxes": [1]},
        }
    )
    # width coerced from str, height int; sha256 clamped to 128; finding_id int; meta JSON-encoded.
    assert row[3] == "qa/b/r/a.png" and row[4] == "qa/b/r/a.thumb.png"
    assert row[5] == 1280 and row[6] == 720
    assert len(row[7]) == 128 and row[9] == 5 and row[10] == "fp"
    assert row[11] == '{"boxes": [1]}'
    # Non-numeric width → None; empty meta dict → None.
    assert app.normalize_screenshot({"width": "wide", "meta": {}})[5] is None
    assert app.normalize_screenshot({"meta": {}})[11] is None


def test_safe_name():
    # Scheme dropped, unsafe chars → underscore, capped; no traversal survives.
    assert app.safe_name("https://x.example/a/b?q=1") == "x.example_a_b_q_1"
    assert app.safe_name("../../etc/passwd") == "etc_passwd"
    assert app.safe_name("") == "page"
    assert app.safe_name("", "run") == "run"
    assert "/" not in app.safe_name("a/b/c") and ".." not in app.safe_name("..")
    assert len(app.safe_name("h" * 200)) <= 80


def test_unique_name_keeps_similar_values_apart():
    # Same safe_name(): device prefix behind a dropped character, URLs that differ after the length cap.
    long = "https://x.example/" + "a" * 90
    names = {app.unique_name(v) for v in ("https://x/a?b", "https://x/a/b", long + "1", long + "2")}
    assert len(names) == 4 and all(len(n) <= 80 and "/" not in n for n in names)
    assert app.unique_name("https://x/a") == app.unique_name("https://x/a")
    # A failure shot has no page: its name is the key, so the shots of one run do not replace each other.
    assert app.normalize_screenshot({"kind": "evidence", "name": "login-chromium"})[2] == "login-chromium"


class _RunTableCursor:
    """Minimal in-memory stand-in for the qa_runs statements upsert_run issues (lock, UPDATE, INSERT)."""

    def __init__(self, rows=None):
        self.rows = rows if rows is not None else []  # dicts: id, run_uuid, status, hidden
        self.sql = []
        self._result = None

    def execute(self, sql, params=None):
        self.sql.append(sql)
        if sql.startswith("SELECT pg_advisory_xact_lock"):
            self._result = None
        elif sql.startswith("UPDATE qa_runs"):
            run_uuid = params[-1]
            matches = [r for r in self.rows if r["run_uuid"] == run_uuid]
            if matches:
                target = min(matches, key=lambda r: r["id"])
                target["status"] = params[8]
                self._result = (target["id"],)
            else:
                self._result = None
        elif sql.startswith("INSERT INTO qa_runs"):
            newid = max([r["id"] for r in self.rows] or [0]) + 1
            self.rows.append({"id": newid, "run_uuid": params[0], "status": params[9], "hidden": False})
            self._result = (newid,)

    def fetchone(self):
        return self._result


def _run_row(run_uuid, status="passed"):
    return (run_uuid, "bal-1", "https://t", "smoke", "qa", 3, 0, 0, 1200, status, "[]", "manual", None, None)


def test_upsert_run_is_idempotent_per_run_uuid():
    cur = _RunTableCursor()
    first = app.upsert_run(cur, _run_row("run-1", "failed"))
    # A retried POST for the same run_uuid updates the existing row instead of inserting a second one.
    second = app.upsert_run(cur, _run_row("run-1", "passed"))
    assert first == second
    assert len(cur.rows) == 1
    assert cur.rows[0]["status"] == "passed"
    # Concurrent retries are serialised by a per-run advisory lock taken before the update.
    assert cur.sql[0].startswith("SELECT pg_advisory_xact_lock")
    # A different run still gets its own row.
    third = app.upsert_run(cur, _run_row("run-2"))
    assert third != first and len(cur.rows) == 2


def test_upsert_run_keeps_soft_hide_and_targets_oldest_duplicate():
    # Legacy DB with duplicates from before the fix: only the oldest row is updated, hidden stays as is.
    cur = _RunTableCursor(
        [
            {"id": 5, "run_uuid": "run-1", "status": "failed", "hidden": True},
            {"id": 9, "run_uuid": "run-1", "status": "failed", "hidden": False},
        ]
    )
    assert app.upsert_run(cur, _run_row("run-1", "passed")) == 5
    assert cur.rows[0]["status"] == "passed" and cur.rows[0]["hidden"] is True
    assert cur.rows[1]["status"] == "failed"
    update_sql = [q for q in cur.sql if q.startswith("UPDATE qa_runs")][0]
    assert "hidden" not in update_sql and "created_at" not in update_sql


def test_normalize_checks():
    assert app.normalize_checks(None) is None and app.normalize_checks([]) is None and app.normalize_checks(["x"]) is None
    row = app.normalize_checks(
        [{"name": "n" * 300, "state": "ok", "ms": 12.7, "rules": True, "evil": 1, "finds": ["a"], "steps": [{"name": "s", "failed": 1}, "x"], "note": ""}]
    )[0]
    assert row == {"state": "ok", "name": "n" * 200, "ms": 12, "finds": ["a"], "steps": [{"name": "s", "failed": True}]}
    assert app.normalize_checks([{"state": "great"}, {}]) == [{"state": "skipped"}] * 2  # unknown never reads as passed
    assert len(app.normalize_checks([{"state": "ok"}] * (app.MAX_CHECKS + 1))) == app.MAX_CHECKS


def test_upsert_run_empty_uuid_always_inserts():
    cur = _RunTableCursor()
    app.upsert_run(cur, _run_row(""))
    app.upsert_run(cur, _run_row(""))
    assert len(cur.rows) == 2
    assert not any(q.startswith("UPDATE") or "advisory" in q for q in cur.sql)


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"ok  {name}")
    print("OK")
