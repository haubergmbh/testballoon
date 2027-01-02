#!/usr/bin/env python3
"""Frontend-smoke static server for the dashboard (CI + local). Serves the built Vite bundle at
/ (as in production) and returns canned JSON for /api/* so the React app renders with data —
without a database or a login. The Playwright smoke (smoke.spec.mjs) drives a real browser against it to catch
build/render regressions (broken JSX, bad imports, runtime crashes) that a bare `vite build` cannot. The
dashboard's real routing/auth is covered by test_server_http.py; this only exercises the rendered frontend.

Run: `python3 serve.py` (from this dir) → serves on 127.0.0.1:8099. Stdlib only.
"""

import base64
import http.server
import json
import os
import time
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
EXAMPLE_UI = os.path.realpath(os.path.join(HERE, "..", "..", "db", "fixtures", "plugins", "tb_example", "ui", "index.js"))
DIST = os.path.realpath(os.path.join(HERE, "..", "frontend", "dist"))

# A 1×1 PNG so /api/screenshot/<id> serves real image bytes — the Gallery <img> tiles load instead of
# breaking (which would be console noise the smoke filters, but real bytes let us assert the tile renders).
_PNG_1x1 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

# Canned run/findings/screenshot fixtures so the QA-product views render WITH content (runs list, run-detail findings table + screenshot gallery, run compare). suite='accessibility' so a selected
# run satisfies both FINDING_SUITES and VISUAL_SUITES gates (App.jsx) → findings AND gallery show.
_RUNS = [
    {
        "id": 1,
        "run_uuid": "run-aaa",
        "suite": "accessibility",
        "status": "passed",
        "target": "https://app.example.com",
        "created_at": "2026-09-30T08:00:00Z",
        "duration_ms": 4200,
        "passed": 9,
        "failed": 0,
        "skipped": 0,
        "origin": "manual",
        "hidden": False,
        "kpis": {"pass_rate": 1.0, "retries": 0, "flaky": 0, "severity_counts": {"critical": 0, "high": 0, "medium": 1, "low": 2, "info": 0}},
    },
    {
        "id": 2,
        "run_uuid": "run-bbb",
        "suite": "accessibility",
        "status": "failed",
        "target": "https://app.example.com",
        "created_at": "2026-09-29T08:00:00Z",
        "duration_ms": 5100,
        "passed": 7,
        "failed": 2,
        "skipped": 0,
        "origin": "scheduled",
        "hidden": False,
        "kpis": {"pass_rate": 0.78, "retries": 1, "flaky": 0, "severity_counts": {"critical": 0, "high": 1, "medium": 2, "low": 1, "info": 0}},
    },
]
_FINDINGS = [
    {
        "id": 11,
        "run_uuid": "run-aaa",
        "tool": "axe",
        "severity": "high",
        "hidden": False,
        "name": "Buttons must have discernible text",
        "url": "https://app.example.com/dash",
        "reference": "wcag412",
        "detail": "The icon button has no accessible name.",
    },
    {
        "id": 12,
        "run_uuid": "run-aaa",
        "tool": "axe",
        "severity": "low",
        "hidden": False,
        "name": "Document should have one main landmark",
        "url": "https://app.example.com/dash",
        "reference": "best-practice",
        "detail": "",
    },
]
_SHOTS = [
    {
        "id": 21,
        "run_uuid": "run-aaa",
        "group_key": "https://app.example.com/dash",
        "page_url": "https://app.example.com/dash",
        "width": 1280,
        "height": 800,
        "sha256": "deadbeefcafe",
        "has_thumb": True,
        "hidden": False,
        "has_annotation": False,
    },
    {
        "id": 22,
        "run_uuid": "run-aaa",
        "group_key": "https://app.example.com/login",
        "page_url": "https://app.example.com/login",
        "width": 1280,
        "height": 800,
        "sha256": "f00dfacefeed",
        "has_thumb": True,
        "hidden": False,
        "has_annotation": False,
    },
]

_CHECKS = [{"url": "https://app.example.com/dash", "state": "ok", "rules": 38}, {"url": "https://app.example.com/login", "state": "ok", "rules": 41}]


