#!/usr/bin/env python3
"""Settings + credential library against a real Postgres: storage, push from Moodle, export/import.

Uses scratch schemas (tbcfg, tbcfg2). Skips without PGHOST unless REQUIRE_PG=1 (CI).
"""

import os
import sys
import tempfile

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

import configlib  # noqa: E402
import dataexport  # noqa: E402
import dbmigrate  # noqa: E402
import speclib  # noqa: E402

PG = {
    "host": os.environ["PGHOST"],
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}
KEY = bytes(range(32))
KEY2 = bytes(range(2, 34))


def fresh(schema="tbcfg"):
    admin = psycopg2.connect(**PG)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute(f"DROP SCHEMA IF EXISTS {schema} CASCADE; CREATE SCHEMA {schema}")
    admin.close()
    conn = psycopg2.connect(options=f"-c search_path={schema}", **PG)
    dbmigrate.migrate(conn)
    return conn


def raw_secret(conn, sql, args):
    with conn.cursor() as cur:
        cur.execute(sql, args)
        return cur.fetchone()[0]


def test_settings_storage():
    c = fresh()
    entry, _ = configlib.normalize("qa", {"preset": "generic", "username": "u"})
    configlib.put_setting(c, "", "qa", entry, "pw1", KEY, "42")
    cfg, has_pw = configlib.get_setting(c, "", "qa")
    assert cfg["username"] == "u" and has_pw and "password" not in cfg
    blob = raw_secret(c, "SELECT secret FROM sqa_setting WHERE target = '' AND kind = 'qa'", ())
    assert "pw1" not in blob and configlib.open_secret(KEY, blob, configlib.setting_aad("", "qa")) == "pw1"
    # empty password keeps the stored one
    configlib.put_setting(c, "", "qa", {**entry, "username": "v"}, "", KEY, "42")
    assert raw_secret(c, "SELECT secret FROM sqa_setting WHERE kind = 'qa'", ()) == blob
    assert configlib.get_setting(c, "", "qa")[0]["username"] == "v"
    # a copied ciphertext does not open on another row (AAD)
    configlib.put_setting(c, "t1", "qa", entry, "", KEY, "42")
    with c.cursor() as cur:
        cur.execute("UPDATE sqa_setting SET secret = %s WHERE target = 't1'", (blob,))
    c.commit()
    try:
        configlib.open_secret(KEY, blob, configlib.setting_aad("t1", "qa"))
        raise AssertionError("copied secret opened")
    except configlib.ConfigError:
        pass
    try:
        configlib.put_setting(c, "", "security", {}, "pw", None)
        raise AssertionError("saved a password without key")
    except configlib.ConfigError as exc:
        assert str(exc) == "cred_key_missing"
    configlib.delete_setting(c, "t1", "qa")
    assert configlib.get_setting(c, "t1", "qa") is None
    for target, kind in (("", "qa"), ("t1", "qa"), ("t1", "accessibility"), ("t2", "qa")):
        configlib.put_setting(c, target, kind, {}, "", KEY, "42")
    configlib.forget_target(c, "t1")
    configlib.forget_target(c, "")
    assert [configlib.get_setting(c, t, "qa") is None for t in ("", "t1", "t2")] == [False, True, False]
    assert configlib.get_setting(c, "t1", "accessibility") is None
    c.close()


