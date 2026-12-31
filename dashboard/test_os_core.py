#!/usr/bin/env python3
"""Guard of the edition boundary: the open source core holds no Enterprise code and unlocks nothing by
itself. Whoever trips this test moves the code into an Enterprise plugin; the core only offers
slots, context helpers and limits. Pure stdlib, reads the shipped sources only.
"""

import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHIPPED = ("dashboard", "db", "ingest", "runner")
SKIP_DIRS = {"node_modules", "dist", "test", "smoke", "fixtures", "migrations", "__pycache__"}
SOURCES = (".py", ".js", ".jsx", ".mjs", ".sh")

RULES = (
    # The core never knows a plugin by name; comments may point to one.
    ("plugin name", re.compile(r"\btb_(?!example\b)[a-z]+\b"), ()),
    (
        "Enterprise address",
        re.compile(
            # The pairing, versions, settings and updates belong to the core, the run list and areas of a paired Moodle do not.
            r"api/(?:export|branding|schedule|companion|public/companion/(?!nonce|confirm|versions|sync|trigger)\w+|run-tags|profiles|zones|license|recorder|tags|screen-tags|tags-delete|"
            r"run/areas)\b"
        ),
        (),
    ),
    ("AI tips, chat and task list", re.compile(r"api/ai/(?:tip|ask|chat|tasks?|message)\b"), ()),
    ("AI comparison", re.compile(r"api/ai/compare\b"), ()),
    # Sign-in, start and engine of a managed dashboard are plugins. The connection to the engine by token belongs to the core.
    ("sign-in from outside", re.compile(r"\bmoodle_|\bMOODLE_|\brecorder_|\bRECORDER_"), ()),
    ("managed engine", re.compile(r"\bENGINE_(?:URL|JOB_PUBLIC|INGEST_URL|ZONE)\b"), ()),
    # Stored tags survive export and import, but only the plugin reads or writes them.
    ("tags", re.compile(r"\bsqa_tag\b|\brun_tags\b"), ("db/dataexport.py",)),
    # The edition is a label. What a plugin unlocks is asked by feature or limit, never by "some plugin is loaded".
    ("edition check", re.compile(r"edition\s*(?:===?|!==?)\s*['\"]"), ("db/newsfeed.py", "dashboard/frontend/src/App.jsx")),
    # Enterprise parts of the UI come through slots.
    ("feature check", re.compile(r"hasFeature\([^)]*\)|features\.includes\("), ()),
)
COMMENT = re.compile(r"^\s*(?:#|//|\*|/\*|\{/\*)")


def sources():
    for top in SHIPPED:
        for folder, dirs, files in os.walk(os.path.join(ROOT, top)):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            for name in files:
                if name.endswith(SOURCES) and not name.startswith("test_"):
                    path = os.path.join(folder, name)
                    yield os.path.relpath(path, ROOT).replace(os.sep, "/"), path


def excepted(rel, allowed):
    return any(rel.startswith(a) if a.endswith("/") else rel == a for a in allowed)


def findings(rel, text):
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        if COMMENT.match(line):
            continue
        out += [f"{rel}:{n}: {what}: {line.strip()[:120]}" for what, rule, allowed in RULES if not excepted(rel, allowed) and rule.search(line)]
    return out


def test_core_has_no_enterprise_code():
    found, seen = [], 0
    for rel, path in sources():
        seen += 1
        with open(path, encoding="utf-8") as fh:
            found += findings(rel, fh.read())
    assert seen > 100, "the sources were not found"
    assert not found, "Enterprise code in the open source core:\n" + "\n".join(found)


def test_guard_catches():
    for bad in (
        "if path == '/api/tags':",
        "import tb_schedule",
        "if PLUGINS.edition == 'enterprise':",
        "cur.execute('SELECT 1 FROM sqa_tag')",
        "{hasFeature(features, 'reports') && <Pdf />}",
        "get('api/branding')",
        "post('api/ai/ask')",
        "MOODLE_URL = 1",
        "'/api/public/companion/runs'",
        "moodle_call(fn)",
        "env.get('ENGINE_JOB_PUBLIC')",
    ):
        assert findings("dashboard/x.py", bad), bad
    for good in (
        "# Enterprise plugin tb_aicompare",
        "'/api/target/list'",
        "PLUGIN = {'name': 'tb_example'}",
        "edition: c.edition",
        "return 'account_unavailable'",
    ):
        assert not findings("dashboard/x.py", good), good


if __name__ == "__main__":
    test_core_has_no_enterprise_code()
    test_guard_catches()
    print("OK (2 tests)")