# SEO & speed: the newest run is blocked for search engines although its score is fine.
def _seo_run(n, day, perf, seo, best, lcp):
    return {
        "id": n,
        "run_uuid": f"run-seo{n}",
        "suite": "lighthouse",
        "status": "passed",
        "target": "https://app.example.com/",
        "created_at": f"2026-12-{day}T08:00:00Z",
        "duration_ms": 41000,
        "passed": 3,
        "failed": 0,
        "skipped": 0,
        "origin": "manual",
        "hidden": False,
        "kpis": {
            "form_factor": "mobile",
            "scores": {"performance": perf, "seo": seo, "best-practices": best},
            "cwv": {"lcp_ms": lcp, "tbt_ms": 180, "fcp_ms": 1500, "si_ms": 3900, "cls": 0.02},
            "severity_counts": {"critical": 0, "high": 0, "medium": 0, "low": 4, "info": 1},
        },
    }


_SEO_RUNS = [_seo_run(3, 24, 72, 66, 96, 3400), _seo_run(2, 17, 64, 92, 96, 4300), _seo_run(1, 10, 58, 92, 96, 4900)]


def _seo_finding(n, severity, audit, name, detail=""):
    return {
        "id": 300 + n,
        "run_uuid": "run-seo3",
        "tool": "lighthouse",
        "severity": severity,
        "hidden": False,
        "name": name,
        "url": "https://app.example.com/",
        "reference": "audit:" + audit,
        "detail": detail or name,
    }


_SEO_FINDINGS = [
    _seo_finding(
        1, "low", "image-delivery-insight", "Improve image delivery", "Improve image delivery (save ~1200ms, ~1850KB)\nAt: https://app.example.com/img/hero.png"
    ),
    _seo_finding(2, "low", "is-crawlable", "Page is blocked from indexing", 'Page is blocked from indexing\nAt: <meta name="robots" content="noindex">'),
    _seo_finding(3, "low", "meta-description", "Document does not have a meta description"),
    _seo_finding(4, "info", "unused-javascript", "Reduce unused JavaScript", "Reduce unused JavaScript (save ~90KB)"),
    _seo_finding(5, "low", "made-up-audit", "An audit without our own text"),
]

_NOW = int(time.time())


def _monitor(uuid, **more):
    return {
        "uuid": uuid,
        "domain": "app.example.com",
        "path": "/",
        "name": "",
        "contains": "",
        "interval_s": 300,
        "slow_ms": 2000,
        "paused": False,
        "limited": False,
        "proven": True,
        "fails": 0,
        "slow": 0,
        "last_ok": True,
        "last_ms": 200,
        "last_status": 200,
        "last_reason": "",
        "up": 100,
        "down_since": None,
        "down_reason": None,
        "last_at": _NOW - 60,
        "created_at": _NOW - 864000,
        "cert_from": _NOW - 30 * 86400,
        "cert_until": _NOW + 60 * 86400,
        "cert_check": True,
        "kind": "",
        "config": {},
        "resting": False,
        "wait_s": 300,
        **more,
    }