def test_migration_finds_the_website_of_an_account():
    def after(targets, checks=(), specs=()):
        c = fresh()
        with c.cursor() as cur:
            cur.execute("ALTER TABLE sqa_cred DROP COLUMN domain")
            cur.execute("INSERT INTO sqa_cred (label) VALUES ('acc')")
            for d in targets:
                cur.execute("INSERT INTO dash_target (domain) VALUES (%s)", (d,))
            for i, d in enumerate(checks):
                cur.execute(
                    "INSERT INTO monitor_check (uuid, domain, path, interval_s, slow_ms, config) VALUES (%s, %s, '/', 60, 1, %s)",
                    (f"m{i}", d, '{"cred": "acc"}'),
                )
            c.commit()
            for target in specs:
                speclib.save(
                    c,
                    "T",
                    "import { test } from '@playwright/test';\ntest('a', async () => {});\n",
                    target=target,
                    source_meta={"default_identities": ["cred:acc"]},
                )
            with open(os.path.join(dbmigrate.MIGRATIONS_DIR, "0033_cred_domain.sql"), encoding="utf-8") as fh:
                cur.execute(fh.read())
        found = configlib.list_creds(c)[0]["domain"]
        c.close()
        return found

    assert after(["a.example"]) == "a.example"
    assert after([]) == "" and after(["a.example", "b.example"]) == ""  # not clear: the user chooses
    assert after(["a.example", "b.example"], checks=["b.example"]) == "b.example"
    assert after(["a.example", "b.example"], specs=["https://b.example/login"]) == "b.example"
    assert after(["a.example", "b.example"], checks=["a.example"], specs=["b.example"]) == ""
    assert after(["a.example"], specs=[""]) == "a.example"


def test_creds_storage():
    c = fresh()
    configlib.put_cred(c, "admin", "a@x", "moodle", "pw", KEY, "42", "a.example")
    configlib.put_cred(c, "student", "s@x", "", "", KEY, "42", "a.example")
    assert configlib.list_creds(c) == [
        {"label": "admin", "username": "a@x", "target_app": "moodle", "has_password": True, "domain": "a.example"},
        {"label": "student", "username": "s@x", "target_app": "", "has_password": False, "domain": "a.example"},
    ]
    login = {"label": "student", "otl_token": "t", "otl_endpoint": "https://x/otl.php"}
    asked = []
    people = configlib.run_identities(
        c,
        ["role:student", "cred:admin", "role:trainer", "cred:missing", "cred:admin", "cred:student"],
        KEY,
        lambda roles: asked.append(roles) or [login],
        "a.example",
    )
    assert asked == [["student", "trainer"]]
    assert people == [
        login,
        {"label": "admin", "username": "a@x", "password": "pw", "target_app": "moodle"},
        {"label": "trainer"},
        {"label": "missing"},
        {"label": "student (login)", "username": "s@x", "password": "", "target_app": ""},
    ]
    assert configlib.run_identities(c, ["cred:admin"], None, None, "a.example") == [{"label": "admin"}]
    assert configlib.run_identities(c, [], KEY, None, "a.example") == []
    for other in ("b.example", "www.a.example", ""):  # an account signs in on its own website only
        assert configlib.run_identities(c, ["cred:admin"], KEY, None, other) == [{"label": "admin"}]
        with c.cursor() as cur:
            assert configlib.cred_login(cur, "admin", KEY, other) is None and configlib.cred_login(cur, "admin", KEY, "a.example") == ("a@x", "pw")
    assert configlib.get_cred(c, "student", KEY, "a.example") == {"username": "s@x", "password": "", "target_app": ""}
    configlib.put_cred(c, "admin", "b@x", "", "", KEY, "42", "a.example")
    assert configlib.list_creds(c)[0] == {"label": "admin", "username": "b@x", "target_app": "", "has_password": True, "domain": "a.example"}
    configlib.delete_cred(c, "admin")
    assert [x["label"] for x in configlib.list_creds(c)] == ["student"]
    c.close()


def _export(conn, **kw):
    buf = tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False)
    with tempfile.TemporaryDirectory() as d:
        dataexport.export_archive(conn, {"screenshots": d, "traces": d}, buf, **kw)
    buf.close()
    return buf.name


def _import(conn, path, **kw):
    with tempfile.TemporaryDirectory() as d:
        return dataexport.import_archive(conn, {"screenshots": d, "traces": d}, path, **kw)


