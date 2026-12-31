"""Findings that are ignored from now on: one rule per finding and site, reversible.

A rule marks its findings `hidden`, in the stored runs and, through the ingest, in every new one. So whatever reads
findings only has to leave out hidden ones. Every write function commits.
"""

import json
import uuid as uuidlib

SECTIONS = ("smoke", "security", "accessibility", "lighthouse")  # a load test has measured values, no findings
MAX_FINDINGS = 1000
MAX_REASON = 255

# Same sections as SUITE_GROUPS in resultqueries.py, same site as its SITE_SQL.
_SECTION = "CASE WHEN r.suite IN ('e2e', 'custom', 'scope') THEN 'smoke' WHEN r.suite = 'basecheck' THEN 'security' ELSE r.suite END"
_SITE = "lower(substring(r.target from '^(?:https?://)?([^/?#]+)'))"
_PAGE = "COALESCE(rtrim(substring(f.url from '^(?:https?://)?([^?#]+)'), '/'), '')"
# A visual change carries its measured distance as reference, so it would never match again.
_REFERENCE = "CASE WHEN f.tool = 'visual' THEN '' ELSE COALESCE(f.reference, '') END"
_RANK = "COALESCE(array_position(ARRAY['critical', 'high', 'medium', 'low'], {}), 5)"
# These say that a check did not run. Hiding them would make a run without a result look clean.
_NO_RESULT = "(COALESCE(f.reference, '') LIKE 'error:%%' OR f.reference = 'scan-incomplete' OR f.name = 'Login failed')"

_APPLY = f"""
UPDATE sqa_findings f SET hidden = true, hidden_by = i.created_by, hidden_at = now(), hidden_reason = i.reason,
       ignore_uuid = i.uuid
  FROM sqa_ignore i, qa_runs r
 WHERE r.run_uuid = f.run_uuid AND NOT f.hidden AND i.section = {_SECTION} AND i.site = {_SITE}
   AND i.tool = f.tool AND i.name = f.name AND i.reference = {_REFERENCE} AND NOT {_NO_RESULT}
   AND (i.pages IS NULL OR i.pages ? {_PAGE}) AND {_RANK.format("f.severity")} >= {_RANK.format("i.severity")}
   AND """

_COLS = "uuid, section, site, tool, name, reference, severity, pages, reason, created_at"


class IgnoreError(Exception):
    """A fixed code, safe to show."""


def apply_query(run_uuids):
    """(sql, params) that hides the ignored findings of these runs."""
    return _APPLY + "f.run_uuid = ANY(%s)", [[str(u) for u in run_uuids]]


def apply_to_runs(cur, run_uuids):
    """Hide the ignored findings of these runs, inside the transaction of the caller."""
    cur.execute("SELECT to_regclass('sqa_ignore') IS NOT NULL")
    if cur.fetchone()[0]:  # the ingest can be newer than the schema
        cur.execute(*apply_query(run_uuids))


def add(conn, finding_ids, whole_site=False, reason="", created_by=""):
    """Ignore what these findings report, on their pages or on the whole site. Returns the number of rules."""
    if not isinstance(finding_ids, list) or not 0 < len(finding_ids) <= MAX_FINDINGS:
        raise IgnoreError("ignore_bad_findings")
    if not all(type(i) is int and 0 < i < 2**63 for i in finding_ids):
        raise IgnoreError("ignore_bad_findings")
    reason = " ".join(str(reason or "").split())[:MAX_REASON]
    with conn, conn.cursor() as cur:
        cur.execute("LOCK TABLE sqa_ignore IN SHARE ROW EXCLUSIVE MODE")
        cur.execute(
            f"SELECT DISTINCT {_SECTION}, {_SITE}, f.tool, f.name, {_REFERENCE}, {_PAGE}, f.severity, "
            f"{_RANK.format('f.severity')} AS rank FROM sqa_findings f JOIN qa_runs r ON r.run_uuid = f.run_uuid "
            f"WHERE f.id = ANY(%s) AND NOT {_NO_RESULT} ORDER BY rank",
            (finding_ids,),
        )
        rules = {}
        for *key, page, severity, _ in cur.fetchall():
            if key[0] in SECTIONS and key[1]:
                rules.setdefault(tuple(key), (severity, set()))[1].add(page)  # the worst severity comes first
        if not rules:
            raise IgnoreError("ignore_not_possible")
        uuids = []
        for key, (severity, pages) in rules.items():
            cur.execute("SELECT uuid, pages, severity FROM sqa_ignore WHERE section = %s AND site = %s AND tool = %s AND name = %s AND reference = %s", key)
            old = cur.fetchone()
            if old:
                pages |= set(old[1] or ())
                severity = min(severity, old[2], key=_rank)
            packed = None if whole_site or (old and old[1] is None) else json.dumps(sorted(pages))
            cur.execute(
                "INSERT INTO sqa_ignore (uuid, section, site, tool, name, reference, severity, pages, reason, created_by) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (section, site, tool, name, reference) "
                "DO UPDATE SET severity = EXCLUDED.severity, pages = EXCLUDED.pages, created_by = EXCLUDED.created_by, "
                "created_at = now(), reason = COALESCE(NULLIF(EXCLUDED.reason, ''), sqa_ignore.reason) RETURNING uuid",
                (str(uuidlib.uuid4()), *key, severity, packed, reason, str(created_by)[:64]),
            )
            uuids.append(cur.fetchone()[0])
        cur.execute(_APPLY + "i.uuid = ANY(%s)", (uuids,))
        return len(uuids)