# Canned read-API fixtures — enough for the SPA to render each initial view with content.
API = {
    "config": {
        "managed": True,
        "control": True,
        "target_domain": "app.example.com",
        # The SPA redirects here on session expiry (not exercised by the smoke; present for parity).
        "login_url": "https://panel.example/login",
        "edition": "enterprise",
        "features": ["example"],
        # The reference plugin.
        "plugins": [{"name": "tb_example", "module": "/plugins/tb_example/index.js", "pages": ["/example"]}],
        # The local runner page .
        "runner": True,
    },
    "sites": [{"site": "app.example.com", "runs": 3, "hidden": 0, "last": "2026-12-26T08:00:00Z"}],
    # qa-runs/trend are returned only for the accessibility view (see do_GET) so the QA view stays empty for
    # the existing "No entries" smoke; findings/screenshots/compare are only fetched after a drill-in.
    "qa-runs": _RUNS,
    "trend": _RUNS,
    "findings": _FINDINGS,
    "checks": {"checks": _CHECKS},
    "compare": {"runs": _RUNS},
    "screenshots": _SHOTS,
    "screenshots/compare": {
        "runs": ["run-bbb", "run-aaa"],
        "groups": [
            {
                "group_key": _SHOTS[0]["group_key"],
                "page_url": _SHOTS[0]["group_key"],
                "status": "common",
                "shots": [{**_SHOTS[0], "run_uuid": "run-bbb"}, _SHOTS[0]],
            }
        ],
    },
    "news": {
        "items": [
            {
                "id": "n1",
                "published": "2026-12-26T08:00:00Z",
                "title": {"de": "Neuer Runner", "en": "New runner"},
                "body": {"de": "Text <b>roh</b>", "en": "Text <b>raw</b>"},
                "link": "https://docs.testballoon.com/n1",
            }
        ]
    },
    # Status page: every state and every kind of value once.
    "status": {
        "checked_at": 1766000200,
        "disk": {"used": 21474836480, "total": 85899345920},
        "services": [
            {"name": "dashboard", "state": "ok", "version": "v0.1.44", "uptime_s": 273600, "cpu_pct": 3.2, "mem_used": 94371840, "mem_limit": 536870912},
            {"name": "postgres", "state": "ok", "version": "18.1", "uptime_s": 273700, "db_size": 73400320, "connections": 4, "connections_max": 100},
            {
                "name": "ingest",
                "state": "ok",
                "seen": 1766000190,
                "version": "v0.1.14",
                "uptime_s": 273600,
                "cpu_pct": 0.4,
                "mem_used": 41943040,
                "mem_limit": 268435456,
            },
            {"name": "runner", "state": "warn", "seen": 1766000050},
            {"name": "web", "state": "down"},
        ],
    },
    "tags": [],
    # The user's AI provider, not set up yet.
    "ai/connection": {
        "connection": {"provider": "", "address": "", "model": "", "has_key": False, "works": False, "failed": False},
        "providers": {
            "openai": "https://api.openai.com/v1",
            "anthropic": "https://api.anthropic.com",
            "google": "https://generativelanguage.googleapis.com/v1beta/openai",
            "mistral": "https://api.mistral.ai/v1",
            "custom": "",
        },
    },
    "engine": {"available": True, "url": "https://engine.testballoon.com", "connected": False, "unreadable": False},
    # Registration, nothing sent yet.
    "registration": {
        "available": True,
        "url": "https://app.example.com",
        "managed": False,
        "state": "",
        "uuid": "",
        "form": {},
        "move": "",
        "usage": False,
        "email": "admin@example.com",
        "org_types": ["enterprise", "school", "other"],
    },
    "ai/progress": {"step": "", "seconds": 0, "failed": ""},
    # Enterprise: a template per section; the open source edition returns empty texts.
    "ai/prompts": {
        "prompts": {
            k: {"text": f"Template {k}", "default": f"Template {k}", "custom": False} for k in ("qa", "performance", "security", "accessibility", "lighthouse")
        }
        | {"site": {"text": "", "default": "", "custom": False}}
    },
    "annotations": {},
    "ignore/list": {"status": "ok", "result": []},
    # Website monitoring: a good page and one that is down; times relative to now.
    "monitor": {
        "now": _NOW,
        "max": 3,
        "intervals": [300, 600, 900, 1800, 3600],
        "domains": ["app.example.com"],
        "checks": [
            _monitor("m1", name="Home page", last_ms=240, up=99.95),
            _monitor(
                "m2",
                path="/shop",
                last_ok=False,
                last_ms=90,
                last_status=503,
                last_reason="status",
                fails=4,
                up=96.52,
                down_since=_NOW - 3000,
                down_reason="status",
            ),
            _monitor("self", kind="self", domain="", path="/healthz", last_ms=4, cert_from=None, cert_until=None),
        ],
    },
    "notify/settings": {
        "recipients": [{"uuid": "n1", "email": "ops@example.com", "lang": "en", "confirmed": True, "expired": False}],
        "max": 5,
        "log": [{"event": "anomaly", "recipient": "ops@example.com", "status": "sent", "at": _NOW - 3000}],
        "missing": "",
        "tests": False,
        "server": {
            "host": "mail.example.com",
            "port": 587,
            "security": "starttls",
            "user": "dash",
            "from": "dash@example.com",
            "has_password": True,
            "source": "env",
            "works": True,
            "failed": False,
        },
    },
    "monitor/history": {
        "up": {"day": 96.52, "week": 99.49, "month": 99.88},
        "step": 900,
        "points": [
            {
                "t": _NOW // 900 * 900 - 900 * i,
                "n": 0 if 40 <= i < 52 else 3,
                "bad": 3 if i < 4 else 0,
                "ms": None if i < 4 or 40 <= i < 52 else 220 + (i * 37) % 90,
                "max": None if i < 4 or 40 <= i < 52 else 330 + (i * 53) % 160,
            }
            for i in range(95, -1, -1)
        ],
        "outages": [
            {"started_at": _NOW - 3000, "ended_at": None, "recovered": False, "reason": "status"},
            {"started_at": _NOW - 60000, "ended_at": _NOW - 59000, "recovered": True, "reason": "timeout"},
        ],
    },
    # A paired Moodle, a maintenance update is missing, one plugin of each state; and a WordPress.
    "pairing": {
        "add": True,
        "pairings": [
            {
                "domain": "app.example.com",
                "app": "moodle",
                "since": _NOW - 86400,
                "settings": {"run_on_update": False, "versions": True},
                "applied": True,
                "synced": _NOW - 600,
            }
        ],
        "choices": {"versions": [True, False], "run_on_update": [False, True]},
        "domains": ["app.example.com", "new.example.com"],
        "url": "https://dash.example.com",
    },
    "pages": {"pages": [{"url": "https://app.example.com/course/view.php?id=2", "domain": "app.example.com"}], "domains": ["app.example.com"]},
    "versions": {
        "now": _NOW,
        "sites": [
            {
                "domain": "app.example.com",
                "app": "moodle",
                "reported_at": _NOW - 7200,
                "checked_at": _NOW - 7100,
                "problem": "",
                "state": "down",
                "core": {
                    "version": "2025100601.00",
                    "release": "5.1.1 (Build: 20251208)",
                    "branch": "5.1",
                    "state": "down",
                    "updates": [
                        {"version": "2025100604.00", "release": "5.1.4 (Build: 20260608)", "kind": "fix"},
                        {"version": "2026042002.00", "release": "5.2.2 (Build: 20260810)", "kind": "branch"},
                    ],
                },
                "plugins": [
                    {
                        "component": "local_own",
                        "name": "Own plugin",
                        "version": "2026010100",
                        "release": "",
                        "state": "unknown",
                        "why": "unlisted",
                        "updates": [],
                        "url": "",
                    },
                    {
                        "component": "mod_attendance",
                        "name": "Attendance",
                        "version": "2025010100",
                        "release": "4.1",
                        "state": "warn",
                        "why": "",
                        "updates": [{"version": "2026060100", "release": "5.0"}],
                        "url": "https://marketplace.moodle.com/plugins/mod_attendance",
                    },
                    {
                        "component": "theme_moove",
                        "name": "Moove",
                        "version": "2026050100",
                        "release": "5.1.2",
                        "state": "ok",
                        "why": "",
                        "updates": [],
                        "url": "https://marketplace.moodle.com/plugins/theme_moove",
                    },
                ],
            },
            {
                "domain": "blog.example.com",
                "app": "wordpress",
                "reported_at": _NOW - 7200,
                "checked_at": _NOW - 7100,
                "problem": "",
                "state": "warn",
                "core": {"version": "7.2.1", "release": "", "branch": "7.2", "php": "8.3", "state": "ok", "updates": []},
                "plugins": [
                    {
                        "component": "plugin/seo",
                        "name": "SEO",
                        "version": "1.9",
                        "release": "",
                        "state": "warn",
                        "why": "",
                        "updates": [{"version": "1.10", "release": ""}],
                        "url": "https://wordpress.org/plugins/seo/",
                    },
                    {
                        "component": "theme/own",
                        "name": "Own theme",
                        "version": "1.0",
                        "release": "",
                        "state": "unknown",
                        "why": "unlisted",
                        "updates": [],
                        "url": "",
                    },
                ],
            },
        ],
    },
    "compare/list": {"runs": {}, "compares": []},
}