def test_export_import_passwords():
    src = fresh()
    entry, _ = configlib.normalize("qa", {"preset": "generic", "username": "u"})
    configlib.put_setting(src, "", "qa", entry, "qapw", KEY)
    configlib.put_setting(src, "t-9", "qa", entry, "otherpw", KEY)
    configlib.put_cred(src, "admin", "a", "", "credpw", KEY)

    # without export password: rows without passwords, no secrets member
    plain = _export(src)
    import tarfile

    with tarfile.open(plain) as tar:
        names = tar.getnames()
        rows = tar.extractfile("data/sqa_cred.jsonl").read().decode()
    assert dataexport.SECRETS_MEMBER not in names and "credpw" not in rows and '"secret": ""' in rows
    # with export password
    path = _export(src, secrets_password="a long export password", cred_key=KEY)
    with tarfile.open(path) as tar:
        for m in tar.getmembers():
            assert b"credpw" not in tar.extractfile(m).read() if m.isfile() else True
    # 'for OS' never holds passwords and only the primary settings
    try:
        _export(src, spec_domain="a.example", secrets_password="a long export password", cred_key=KEY)
        raise AssertionError("OS export with passwords")
    except dataexport.ExportError:
        pass
    os_path = _export(src, spec_domain="a.example")
    with tarfile.open(os_path) as tar:
        settings = tar.extractfile("data/sqa_setting.jsonl").read().decode()
    assert '"target": ""' in settings and "t-9" not in settings

    # wrong password: refused, nothing written
    dst = fresh("tbcfg2")
    try:
        _import(dst, path, secrets_password="wrong password here", cred_key=KEY2)
        raise AssertionError("wrong password imported")
    except dataexport.ExportError as exc:
        assert "export_password_wrong" in str(exc)
    assert configlib.list_creds(dst) == []
    # right password: re-sealed with the new key
    counts = _import(dst, path, secrets_password="a long export password", cred_key=KEY2)
    assert counts["secrets"] == 3 and counts["sqa_cred"] == 1 and counts["sqa_setting"] == 2, counts
    blob = raw_secret(dst, "SELECT secret FROM sqa_cred WHERE label = 'admin'", ())
    assert configlib.open_secret(KEY2, blob, configlib.cred_aad("admin")) == "credpw"
    blob = raw_secret(dst, "SELECT secret FROM sqa_setting WHERE target = 't-9'", ())
    assert configlib.open_secret(KEY2, blob, configlib.setting_aad("t-9", "qa")) == "otherpw"
    dst.close()
    # without the password: rows come, passwords stay out
    dst = fresh("tbcfg2")
    counts = _import(dst, path)
    assert counts["secrets"] == 0 and not configlib.list_creds(dst)[0]["has_password"]
    dst.close()
    src.close()
    for p in (plain, path, os_path):
        os.remove(p)


def test_export_import_plans():
    plan = '{"jmx": "<jmeterTestPlan/>", "files": [{"name": "users.csv", "text": "u,Geheim"}]}'
    pw = "a long export password"
    src = fresh()
    with src, src.cursor() as cur:
        cur.execute(
            "INSERT INTO sqa_spec (uuid, name, kind, spec_content, target) VALUES ('p-1', 'Shop', 'jmx', %s, 'a.example'), "
            "('p-2', 'Test', 'imported', 'x', 'a.example')",
            (configlib.seal(KEY, plan, configlib.PLAN_AAD),),
        )
    plain, path, os_path = _export(src), _export(src, secrets_password=pw, cred_key=KEY), _export(src, spec_domain="a.example")
    src.close()
    import gzip

    for p in (plain, path, os_path):
        with gzip.open(p) as fh:
            assert b"Geheim" not in fh.read()
    for p, kw, specs, missing in ((path, {"secrets_password": pw, "cred_key": KEY2}, 2, 0), (path, {}, 1, 1), (plain, {}, 1, 1), (os_path, {}, 1, 0)):
        dst = fresh("tbcfg2")
        counts = _import(dst, p, **kw)
        assert (counts["sqa_spec"], counts["plans_missing"], counts["secrets"]) == (specs, missing, 0), counts
        with dst, dst.cursor() as cur:
            cur.execute("SELECT spec_content FROM sqa_spec WHERE kind = 'jmx'")
            rows = cur.fetchall()
        assert len(rows) == specs - 1
        if rows:
            assert configlib.open_secret(KEY2, rows[0][0], configlib.PLAN_AAD) == plan
        dst.close()
    for p in (plain, path, os_path):
        os.remove(p)


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
