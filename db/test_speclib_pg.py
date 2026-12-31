#!/usr/bin/env python3
"""Test library against a real Postgres: all local functions + the one-time push from Moodle.

Uses a scratch schema (tbspec). Skips without PGHOST unless REQUIRE_PG=1 (CI).
"""

import json
import os
import sys

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

import dbmigrate  # noqa: E402
import speclib  # noqa: E402

PG = {
    "host": os.environ["PGHOST"],
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}
VALID = "import { test } from '@playwright/test';\ntest('a', async () => {});\n"
OTHER = VALID + "// b\n"


def fresh():
    admin = psycopg2.connect(**PG)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute("DROP SCHEMA IF EXISTS tbspec CASCADE; CREATE SCHEMA tbspec")
    admin.close()
    conn = psycopg2.connect(options="-c search_path=tbspec", **PG)
    dbmigrate.migrate(conn)
    return conn


def refused(fn, text):
    try:
        fn()
    except speclib.SpecError as exc:
        assert text in str(exc), exc
        return
    raise AssertionError("expected SpecError")


def test_crud_and_archive():
    c = fresh()
    u = speclib.save(c, "  Login  ", VALID, "imported", "42", target="app.example", description="d")
    rec = speclib.get_spec(c, u)
    assert rec["name"] == "Login" and rec["kind"] == "imported" and rec["spec"] == VALID.strip(" \t\n\r\0\x0b")
    assert rec["target"] == "app.example" and rec["created"] > 0 and rec["lastrun"] == 0
    refused(lambda: speclib.save(c, "x", "const a = require('fs')", "imported"), "not a Playwright")
    assert speclib.save(c, "", OTHER).startswith("") and speclib.list_specs(c)[0]["name"].startswith("Test ")
    # Rename + identities; blank name keeps the old one.
    assert speclib.update(c, u, name="New", ids=["role:student", " ", "cred:admin"])
    assert speclib.update(c, u, name="  ")
    rec = speclib.get_spec(c, u)
    assert rec["name"] == "New" and rec["default_identities"] == ["role:student", "cred:admin"]
    assert not speclib.update(c, "missing", name="x")
    # Screenshots are on until switched off; the other values stay.
    assert rec["screenshots"] and speclib.update(c, u, screenshots=False)
    off = speclib.get_spec(c, u)
    assert not off["screenshots"] and off["default_identities"] == rec["default_identities"]
    # Duplicate keeps text, target and identities, gets a new uuid.
    d = speclib.duplicate(c, u, "42")
    dup = speclib.get_spec(c, d)
    assert d != u and dup["name"] == "New (copy)" and dup["default_identities"] == rec["default_identities"]
    assert not dup["screenshots"] and speclib.update(c, d, screenshots=True) and speclib.get_spec(c, d)["screenshots"]
    assert speclib.get_spec(c, speclib.duplicate(c, u, lang="de"))["name"] == "New (Kopie)"
    assert speclib.duplicate(c, "missing") is None
    # Archive → hidden from the active list, restorable; purge works from the archive and from the list.
    assert speclib.archive(c, u) and not speclib.archive(c, u)
    assert speclib.get_spec(c, u) is None and speclib.get_spec(c, u, "archived")["archived"] > 0
    assert u not in [s["uuid"] for s in speclib.list_specs(c)]
    assert [s["uuid"] for s in speclib.list_specs(c, archived=True)] == [u]
    assert speclib.restore(c, u) and speclib.get_spec(c, u)["archived"] == 0
    assert speclib.archive(c, u) and speclib.purge(c, u)
    assert speclib.get_spec(c, u, "archived") is None and not speclib.restore(c, u) and not speclib.purge(c, u)
    speclib.mark_run(c, d, "task-1")
    assert speclib.get_spec(c, d)["lastrun_taskuuid"] == "task-1" and speclib.get_spec(c, d)["lastrun"] > 0
    assert speclib.purge(c, d) and speclib.get_spec(c, d) is None
    c.close()