# One load test with the values it was started with, and an older one without them.
_LOAD_RUNS = [
    {
        "id": 71,
        "run_uuid": "load-2",
        "suite": "load",
        "stage": "load",
        "passed": 0,
        "failed": 1,
        "skipped": 0,
        "status": "failed",
        "created_at": "2026-12-26T12:00:00Z",
        "duration_ms": 90000,
        "target": "app.example.com",
        "origin": "manual",
        "hidden": False,
        "kpis": {
            "steps": [
                {
                    "name": f"Step {n}",
                    "samples": 100 * n,
                    "errors": n - 1,
                    "error_pct": n - 1.0,
                    "avg_ms": 90 + n,
                    "p95_ms": 200 + n,
                    "max_ms": 400 + n,
                    **({"path": "/course/view.php?id=2"} if n == 1 else {}),
                }
                for n in range(1, 8)
            ],
            "samples": 1234,
            "rps": 20.6,
            "avg_ms": 45,
            "min_ms": 12,
            "max_ms": 890,
            "errors": 99,
            "error_pct": 8.02,
            "max_error_pct": 5,
            "params": {"threads": 25, "rampup": 0, "duration": 90, "zone": "Dev", "path": "/"},
        },
    },
    {
        "id": 70,
        "run_uuid": "load-1",
        "suite": "load",
        "stage": "load",
        "passed": 1,
        "failed": 0,
        "skipped": 0,
        "status": "passed",
        "created_at": "2026-12-25T12:00:00Z",
        "duration_ms": 60000,
        "target": "app.example.com",
        "origin": "manual",
        "hidden": False,
        "kpis": {"samples": 600, "rps": 10.0, "avg_ms": 40, "errors": 0, "error_pct": 0},
    },
]

