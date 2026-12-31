#!/usr/bin/env python3
"""Pure-function tests for the dashboard query builders (no DB, no HTTP, no pytest required).

Run: `python3 test_server.py` → exits 0 and prints OK on success. Not shipped in the image (the
Dockerfile leaves tests out). psycopg2 is stubbed so server.py imports without the driver.
"""

import os
import re
import sys
import types

# Stub the native/optional deps so importing server.py needs no driver / key material.
sys.modules.setdefault("psycopg2", types.ModuleType("psycopg2"))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "db"))

import resultqueries  # noqa: E402
import server  # noqa: E402


def test_parse_csv_param():
    assert resultqueries.parse_csv_param("") == []
    assert resultqueries.parse_csv_param(None) == []
    assert resultqueries.parse_csv_param("a.example") == ["a.example"]
    # Trims, drops empties, de-dupes, preserves order.
    assert resultqueries.parse_csv_param(" a , b , a , ") == ["a", "b"]


def test_build_runs_query_defaults():
    sql, params = resultqueries.build_runs_query()
    assert "FROM qa_runs" in sql and "ORDER BY created_at DESC" in sql and sql.endswith("LIMIT %s")
    # hidden-guard flag first, limit last; no suite/target predicates.
    assert params == [False, 100]
    assert "suite = %s" not in sql and resultqueries.SITE_SQL not in sql


def test_build_runs_query_suite_and_targets():
    sql, params = resultqueries.build_runs_query(suite="load", targets=["a", "b"], include_hidden=True, limit=50, asc=True)
    assert "suite = ANY(%s)" in sql and f"{resultqueries.SITE_SQL} = ANY(%s)" in sql
    assert "ORDER BY created_at ASC" in sql
    # order: include_hidden, suites(list), targets(list), limit
    assert params == [True, ["load"], ["a", "b"], 50]


def test_target_filter_compares_hosts():
    # The same site is stored as URL, URL with path and bare host (load runs).
    for t in ("https://A.example", "https://a.example/?lh=x", "http://a.example/p", "a.example", "a.example/p"):
        assert resultqueries.site_of(t) == "a.example"
    assert resultqueries.site_of("https://a.example:8443/x") == "a.example:8443"
    assert resultqueries.site_of("") == ""
    assert resultqueries.build_runs_query(targets=["https://a.example/?x=1"])[1] == [False, ["a.example"], 100]


def test_build_runs_query_section_groups():
    # Library runs (custom) show under QA, the base check under Security.
    assert resultqueries.build_runs_query(suite="smoke")[1][1] == ["smoke", "e2e", "custom", "scope"]
    assert resultqueries.build_runs_query(suite="security")[1][1] == ["security", "basecheck"]


def test_build_runs_query_empty_targets_is_all():
    # Empty/None targets must NOT add a target predicate (default = all base URLs).
    for tg in (None, [], ""):
        sql, params = resultqueries.build_runs_query(targets=tg)
        assert resultqueries.SITE_SQL not in sql
        assert params == [False, 100]


def test_build_hide_query_run_cascades():
    stmts = resultqueries.build_hide_query("run", ["u1", "u2"], hidden=True, userid="42", reason="dupe")
    # Run hide cascades to findings AND screenshots.
    assert len(stmts) == 3
    run_sql, run_params = stmts[0]
    find_sql, find_params = stmts[1]
    shot_sql, shot_params = stmts[2]
    assert run_sql.startswith("UPDATE qa_runs SET hidden = true") and "run_uuid = ANY(%s)" in run_sql
    assert find_sql.startswith("UPDATE sqa_findings SET hidden = true") and "run_uuid = ANY(%s)" in find_sql
    assert shot_sql.startswith("UPDATE sqa_screenshot SET hidden = true") and "run_uuid = ANY(%s)" in shot_sql
    # audit args first (clamped types), the run_uuid list last.
    assert run_params == ["42", "dupe", ["u1", "u2"]]
    assert find_params == ["42", "dupe", ["u1", "u2"]]
    assert shot_params == ["42", "dupe", ["u1", "u2"]]


