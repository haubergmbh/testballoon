"""Queries for runs, findings and screenshots as (sql, params), and the notes on screenshots. No database, no request."""

import html
import json
import re
from html.parser import HTMLParser

import ignorelib

# What was chosen in the start dialog, as one word for "start again" (frontend: again.js); NULL = not known. j: the job of the run.
STARTED_SQL = (
    "CASE WHEN j.kind = 'scan' THEN CASE WHEN j.params->>'mode' = 'active' THEN 'active' ELSE 'gentle' END "
    "WHEN j.kind = 'a11y' AND j.params ? 'roles' THEN 'area' "
    "WHEN j.kind <> 'qa' THEN NULL "
    "WHEN j.params ? 'spec_uuid' THEN 'saved:' || (j.params->>'spec_uuid') "
    "WHEN j.params->>'crawl' = 'true' THEN CASE WHEN j.params->>'shots' = 'true' THEN 'shots' ELSE 'follow' END "
    "WHEN j.params->>'suite' IN ('smoke', 'journey') THEN 'standard' "
    "WHEN j.params->>'suite' = 'scope' THEN CASE WHEN j.params->'roles'->>1 IS NOT NULL THEN 'roles' "
    "WHEN j.params ? 'roles' OR j.params ? 'app' THEN 'released' ELSE 'pages' END END"
)

RUN_COLS = (
    "id, run_uuid, created_at, target, suite, stage, status, passed, failed, skipped, "
    "duration_ms, origin, kpis, tool_meta, hidden, "
    # 'false' = the screenshots were switched off for this run
    "(SELECT j.params->>'capture' FROM runner_job j WHERE j.run_uuid = qa_runs.run_uuid) AS capture, "
    # the name of the saved test
    "COALESCE((SELECT j.params->>'name' FROM runner_job j WHERE j.run_uuid = qa_runs.run_uuid LIMIT 1), "
    "(SELECT s.name FROM run_start b JOIN sqa_spec s ON s.uuid::text = b.spec_uuid WHERE b.run_uuid = qa_runs.run_uuid LIMIT 1)) AS test_name, "
    # load test minutes it was charged, NULL = not known
    "(SELECT j.minutes FROM runner_job j WHERE j.run_uuid = qa_runs.run_uuid LIMIT 1) AS minutes, "
    f"COALESCE((SELECT {STARTED_SQL} FROM runner_job j WHERE j.run_uuid = qa_runs.run_uuid LIMIT 1), "
    "(SELECT 'saved:' || b.spec_uuid FROM run_start b WHERE b.run_uuid = qa_runs.run_uuid AND b.spec_uuid <> '' LIMIT 1)) AS choice, " + ignorelib.run_sql()
)

# What the traffic light of a run depends on (frontend: runlight.js): the kinds of its visible findings, without their texts.
# The audits are those with `blocks` in audits.js.
DECIDING_SQL = (
    "(SELECT jsonb_agg(DISTINCT jsonb_build_object('tool', f.tool, 'severity', f.severity, "
    "'name', CASE WHEN f.name LIKE '%%third-party%%' THEN 'third-party' ELSE '' END, "
    "'reference', CASE WHEN k.own THEN f.reference ELSE '' END, 'url', CASE WHEN k.own THEN f.url END)) "
    "FROM sqa_findings f, LATERAL (SELECT COALESCE(f.reference ~ "
    "'^(error:.*|scan-incomplete|audit:(is-crawlable|http-status-code|is-on-https))$', false) AS own) k "
    "WHERE f.run_uuid = qa_runs.run_uuid AND f.ignore_uuid IS NULL AND (qa_runs.hidden OR NOT f.hidden)) AS deciding"
)

# A dashboard section lists the runs of several suites (frontend: routes.js sectionOf): the signed-in standard test
# ('e2e'), library tests ('custom') and the companion test ('scope') belong to QA, the basic check
# ('basecheck') to Security.
SUITE_GROUPS = {"smoke": ("smoke", "e2e", "custom", "scope"), "security": ("security", "basecheck")}