SPECS = [
    {
        "uuid": "s1",
        "name": "Login flow",
        "kind": "recorded",
        "target": "app.example.com",
        "created": 1766000000,
        "lastrun": 0,
        "lastrun_taskuuid": "",
        "default_identities": [],
        "signs_in": False,
    }
]
SPECS_ARCHIVED = [
    {
        "uuid": "s0",
        "name": "Old flow",
        "kind": "imported",
        "target": "",
        "created": 1765000000,
        "lastrun": 0,
        "lastrun_taskuuid": "",
        "default_identities": [],
        "archived": 1766000500,
    }
]

NOTES = []  # written by the reference plugin

# Canned POST-API fixtures. run/list carries one open run so the consolidated queue renders a row.
POST_API = {
    "monitor/save": {"status": "ok", "uuid": "m1"},
    "monitor/pause": {"status": "ok", "uuid": "m1"},
    "notify/add": {"status": "sent"},
    "notify/server": {"status": "ok"},
    "notify/server/test": {"status": "sent"},
    "pages/add": {"status": "ok", "added": 1, "refused": ["http://bad.example/"]},
    "pages/remove": {"status": "ok", "removed": 1},
    "sqa-cred/list": {
        "sets": [{"label": "tester", "username": "t@example.com", "target_app": "moodle", "has_password": True, "domain": "app.example.com"}],
        "sites": ["app.example.com"],
        "limit": 1,
    },
    "pairing/create": {"status": "ok", "code": "code-shown-once"},
    "pairing/remove": {"status": "ok"},
    "ignore": {"status": "ok", "result": 1},
    "ignore/undo": {"status": "ok", "result": None},
    "spec/import": {"status": "ok", "spec_uuid": "spec-imported-1"},
    "spec/templates": {
        "templates": [
            {
                "id": "reachable",
                "name": "Seite erreichbar",
                "description": "Ruft die Startseite auf.",
                "spec": "import { test } from '@playwright/test'\ntest('ok', async ({ page }) => {})",
            }
        ]
    },
    "run/list": {"runs": [{"task_uuid": "t-open-1", "kind": "qa", "status": "queued", "created": "2026-09-30T09:00:00Z"}]},
    "spec/list": {"specs": []},
    # Live run settings: the run-confirm reads the target domain LIVE from here
    # (owner-scoped in prod), authoritative over the deploy-time /api/config snapshot.
    "sqa-config/read": {"config": {"target_domain": "app.example.com"}, "meta": {}},
    # Local runner: one verified domain, one finished and one running job.
    "target/list": {
        "file": "tb-uuid.txt",
        "targets": [{"domain": "app.example.com", "verified_at": 1766000000, "checked_at": 1766000000, "token": "proof-value-in-the-list"}],
    },
    "target/token": {"domain": "new.example.com", "file": "tb-uuid.txt", "token": "proof-value-shown-in-the-smoke-test"},
    "runner/jobs": {
        "concurrency": 1,
        "runner": {"type": "local", "state": "ok", "seen": 1766000200, "running": 1, "queued": 0, "done_24h": 3, "failed_24h": 1},
        "jobs": [
            {
                "uuid": "j2",
                "kind": "a11y",
                "status": "running",
                "target_url": "https://app.example.com/",
                "run_uuid": "r2",
                "error_code": "",
                "cancel_requested": False,
                "created_at": 1766000100,
            },
            {
                "uuid": "j1",
                "kind": "basecheck",
                "status": "done",
                "target_url": "https://app.example.com/",
                "run_uuid": "r1",
                "error_code": "",
                "cancel_requested": False,
                "created_at": 1766000000,
            },
        ],
    },
}