def test_build_hide_query_finding_by_int_id():
    stmts = resultqueries.build_hide_query("finding", ["7", 9], hidden=True, userid="1", reason="")
    assert len(stmts) == 1
    sql, params = stmts[0]
    assert "UPDATE sqa_findings SET hidden = true" in sql and "id = ANY(%s)" in sql
    # finding ids are coerced to int.
    assert params == ["1", "", [7, 9]]


def test_build_hide_query_screenshot_by_int_id():
    stmts = resultqueries.build_hide_query("screenshot", ["3", 4], hidden=True, userid="9", reason="dupe")
    assert len(stmts) == 1
    sql, params = stmts[0]
    assert "UPDATE sqa_screenshot SET hidden = true" in sql and "id = ANY(%s)" in sql
    # screenshot ids are coerced to int.
    assert params == ["9", "dupe", [3, 4]]


def test_build_hide_query_unhide_clears_audit():
    stmts = resultqueries.build_hide_query("run", ["u1"], hidden=False)
    run_sql, run_params = stmts[0]
    assert "hidden = false" in run_sql and "hidden_by = NULL" in run_sql and "hidden_reason = NULL" in run_sql
    # No audit args on restore — only the id list.
    assert run_params == [["u1"]]


def test_build_hide_query_reason_clamped():
    stmts = resultqueries.build_hide_query("run", ["u1"], hidden=True, userid="u" * 100, reason="r" * 400)
    _, run_params = stmts[0]
    assert len(run_params[0]) == 64 and len(run_params[1]) == 255


def test_build_hide_query_rejects_bad_input():
    for bad in (
        lambda: resultqueries.build_hide_query("bogus", ["u1"], True),
        lambda: resultqueries.build_hide_query("run", [], True),
        lambda: resultqueries.build_hide_query("finding", ["not-an-int"], True),
    ):
        try:
            bad()
            raise AssertionError("expected ValueError")
        except ValueError:
            pass


def test_build_screenshots_query_defaults_and_kind():
    sql, params = resultqueries.build_screenshots_query(["r1", "r2"])
    assert "FROM sqa_screenshot" in sql and "run_uuid = ANY(%s)" in sql
    assert "ORDER BY s.group_key, s.run_uuid, s.id" in sql
    # NEVER select the raw keys; expose only a has_thumb boolean.
    assert "s3_key" not in sql and "thumb_key IS NOT NULL" in sql
    # changed-vs-previous-run flag via the LATERAL prior-run join.
    assert "AS changed" in sql and "LEFT JOIN LATERAL" in sql
    assert params == [["r1", "r2"], False]
    # kind filter appends a predicate + param, in order.
    sql2, params2 = resultqueries.build_screenshots_query(["r1"], include_hidden=True, kind="page")
    assert "kind = %s" in sql2 and params2 == [["r1"], True, "page"]


def test_safe_screenshot_path():
    import os

    root = os.path.realpath(server.SCREENSHOTS_DIR)
    # A normal relative key resolves INSIDE the store dir.
    assert server.safe_screenshot_path("run-9/p.png") == os.path.realpath(os.path.join(root, "run-9/p.png"))
    # Traversal / absolute / empty / non-str → refused.
    assert server.safe_screenshot_path("../etc/passwd") is None
    assert server.safe_screenshot_path("run/../../etc/passwd") is None
    assert server.safe_screenshot_path("/etc/passwd") is None
    assert server.safe_screenshot_path("") is None
    assert server.safe_screenshot_path(None) is None


def test_safe_trace_path():
    import os

    root = os.path.realpath(server.TRACES_DIR)
    # A normal relative path resolves INSIDE the traces dir.
    assert server.safe_trace_path("run-9/desktop.zip") == os.path.realpath(os.path.join(root, "run-9/desktop.zip"))
    # Traversal / absolute / empty / non-str → refused.
    assert server.safe_trace_path("../etc/passwd") is None
    assert server.safe_trace_path("run/../../etc/passwd") is None
    assert server.safe_trace_path("/etc/passwd") is None
    assert server.safe_trace_path("") is None
    assert server.safe_trace_path(None) is None