# Runs store the address they used: with or without scheme, with or without a path (load runs only the host).
# The target filter therefore compares hosts. SITE_SQL and site_of() must cut the same way.
SITE_SQL = "lower(substring(target from '^(?:https?://)?([^/?#]+)'))"


def site_of(target):
    """The host (and port) of a stored target or a filter value."""
    m = re.match(r"(?:https?://)?([^/?#]+)", str(target))
    return m.group(1).lower() if m else ""


def build_runs_query(suite="", targets=None, include_hidden=False, limit=100, asc=False, suites=None, evaluated=False):
    """Build the (sql, params) for the run list. `targets` (list) is an allow-list of sites (hosts or
    URLs); empty/None means all. `suites` are those the session may see, None = all. `evaluated`: only runs with an AI evaluation. Filters and ordering stay fully parameterised (no string-concatenated values)."""
    where = ["(%s OR NOT hidden)"]
    params = [bool(include_hidden)]
    if suite:
        where.append("suite = ANY(%s)")
        params.append(list(SUITE_GROUPS.get(suite, (suite,))))
    if suites is not None:
        where.append("suite = ANY(%s)")
        params.append(list(suites))
    if targets:
        where.append(f"{SITE_SQL} = ANY(%s)")
        params.append([site_of(t) for t in targets])
    if evaluated:
        where.append("EXISTS (SELECT 1 FROM sqa_ai_eval e WHERE e.run_uuid = qa_runs.run_uuid AND e.mode = 'evaluate' AND NOT e.hidden)")
    order = "ASC" if asc else "DESC"
    params.append(int(limit))
    cols = RUN_COLS if asc else f"{RUN_COLS}, {DECIDING_SQL}"  # the charts need no light
    sql = f"SELECT {cols} FROM qa_runs WHERE " + " AND ".join(where) + f" ORDER BY created_at {order} LIMIT %s"
    return sql, params


def build_hide_query(scope, ids, hidden, userid="", reason=""):
    """Build the list of (sql, params) UPDATEs to soft-hide/restore runs or findings.

    scope='run'     -> keyed by run_uuid (text ids) and cascades to the run's findings AND screenshots,
                       so hiding a run hides its whole detail set and restoring brings it back as one unit.
    scope='finding' -> keyed by sqa_findings.id (integer ids).
    scope='screenshot' -> keyed by sqa_screenshot.id (integer ids) — hide a single page capture.
    scope='compare' -> keyed by sqa_compare.uuid (text ids); its AI evaluations stay with it.
    Findings under a permanent rule (ignorelib) keep it: they come back only when the rule is taken back.
    hidden=True sets the flag + audit (hidden_by/at/reason); hidden=False clears all of them (restore).
    Raises ValueError on an unknown scope, empty ids, or non-integer finding/screenshot ids."""
    ids = list(ids or [])
    if not ids:
        raise ValueError("empty ids")
    if hidden:
        setcols = "hidden = true, hidden_by = %s, hidden_at = now(), hidden_reason = %s"
        setargs = [str(userid)[:64], str(reason or "")[:255]]
    else:
        setcols = "hidden = false, hidden_by = NULL, hidden_at = NULL, hidden_reason = NULL"
        setargs = []
    keep = "" if hidden else " AND ignore_uuid IS NULL"
    if scope == "run":
        run_ids = [str(x) for x in ids]
        return [
            (f"UPDATE qa_runs SET {setcols} WHERE run_uuid = ANY(%s)", setargs + [run_ids]),
            (f"UPDATE sqa_findings SET {setcols} WHERE run_uuid = ANY(%s){keep}", setargs + [run_ids]),
            (f"UPDATE sqa_screenshot SET {setcols} WHERE run_uuid = ANY(%s)", setargs + [run_ids]),
        ]
    if scope == "finding":
        find_ids = [int(x) for x in ids]  # ValueError on non-int → 400 at the caller
        return [(f"UPDATE sqa_findings SET {setcols} WHERE id = ANY(%s){keep}", setargs + [find_ids])]
    if scope == "screenshot":
        shot_ids = [int(x) for x in ids]  # sqa_screenshot.id (integer) — ValueError on non-int → 400
        return [(f"UPDATE sqa_screenshot SET {setcols} WHERE id = ANY(%s)", setargs + [shot_ids])]
    if scope == "compare":
        return [(f"UPDATE sqa_compare SET {setcols} WHERE uuid = ANY(%s)", setargs + [[str(x) for x in ids]])]
    raise ValueError("bad scope")