CTYPES = {".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml"}


class Handler(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        # A single screenshot's bytes (NOTE: "/screenshot/" with the slash — "/screenshots" stays JSON below).
        if path.startswith("/api/screenshot/"):
            self._send(200, _PNG_1x1, "image/png")
            return
        if path == "/plugins/tb_example/index.js":
            with open(EXAMPLE_UI, "rb") as fh:
                self._send(200, fh.read(), "application/javascript")
            return
        if path == "/api/example/notes":
            self._send(200, json.dumps({"notes": NOTES}).encode(), "application/json")
            return
        if path.startswith("/api/"):
            key = path[len("/api/") :]
            if key == "spec/list":
                # Active tests vs. the archive: the body says which list the SPA wants.
                try:
                    body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                except ValueError:
                    body = {}
                self._send(200, json.dumps({"specs": SPECS_ARCHIVED if body.get("archived") else SPECS}).encode(), "application/json")
                return
            # Runs (and the trend derived from them) only populate the accessibility view, so the QA view's
            # "No entries" smoke keeps passing while the accessibility smoke drills into real rows.
            if key in ("qa-runs", "trend") and (parse_qs(parsed.query).get("suite") or [""])[0] == "load":
                self._send(200, json.dumps(_LOAD_RUNS).encode(), "application/json")
                return
            if key in ("qa-runs", "trend") and (parse_qs(parsed.query).get("suite") or [""])[0] == "lighthouse":
                self._send(200, json.dumps(_SEO_RUNS).encode(), "application/json")
                return
            if key == "compare":
                asked = parse_qs(parsed.query).get("runs", [""])[0].split(",")
                found = [r for r in _RUNS + _LOAD_RUNS + _SEO_RUNS if r["run_uuid"] in asked]
                self._send(200, json.dumps({"runs": found or _RUNS}).encode(), "application/json")
                return
            if key == "findings" and "run-seo" in parsed.query:
                rows = [f for f in _SEO_FINDINGS if f["run_uuid"] in parsed.query]
                self._send(200, json.dumps(rows).encode(), "application/json")
                return
            if key in ("qa-runs", "trend") and (parse_qs(parsed.query).get("suite") or [""])[0] != "accessibility":
                self._send(200, b"[]", "application/json")
                return
            self._send(200, json.dumps(API.get(key, [])).encode(), "application/json")
            return
        rel = path.lstrip("/")
        target = os.path.realpath(os.path.join(DIST, rel)) if rel else os.path.join(DIST, "index.html")
        # Only serve files inside dist; unknown non-asset routes fall back to the SPA entrypoint.
        if not target.startswith(DIST) or not os.path.isfile(target):
            target = os.path.join(DIST, "index.html")
        ext = os.path.splitext(target)[1]
        with open(target, "rb") as fh:
            self._send(200, fh.read(), CTYPES.get(ext, "application/octet-stream"))

    def do_POST(self):  # noqa: N802
        # Canned POST endpoints (signed channel in prod): run/list feeds the consolidated queue, spec/*
        # the test library. Enough shape for the SPA to render; the real auth/signing lives in test_server_http.py.
        path = self.path.split("?", 1)[0]
        if path == "/api/example/notes":
            NOTES.append(json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))["note"])
            self._send(200, b'{"status": "ok"}', "application/json")
            return
        if path.startswith("/api/"):
            key = path[len("/api/") :]
            if key == "spec/list":
                # Active tests vs. the archive: the body says which list the SPA wants.
                try:
                    body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                except ValueError:
                    body = {}
                self._send(200, json.dumps({"specs": SPECS_ARCHIVED if body.get("archived") else SPECS}).encode(), "application/json")
                return
            self._send(200, json.dumps(POST_API.get(key, {})).encode(), "application/json")
            return
        self._send(404, b"{}", "application/json")

    def log_message(self, *args):
        return


if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("127.0.0.1", 8099), Handler).serve_forever()