def test_pair_screenshots_groups_and_status():
    rows = [
        {"id": 1, "run_uuid": "a", "group_key": "https://x/1", "page_url": "https://x/1", "has_thumb": True, "width": 1280, "height": 900, "sha256": "s1"},
        {"id": 2, "run_uuid": "b", "group_key": "https://x/1", "page_url": "https://x/1", "has_thumb": True, "width": 1280, "height": 950, "sha256": "s2"},
        {"id": 3, "run_uuid": "a", "group_key": "https://x/2", "page_url": "https://x/2", "has_thumb": False, "width": 1280, "height": 400, "sha256": "s3"},
        {"id": 4, "run_uuid": "b", "group_key": "https://x/3", "page_url": "https://x/3", "has_thumb": True, "width": 1280, "height": 500, "sha256": "s4"},
    ]
    groups = resultqueries.pair_screenshots(rows, ["a", "b"])
    by_key = {g["group_key"]: g for g in groups}
    # /1 in both runs → common, shots ordered [a, b].
    assert by_key["https://x/1"]["status"] == "common"
    assert by_key["https://x/1"]["shots"][0]["id"] == 1 and by_key["https://x/1"]["shots"][1]["id"] == 2
    # /2 only in baseline a → removed; /3 only in later b → new.
    assert by_key["https://x/2"]["status"] == "removed" and by_key["https://x/2"]["shots"][1] is None
    assert by_key["https://x/3"]["status"] == "new" and by_key["https://x/3"]["shots"][0] is None
    # Groups sorted by key; no raw keys leaked into the shot dicts.
    assert [g["group_key"] for g in groups] == ["https://x/1", "https://x/2", "https://x/3"]
    assert "s3_key" not in by_key["https://x/1"]["shots"][0]
    # Each shot carries group_key + page_url so the compare's per-side editor can load/save its annotation.
    shot1 = by_key["https://x/1"]["shots"][0]
    assert shot1["group_key"] == "https://x/1" and shot1["page_url"] == "https://x/1"


def test_sanitize_html():
    ok = "<p>a <b>b</b> <i>c</i><br></p><ul><li>d &amp; e</li></ul>"
    assert resultqueries.sanitize_html(ok) == ok
    assert resultqueries.sanitize_html(resultqueries.sanitize_html(ok)) == ok
    assert (
        resultqueries.sanitize_html('<a href="https://x/?a=1&amp;b=2" onclick="x()">y</a>')
        == '<a href="https://x/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">y</a>'
    )
    assert resultqueries.sanitize_html('<b style="color:red" class="x">y</b></i>') == "<b>y</b>"
    assert resultqueries.sanitize_html("<b>open") == "<b>open</b>"
    assert resultqueries.sanitize_html(None) == ""


def test_sanitize_html_drops_active_content():
    for evil in (
        "<script>alert(1)</script>",
        "<svg/onload=alert(1)>",
        "<img src=x/onerror=alert(1)>",
        '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
        "<style>b{color:alert}</style>",
        "<svg><style><img src=x onerror=alert(1)></style></svg>",
        "<img src=x onerror=alert(1)//",
        '<a href="java\nscript:alert(1)">y</a>',
        '<a href="&#106;avascript:alert(1)">y</a>',
        "<math><mtext></p><script>alert(1)</script>",
        "<<b>script>alert(1)<</b>/script>",
        "<!--><img src=x onerror=alert(1)>-->",
        "<noscript><p title='</noscript><img onerror=alert(1)>'>",
    ):
        out = resultqueries.sanitize_html("<p>ok</p>" + evil)
        assert out.startswith("<p>ok</p>")
        # Whatever is left is allowlisted markup; text is escaped.
        assert set(re.findall(r"</?([a-z0-9]+)", out)) <= resultqueries._NoteSanitizer.TAGS, out
        assert "=" not in re.sub(r">[^<]*", ">", out), out


def test_build_annotation_upsert():
    sql, params = resultqueries.build_annotation_upsert("r1", "https://x/a", "<b>n</b>", [{"type": "rect"}], "42")
    assert "INSERT INTO sqa_annotation" in sql and "ON CONFLICT (run_uuid, group_key) DO UPDATE" in sql
    assert params[0] == "r1" and params[1] == "https://x/a" and params[2] == "<b>n</b>"
    assert params[3] == '[{"type": "rect"}]' and params[4] == "42"
    # non-list markup / long author coerced.
    _, p2 = resultqueries.build_annotation_upsert("r", "g", "", None, "u" * 100)
    assert p2[3] == "[]" and len(p2[4]) == 64


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
    print(f"OK ({len(fns)} tests)")
