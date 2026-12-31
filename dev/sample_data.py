"""Sample results for development, made up. dev/start.sh runs this inside the ingest container; it does nothing once there are runs."""

import json
import os
import urllib.request

import psycopg2

SITE = "https://www.example.com"


def finding(tool, severity, name, reference, detail, path="/"):
    return {"tool": tool, "severity": severity, "name": name, "url": SITE + path, "reference": reference, "detail": detail}


ALT = finding("axe", "high", "Images must have alternative text", "image-alt", "The picture in the header has no alternative text.")
CONTRAST = finding(
    "axe", "medium", "Elements must meet minimum color contrast ratio thresholds", "color-contrast", "Grey text on white: contrast 3.1, needed 4.5.", "/courses"
)
BUTTON = finding("axe", "high", "Buttons must have discernible text", "button-name", "The search button has no name.", "/courses")
HSTS = finding("basecheck", "medium", "Strict-Transport-Security header missing", "", "Browsers may still open the site without encryption.")
FRAME = finding("basecheck", "low", "X-Content-Type-Options header missing", "", "Browsers may guess the type of a file.")
IMAGES = finding("lighthouse", "low", "Improve image delivery", "audit:image-delivery-insight", "Improve image delivery (save ~1200ms, ~1850KB)")
DESCRIPTION = finding("lighthouse", "low", "Document does not have a meta description", "audit:meta-description", "Document does not have a meta description")


def run(days, suite, passed, failed, findings=(), checks=None, seconds=20, **more):
    counts = {s: sum(f["severity"] == s for f in findings) for s in ("critical", "high", "medium", "low", "info")}
    kpis = {"severity_counts": counts, "findings_total": len(findings), **more.pop("kpis", {})}
    return days, {
        "suite": suite,
        "stage": more.pop("stage", suite),
        "target": SITE + "/",
        "passed": passed,
        "failed": failed,
        "skipped": 0,
        "duration_ms": seconds * 1000,
        "findings": list(findings),
        "severity_counts": counts,
        "kpis": kpis,
        "checks": checks,
        **more,
    }


def pages(*rows):
    return [{"url": SITE + path, "state": state, "rules": rules} for path, state, rules in rows]


def speed(days, performance, seo, lcp, findings):
    return run(
        days,
        "lighthouse",
        1,
        0,
        findings,
        seconds=41,
        tool_versions={"lighthouse": "13.0.0"},
        kpis={
            "form_factor": "mobile",
            "scores": {"performance": performance, "seo": seo, "best-practices": 96},
            "cwv": {"lcp_ms": lcp, "tbt_ms": 180, "fcp_ms": 1500, "si_ms": 3900, "cls": 0.02},
        },
    )


RUNS = [
    run(15, "accessibility", 1, 3, [ALT, BUTTON, CONTRAST], pages(("/", "failed", 38), ("/courses", "failed", 36))),
    speed(14, 58, 83, 4900, [IMAGES, DESCRIPTION]),
    run(13, "smoke", 9, 2, kpis={"pass_rate": 0.82}, seconds=64),
    run(8, "basecheck", 1, 0, [HSTS, FRAME], stage="security", seconds=3),
    run(7, "accessibility", 1, 1, [ALT, CONTRAST], pages(("/", "failed", 38), ("/courses", "ok", 41))),
    speed(6, 71, 92, 3400, [IMAGES]),
    run(5, "smoke", 11, 0, kpis={"pass_rate": 1.0}, seconds=58),
    run(1, "accessibility", 1, 0, [CONTRAST], pages(("/", "ok", 41), ("/courses", "ok", 41))),
    run(1, "basecheck", 1, 0, [FRAME], stage="security", seconds=3),
    speed(0, 88, 100, 2300, []),
    run(0, "smoke", 12, 0, kpis={"pass_rate": 1.0}, seconds=55),
]


def main():
    conn = psycopg2.connect(
        host=os.environ.get("PGHOST", "postgres"),
        dbname=os.environ.get("PGDATABASE", "sqa"),
        user=os.environ.get("PGUSER", "sqa"),
        password=os.environ["PGPASSWORD"],
    )
    with conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM qa_runs")
        if cur.fetchone()[0]:
            print("There are results already, no sample data added.")
            return
        for number, (days, body) in enumerate(RUNS, 1):
            body["run_uuid"] = f"5a3b1e00-0000-4000-8000-{number:012d}"
            request = urllib.request.Request(
                "http://127.0.0.1:8080/ingest",
                json.dumps(body).encode(),
                {"Content-Type": "application/json", "Authorization": "Bearer " + os.environ["INGEST_TOKEN"]},
            )
            urllib.request.urlopen(request, timeout=20).close()
            cur.execute(
                "UPDATE qa_runs SET created_at = now() - make_interval(days => %s, mins => %s) WHERE run_uuid = %s", (days, 200 - 9 * number, body["run_uuid"])
            )
    print(f"{len(RUNS)} sample results added for {SITE}.")


if __name__ == "__main__":
    main()