def test_recorder_save_dedups_by_content():
    c = fresh()
    a = speclib.save_recorded(c, VALID, "42", name="First")
    assert speclib.save_recorded(c, "\n" + VALID + "  ", "42", name=" First ") == a
    assert speclib.save_recorded(c, VALID, "42") == a
    named = speclib.save_recorded(c, VALID, "42", name="Second")  # a name of its own is a test of its own
    assert named != a and speclib.archive(c, named)
    b = speclib.save_recorded(c, OTHER, "42")
    assert b != a and len(speclib.list_specs(c)) == 2
    speclib.archive(c, a)
    assert speclib.save_recorded(c, VALID, "42") != a  # an archived copy does not count
    c.close()


def test_which_tests_sign_in_themselves():
    c = fresh()
    for line, signs_in in (
        ("await page.fill('#u', '{{username}}');", True),
        ('await page.fill("#p", "{{password}}");', True),
        ("await page.fill('#u', '{{username}}\");", False),
        ("await page.fill('#u', '{{name}}');", False),
    ):
        speclib.save(c, "x", VALID + line)
        assert speclib.list_specs(c)[0]["signs_in"] is signs_in, line
    c.close()


def test_address_a_test_starts_at():
    c = fresh()
    for line, address in (
        ("await page.goto('https://shop.example/cart?token=x#top');", "https://shop.example/cart"),
        ('await page.goto( "https://shop.example" )', "https://shop.example"),
        ("await page.goto('/login'); await page.goto('https://b.example/');", "https://b.example/"),
        ("await page.goto('https://user:pw@shop.example/')", ""),
        ("await page.goto('http://shop.example/')", ""),
        ("await page.goto('/')", ""),
    ):
        u = speclib.save(c, "x", VALID + line)
        rec = speclib.get_spec(c, u)
        assert (rec["address"], rec["target"]) == (address, ""), line
        assert rec["spec"].endswith(line) and speclib.list_specs(c)[0]["address"] == address
    assert speclib.get_spec(c, speclib.save_recorded(c, har("shop.example"), kind="load"))["address"] == ""
    c.close()


def har(host, n=1):
    page = {"request": {"method": "GET", "url": f"https://{host}/"}, "response": {"headers": [{"name": "Content-Type", "value": "text/html; charset=utf-8"}]}}
    return json.dumps({"log": {"entries": [{"request": {"url": "https://cdn.example/x.js"}}] + [page] * n}})


def test_load_tests_have_their_own_list():
    c = fresh()
    qa = speclib.save(c, "Login", VALID)
    u = speclib.save_recorded(c, har("shop.example"), "42", kind="load")
    rec = speclib.get_spec(c, u)
    assert (rec["kind"], rec["target"], rec["spec"]) == ("load", "shop.example", har("shop.example"))
    assert speclib.save_recorded(c, har("shop.example"), "42", kind="load") == u
    assert [s["uuid"] for s in speclib.list_specs(c)] == [qa]
    assert [s["uuid"] for s in speclib.list_specs(c, load=True)] == [u]
    copy = speclib.get_spec(c, speclib.duplicate(c, u))
    assert (copy["kind"], copy["target"]) == ("load", "shop.example")
    assert speclib.archive(c, u) and [s["uuid"] for s in speclib.list_specs(c, archived=True, load=True)] == [u]
    # An uploaded JMeter plan is listed with them; its text is sealed and never checked as a Playwright test.
    jmx = speclib.save(c, "Plan", "v1:a:b", "jmx", target="shop.example")
    assert jmx in [s["uuid"] for s in speclib.list_specs(c, load=True)] and jmx not in [s["uuid"] for s in speclib.list_specs(c)]
    assert speclib.get_spec(c, speclib.duplicate(c, jmx))["spec"] == "v1:a:b"
    refused(lambda: speclib.save(c, "x", VALID, "load"), "not_json")
    refused(lambda: speclib.save(c, "x", har("a.example"), "recorded"), "not a Playwright")
    c.close()


def test_cleanup():
    admin = psycopg2.connect(**PG)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute("DROP SCHEMA IF EXISTS tbspec CASCADE")
    admin.close()


if __name__ == "__main__":
    fns = [v for k, v in globals().items() if k.startswith("test_")]
    for fn in fns:
        fn()
        print("ok", fn.__name__)
    print(f"OK ({len(fns)} tests)")