def parse_csv_param(value):
    """Split a comma-separated query value into a de-duplicated, order-preserving list of non-empty items."""
    out = []
    for part in (value or "").split(","):
        part = part.strip()
        if part and part not in out:
            out.append(part)
    return out


# The list/compare projection NEVER exposes s3_key/thumb_key (they are paths in the store); the client
# fetches an image by row id via /api/screenshot/<id>. has_thumb is a computed boolean so the UI knows
# whether a thumbnail variant exists without seeing the key.
SCREENSHOT_LIST_COLS = (
    "s.id, s.run_uuid, s.kind, s.page_url, s.group_key, s.width, s.height, s.sha256, s.phash, s.meta, s.created_at, "
    "(s.thumb_key IS NOT NULL AND s.thumb_key <> '') AS has_thumb, s.hidden, "
    "EXISTS (SELECT 1 FROM sqa_annotation a WHERE a.run_uuid = s.run_uuid AND a.group_key = s.group_key "
    "AND (COALESCE(a.note_html, '') <> '' OR COALESCE(a.markup::text, '[]') NOT IN ('[]', 'null'))) "
    "AS has_annotation, "
    # Visual-regression marker: did this page's pixels change vs its most recent EARLIER
    # run? (same group_key, prior created_at, different sha256). Carries the compared-against run for hover.
    "(prev.sha256 IS NOT NULL AND prev.sha256 <> s.sha256) AS changed, "
    "prev.run_uuid AS changed_from_run, prev.created_at AS changed_from_at"
)

# The prior-run lookup joined in per row (most recent earlier capture of the same page).
SCREENSHOT_PREV_JOIN = (
    "LEFT JOIN LATERAL (SELECT p.sha256, p.run_uuid, p.created_at FROM sqa_screenshot p "
    "WHERE p.group_key = s.group_key AND p.created_at < s.created_at "
    "ORDER BY p.created_at DESC LIMIT 1) prev ON true"
)


def build_screenshots_query(run_uuids, include_hidden=False, kind=""):
    """(sql, params) for a run's / several runs' screenshots. `run_uuids` (list) selects the runs; `kind`
    optionally filters. Joins each row against its most recent EARLIER capture of the same page to flag
    `changed`. Fully parameterised. Ordered by group_key so pair_screenshots sees same-page rows adjacently."""
    where = ["s.run_uuid = ANY(%s)", "(%s OR NOT s.hidden)"]
    params = [list(run_uuids or []), bool(include_hidden)]
    if kind:
        where.append("s.kind = %s")
        params.append(kind)
    sql = f"SELECT {SCREENSHOT_LIST_COLS} FROM sqa_screenshot s {SCREENSHOT_PREV_JOIN} WHERE " + " AND ".join(where) + " ORDER BY s.group_key, s.run_uuid, s.id"
    return sql, params