def _rank(severity):
    order = ("critical", "high", "medium", "low")
    return order.index(severity) if severity in order else len(order)


def remove(conn, rule_uuid):
    """Take a rule back; its findings are visible again, except in runs that are hidden themselves."""
    with conn, conn.cursor() as cur:
        cur.execute("DELETE FROM sqa_ignore WHERE uuid = %s", (str(rule_uuid),))
        if not cur.rowcount:
            raise IgnoreError("ignore_not_found")
        cur.execute(
            "UPDATE sqa_findings f SET ignore_uuid = NULL, hidden = h.run, "
            "hidden_by = CASE WHEN h.run THEN f.hidden_by END, hidden_at = CASE WHEN h.run THEN f.hidden_at END, "
            "hidden_reason = CASE WHEN h.run THEN f.hidden_reason END "
            "FROM (SELECT run_uuid, bool_or(hidden) AS run FROM qa_runs GROUP BY run_uuid) h "
            "WHERE h.run_uuid = f.run_uuid AND f.ignore_uuid = %s",
            (str(rule_uuid),),
        )


def list_rules(conn, section):
    """Newest first."""
    if section not in SECTIONS:
        raise IgnoreError("ignore_bad_section")
    with conn, conn.cursor() as cur:
        cur.execute(f"SELECT {_COLS} FROM sqa_ignore WHERE section = %s ORDER BY created_at DESC, id DESC", (section,))
        names = [c[0] for c in cur.description]
        return [{**dict(zip(names, row)), "created_at": row[-1].isoformat()} for row in cur.fetchall()]


def adjust_run(run):
    """Take the hidden findings out of the numbers and the status of a run read with run_sql(); the stored run stays as it is.

    `ignored` arrives as {counts: {severity: n}, failing: n, audits: [id]} and leaves as the number of hidden findings.
    """
    out = run.get("ignored") or {}
    counts, failing = out.get("counts") or {}, out.get("failing") or 0
    run["ignored"] = sum(counts.values())
    if not counts:
        return run
    kpis = run["kpis"] = dict(run.get("kpis") or {})
    if isinstance(kpis.get("severity_counts"), dict):
        kpis["severity_counts"] = {s: max(0, int(n or 0) - counts.get(s, 0)) for s, n in kpis["severity_counts"].items()}
    parts = kpis.get("score_parts")
    if isinstance(parts, dict):  # runs of older runners do not have it: their scores stay
        kpis["scores"] = {**(kpis.get("scores") or {}), **_scores(parts, out.get("audits") or [])}
    failed, passed = int(run.get("failed") or 0), int(run.get("passed") or 0)
    if failing and failed:
        run["failed"] = max(0, failed - failing)
        if not run["failed"] and passed and run.get("status") == "failed":  # nothing passed: never green
            run["status"] = "passed"
        if kpis.get("pass_rate") is not None and passed + run["failed"]:
            kpis["pass_rate"] = round(passed / (passed + run["failed"]), 4)
    return run


def _scores(parts, audits):
    """The Lighthouse scores without these audits: the weighted mean of the others."""
    scores = {}
    for category, part in parts.items():
        lost = [part["audits"][a] for a in audits if a in part["audits"]]
        weight = part["weight"] - sum(w for w, _ in lost)
        if lost and weight > 0:
            scores[category] = round(100 * (part["points"] - sum(w * s for w, s in lost)) / weight)
    return scores


def run_sql(alias="qa_runs"):
    """Column of a run query for adjust_run(). A run that is hidden as a whole keeps its numbers.

    failing = findings the suites count as `failed`: a failed test, a severe finding of a scanner, a missed target value of
    Lighthouse.
    """
    failing = (
        "CASE f.tool WHEN 'playwright' THEN starts_with(f.name, 'Test failed: ') "
        "WHEN 'lighthouse' THEN f.reference ~ '^(score|metric):' WHEN 'visual' THEN false "
        f"ELSE f.severity IN ('critical', 'high') AND {alias}.suite IN ('security', 'accessibility') "
        f"OR f.severity IN ('critical', 'high', 'medium') AND {alias}.suite = 'basecheck' END"
    )
    hidden = f"FROM sqa_findings f WHERE f.run_uuid = {alias}.run_uuid AND (f.ignore_uuid IS NOT NULL OR f.hidden AND NOT {alias}.hidden)"
    return (
        "(SELECT jsonb_build_object('counts', (SELECT jsonb_object_agg(severity, n) FROM (SELECT severity, count(*) AS n "
        f"{hidden} GROUP BY severity) c), 'failing', (SELECT count(*) {hidden} AND {failing}), "
        f"'audits', (SELECT jsonb_agg(DISTINCT substr(f.reference, 7)) {hidden} AND f.reference ~ '^audit:' "
        # the scores of the run are those of its start page
        f"AND ({alias}.kpis->'pages' IS NULL OR f.url = {alias}.target)))) AS ignored"
    )