def pair_screenshots(rows, run_order):
    """Group screenshot rows by group_key into cross-run compare groups. Returns a
    list of {group_key, page_url, shots:[<per-run shot or None, in run_order>], status}. status is
    relative to the baseline (run_order[0]): common (all runs have it), removed (baseline has it, some
    later run does not), new (baseline lacks it, a later run has it), else partial. Pure → unit-testable."""
    order = [str(r) for r in (run_order or [])]
    idx = {uuid: i for i, uuid in enumerate(order)}
    groups = {}
    for row in rows or []:
        gk = row.get("group_key") or ""
        group = groups.setdefault(gk, {"group_key": gk, "page_url": row.get("page_url"), "shots": [None] * len(order)})
        run_uuid = str(row.get("run_uuid"))
        if run_uuid in idx:
            group["shots"][idx[run_uuid]] = {
                "id": row.get("id"),
                "run_uuid": run_uuid,
                # group_key + page_url so the compare's per-side editor can load/save that screen's
                # annotation (keyed by run_uuid + group_key) and show its URL header.
                "group_key": gk,
                "page_url": row.get("page_url"),
                "has_thumb": bool(row.get("has_thumb")),
                "width": row.get("width"),
                "height": row.get("height"),
                "sha256": row.get("sha256"),
            }
        if not group["page_url"] and row.get("page_url"):
            group["page_url"] = row.get("page_url")
    out = []
    for gk in sorted(groups.keys()):
        group = groups[gk]
        present = [shot is not None for shot in group["shots"]]
        baseline = present[0] if present else False
        if present and all(present):
            status = "common"
        elif baseline:
            status = "removed"
        elif any(present):
            status = "new"
        else:
            status = "partial"
        group["status"] = status
        out.append(group)
    return out


class _NoteSanitizer(HTMLParser):
    """Rebuilds a note from an allowlist: known formatting tags without attributes, links with a safe href."""

    TAGS = {
        "b",
        "strong",
        "i",
        "em",
        "u",
        "s",
        "strike",
        "p",
        "div",
        "span",
        "br",
        "hr",
        "ul",
        "ol",
        "li",
        "blockquote",
        "code",
        "pre",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "a",
    }
    VOID = {"br", "hr"}
    DROP = {"script", "style", "template", "noscript", "iframe", "svg", "math", "object", "title", "textarea"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.open, self.skip = [], [], []

    def handle_starttag(self, tag, attrs):
        if tag in self.DROP:
            self.skip.append(tag)
        if self.skip or tag not in self.TAGS:
            return
        attr = ""
        if tag == "a":
            href = (dict(attrs).get("href") or "").strip()
            if re.match(r"(?i)(https?://|mailto:|#)", href):
                attr = f' href="{html.escape(href)}" target="_blank" rel="noopener noreferrer"'
        self.out.append(f"<{tag}{attr}>")
        if tag not in self.VOID:
            self.open.append(tag)

    def handle_startendtag(self, tag, attrs):
        if tag in self.VOID:
            self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
            return
        if tag in self.open:
            while self.open:
                last = self.open.pop()
                self.out.append(f"</{last}>")
                if last == tag:
                    break

    def handle_data(self, data):
        if not self.skip:
            self.out.append(html.escape(data, quote=False))


def sanitize_html(value):
    """Allowlist sanitiser for the per-page note. Applied when a note is saved and again when it is read:
    imported data and notes from older versions pass through it too. Pure → unit-testable."""
    if not isinstance(value, str):
        return ""
    parser = _NoteSanitizer()
    parser.feed(value[:20000])
    parser.close()
    return "".join(parser.out) + "".join(f"</{t}>" for t in reversed(parser.open))


def build_annotation_upsert(run_uuid, group_key, note_html, markup, author):
    """(sql, params) upserting one page's annotation (note + vector markup) keyed by (run_uuid, group_key).
    markup is JSON-encoded; author + updated_at are refreshed on conflict. Pure → unit-testable."""
    sql = (
        "INSERT INTO sqa_annotation (run_uuid, group_key, note_html, markup, author) "
        "VALUES (%s, %s, %s, %s, %s) "
        "ON CONFLICT (run_uuid, group_key) DO UPDATE SET "
        "note_html = EXCLUDED.note_html, markup = EXCLUDED.markup, author = EXCLUDED.author, "
        "updated_at = now()"
    )
    return sql, [str(run_uuid), str(group_key), note_html, json.dumps(markup or []), str(author or "")[:64]]
