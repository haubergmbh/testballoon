#!/usr/bin/env python3
"""Export/import roundtrip against a real Postgres (export → empty instance → import →
same data). Uses two scratch schemas (tbexp_a, tbexp_b) in the PG* database and temp file stores.

Also the OS restore (one domain) and the run filter of the 'for OS' export. Needs psycopg2. Skips without PGHOST unless REQUIRE_PG=1 (CI).
Run: `PGHOST=localhost PGUSER=sqa PGPASSWORD=sqa PGDATABASE=sqa python3 test_dataexport_pg.py`
"""

import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

import dataexport as dx  # noqa: E402
import dbmigrate  # noqa: E402

PG = {
    "host": os.environ["PGHOST"],
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}


def instance(name):
    """A fresh, migrated schema + empty file stores; returns (conn, dirs)."""
    admin = psycopg2.connect(**PG)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute(f"DROP SCHEMA IF EXISTS {name} CASCADE; CREATE SCHEMA {name}")
    admin.close()
    conn = psycopg2.connect(options=f"-c search_path={name}", **PG)
    dbmigrate.migrate(conn)
    base = tempfile.mkdtemp(prefix=name)
    dirs = {"screenshots": os.path.join(base, "screenshots"), "traces": os.path.join(base, "traces")}
    for d in dirs.values():
        os.makedirs(d)
    return conn, dirs


def seed(conn, dirs):
    with conn, conn.cursor() as cur:
        cur.execute(
            "INSERT INTO qa_runs (run_uuid, target, suite, status, passed, failed, origin, kpis, tool_meta, "
            "hidden, hidden_by, hidden_at, hidden_reason, created_at) VALUES "
            "('r1', 'https://a.example', 'accessibility', 'passed', 9, 0, 'manual', "
            '\'{"pass_rate": 1.0, "nested": {"x": [1, 2]}}\', NULL, false, NULL, NULL, NULL, '
            "'2026-12-01T10:00:00+00'), "
            "('r2', 'https://a.example', 'smoke', 'failed', 1, 2, 'scheduled', NULL, '{\"t\": \"ü\"}', "
            "true, 'local:1:0', '2026-12-02T10:00:00+00', 'noise', now())"
        )
        cur.execute("DELETE FROM qa_runs WHERE run_uuid = 'gap'")
        cur.execute(
            "INSERT INTO sqa_findings (run_uuid, tool, severity, name, cvss, hidden) VALUES "
            "('r1', 'axe', 'high', 'Buttons need text', 7.5, false), ('r1', 'zap', 'low', 'x', NULL, true) "
            "RETURNING id"
        )
        fid = cur.fetchone()[0]
        cur.execute(
            "INSERT INTO sqa_screenshot (run_uuid, kind, page_url, group_key, s3_key, thumb_key, width, "
            "height, sha256, finding_id, meta) VALUES "
            "('r1', 'page', 'https://a.example/', 'g1', 'r1/page.png', 'r1/page_t.png', 1280, 800, 'abc', %s, "
            "'{\"k\": 1}'), ('r1', 'page', 'https://a.example/x', 'g2', 'r1/missing.png', NULL, 1, 1, 'd', "
            "NULL, NULL)",
            [fid],
        )
        cur.execute("INSERT INTO sqa_trace (run_uuid, label, path) VALUES ('r1', 'trace', 'r1/trace.zip')")
        cur.execute(
            "INSERT INTO sqa_annotation (run_uuid, group_key, note_html, markup, author, tags) VALUES "
            "('r1', 'g1', '<p>note</p>', '[{\"x\": 1}]', '7', '[\"ux\"]')"
        )
        cur.execute("INSERT INTO sqa_tag (name) VALUES ('ux')")
        cur.execute("INSERT INTO sqa_ai_eval (run_uuid, task_uuid, verdict, summary_md, tokens_in) VALUES ('r1', 't1', 'ok', '# fine', 42)")
        cur.execute("INSERT INTO sqa_compare (uuid, section, name, run_uuids) VALUES ('c1', 'accessibility', 'Before and after', '[\"r1\", \"r2\"]')")
        cur.execute(
            "INSERT INTO sqa_ignore (uuid, section, site, tool, name, severity, pages) VALUES "
            "('i1', 'accessibility', 'a.example', 'axe', 'x', 'low', '[\"a.example/x\"]')"
        )
        cur.execute("INSERT INTO sqa_ai_eval (compare_uuid, task_uuid, mode, verdict, summary_md) VALUES ('c1', 't2', 'compare', 'ok', 'better')")
        cur.execute("INSERT INTO sqa_ai_message (eval_id, question, answer) SELECT id, 'why?', 'because' FROM sqa_ai_eval")
        cur.execute(
            "INSERT INTO sqa_spec (uuid, name, spec_content, target, source_meta, status, archived_at) VALUES "
            "('sp-a', 'Login', 'spec a', 'https://a.example/login', '{\"default_identities\": [\"role:x\"]}', "
            "'active', NULL), ('sp-none', 'Old', 'spec n', '', '{}', 'archived', now())"
        )
        cur.execute("INSERT INTO monitor_check (uuid, domain, path, interval_s, slow_ms) VALUES ('m1', 'a.example', '/', 300, 2000)")
        cur.execute("INSERT INTO monitor_day SELECT id, '2026-12-01', 900, 30, 3, 2, 240, 130 FROM monitor_check")
        cur.execute(
            "INSERT INTO monitor_outage (check_id, started_at, confirmed_at, reason) SELECT id, now(), now(), 'dns' FROM monitor_check"
        )  # also of the dashboard itself, which stays here
        cur.execute(
            "INSERT INTO run_deleted (run_uuid, suite, target, status) VALUES ('gone-a', 'security', 'https://a.example/', 'failed'), "
            "('gone-b', 'security', 'https://b.example/', 'failed')"
        )
    os.makedirs(os.path.join(dirs["screenshots"], "r1"))
    os.makedirs(os.path.join(dirs["traces"], "r1"))
    for rel, data in (("r1/page.png", b"\x89PNG full"), ("r1/page_t.png", b"\x89PNG thumb")):
        with open(os.path.join(dirs["screenshots"], rel), "wb") as fh:
            fh.write(data)
    with open(os.path.join(dirs["traces"], "r1/trace.zip"), "wb") as fh:
        fh.write(b"PK zip")


def dump(conn):
    out = {}
    with conn, conn.cursor() as cur:
        for table in dx.TABLES:
            cur.execute(f"SELECT row_to_json(t)::text FROM {table} t{dx._own_check(table)} ORDER BY {dx.NO_ID_ORDER.get(table, 'id')}")
            out[table] = [json.loads(r[0]) for r in cur.fetchall()]
    return out


def files(dirs):
    res = {}
    for store, base in dirs.items():
        for root, _, names in os.walk(base):
            for n in names:
                p = os.path.join(root, n)
                with open(p, "rb") as fh:
                    res[f"{store}/{os.path.relpath(p, base)}"] = hashlib.sha256(fh.read()).hexdigest()
    return res


def export(conn, dirs):
    fd, path = tempfile.mkstemp(suffix=".tar.gz")
    with os.fdopen(fd, "wb") as fh:
        manifest = dx.export_archive(conn, dirs, fh, "test")
    return path, manifest


def refused(fn, needle):
    try:
        fn()
    except dx.ExportError as exc:
        assert needle in str(exc), (needle, str(exc))
    else:
        raise AssertionError(f"expected refusal: {needle}")


def test_roundtrip():
    a, da = instance("tbexp_a")
    seed(a, da)
    path, manifest = export(a, da)
    assert manifest["tables"]["qa_runs"]["rows"] == 2
    assert manifest["missing_files"] == ["files/screenshots/r1/missing.png"]
    b, db = instance("tbexp_b")
    counts = dx.import_archive(b, db, path)
    assert counts["files"] == 3 and counts["qa_runs"] == 2, counts
    assert dump(a) == dump(b)
    assert files(da) == files(db)
    with b, b.cursor() as cur:
        cur.execute("SELECT count(*), (SELECT count(*) FROM monitor_day WHERE check_id = 0) FROM monitor_check WHERE kind = 'self'")
        assert cur.fetchone() == (1, 0)
        # Sequences continue after the imported ids.
        cur.execute("INSERT INTO qa_runs (run_uuid) VALUES ('new') RETURNING id")
        assert cur.fetchone()[0] > max(r["id"] for r in dump(a)["qa_runs"])
    # Export of the imported instance carries the same data.
    path2, manifest2 = export(b, db)
    assert manifest2["files"] == manifest["files"]
    for p in (path, path2):
        os.remove(p)


def test_rows_can_be_changed_left_out_or_refused():
    a, da = instance("tbexp_a")
    seed(a, da)
    path, manifest = export(a, da)
    b, db = instance("tbexp_b")

    def adapt(table, row):
        if table == "sqa_tag":
            return None
        return {**row, "target": "https://other.example/"} if table == "qa_runs" else row

    counts = dx.import_archive(b, db, path, adapt=adapt)
    assert counts["left_out"] == manifest["tables"]["sqa_tag"]["rows"] > 0
    assert dump(b)["sqa_tag"] == [] and {r["target"] for r in dump(b)["qa_runs"]} == {"https://other.example/"}
    c, dc = instance("tbexp_c")

    def refuse(_table, _row):
        raise dx.ExportError("not here")

    refused(lambda: dx.import_archive(c, dc, path, adapt=refuse), "not here")
    assert all(not rows for rows in dump(c).values()) and files(dc) == {}
    os.remove(path)


def test_files_that_lie_elsewhere():
    a, da = instance("tbexp_a")
    seed(a, da)
    path, manifest = export(a, da)
    os.remove(path)
    away = {}
    for name in list(files(da)):
        store, rel = name.split("/", 1)
        with open(os.path.join(da[store], rel), "rb") as fh:
            away[(store, rel)] = fh.read()
        os.remove(os.path.join(da[store], rel))
    asked = []

    def read(store, rel, start, end):
        asked.append((start, end))
        return away[(store, rel)][start:end]

    remote = (lambda store, rel: len(away[(store, rel)]) if (store, rel) in away else None, read)
    chunk, dx.FETCH_CHUNK = dx.FETCH_CHUNK, 3
    try:
        with tempfile.TemporaryFile() as fh:
            again = dx.export_archive(a, da, fh, "test", remote=remote)
        assert again["files"] == manifest["files"] and again["missing_files"] == manifest["missing_files"]
        assert len(asked) > len(away)  # fetched in parts

        def broken(*args):
            raise OSError("s3.example.com refused")

        with tempfile.TemporaryFile() as fh:
            refused(lambda: dx.export_archive(a, da, fh, "test", remote=(remote[0], broken)), "could not be fetched")
    finally:
        dx.FETCH_CHUNK = chunk


def test_target_not_empty():
    a, da = instance("tbexp_a")
    seed(a, da)
    path, _ = export(a, da)
    refused(lambda: dx.import_archive(a, da, path), "not empty")
    os.remove(path)


def test_file_collision_rolls_back():
    a, da = instance("tbexp_a")
    seed(a, da)
    path, _ = export(a, da)
    b, db = instance("tbexp_b")
    os.makedirs(os.path.join(db["traces"], "r1"))
    with open(os.path.join(db["traces"], "r1/trace.zip"), "wb") as fh:
        fh.write(b"existing")
    refused(lambda: dx.import_archive(b, db, path), "file already exists")
    assert all(not rows for rows in dump(b).values())
    assert files(db) == {"traces/r1/trace.zip": hashlib.sha256(b"existing").hexdigest()}
    os.remove(path)


def test_newer_schema_refused():
    a, da = instance("tbexp_a")
    path, manifest = export(a, da)
    # Rewrite the manifest with a schema version from the future.
    tmp = path + ".new"
    with tarfile.open(path) as src, tarfile.open(tmp, "w:gz") as dst:
        for m in src:
            data = src.extractfile(m).read()
            if m.name == "manifest.json":
                doc = json.loads(data)
                doc["schema_version"] = 9999
                data = json.dumps(doc).encode()
                m.size = len(data)
            dst.addfile(m, io.BytesIO(data))
    b, db = instance("tbexp_b")
    refused(lambda: dx.import_archive(b, db, tmp), "newer than this dashboard")
    os.remove(path)
    os.remove(tmp)


def test_tampered_row_refused():
    a, da = instance("tbexp_a")
    seed(a, da)
    path, _ = export(a, da)
    tmp = path + ".new"
    with tarfile.open(path) as src, tarfile.open(tmp, "w:gz") as dst:
        for m in src:
            data = src.extractfile(m).read()
            if m.name == "data/qa_runs.jsonl":
                data = data.replace(b'"passed": 9', b'"passed": 1')
            dst.addfile(m, io.BytesIO(data))
    b, db = instance("tbexp_b")
    refused(lambda: dx.import_archive(b, db, tmp), "checksum mismatch")
    assert all(not rows for rows in dump(b).values())
    os.remove(path)
    os.remove(tmp)


def test_cli_restore():
    """Return from Enterprise: `app.py restore -` in ingest, at most one domain."""
    here = os.path.dirname(os.path.abspath(__file__))
    a, da = instance("tbexp_a")
    seed(a, da)
    b, db = instance("tbexp_b")
    base = dict(os.environ, INGEST_TOKEN="x", DASH_PLUGINS_DIR=os.path.join(here, "no-plugins"))

    def env(schema, dirs):
        return dict(base, PGOPTIONS=f"-c search_path={schema}", SCREENSHOTS_DIR=dirs["screenshots"], TRACES_DIR=dirs["traces"])

    def restore(data, schema, dirs):
        return subprocess.run(
            [sys.executable, os.path.join(here, "..", "ingest", "app.py"), "restore", "-"], env=env(schema, dirs), input=data, capture_output=True, timeout=120
        )

    path, _ = export(a, da)
    with open(path, "rb") as fh:
        data = fh.read()
    imp = restore(data, "tbexp_b", db)
    assert imp.returncode == 0, imp.stderr
    assert b"restore ok" in imp.stdout and b"files=3" in imp.stdout, imp.stdout
    assert dump(a) == dump(b) and files(da) == files(db)
    again = restore(data, "tbexp_b", db)
    assert again.returncode != 0 and b"not empty" in again.stderr, again.stderr
    # The core has no export or import command; the Enterprise plugin adds them.
    usage = subprocess.run(
        [sys.executable, os.path.join(here, "..", "ingest", "app.py"), "import", "-"], env=env("tbexp_b", db), capture_output=True, timeout=60
    )
    assert usage.returncode != 0 and b"usage: app.py [restore FILE|-]" in usage.stderr, usage.stderr
    os.remove(path)


def test_restore_one_domain_only():
    a, da = instance("tbexp_a")
    seed(a, da)
    with a, a.cursor() as cur:
        cur.execute("INSERT INTO qa_runs (run_uuid, target, suite) VALUES ('r3', 'b.example', 'smoke')")
        cur.execute("INSERT INTO sqa_findings (run_uuid, name) VALUES ('r3', 'other')")
        cur.execute("INSERT INTO sqa_ai_message (eval_id, question, answer) SELECT id, 'why?', 'because' FROM sqa_ai_eval")
        cur.execute("INSERT INTO sqa_spec (uuid, name, spec_content, target) VALUES ('sp-b', 'B', 'spec b', 'b.example')")
        cur.execute("INSERT INTO sqa_spec (uuid, name, kind, spec_content, target) VALUES ('sp-load', 'L', 'load', '{}', 'b.example')")
    assert dx.domains(a) == ["a.example", "b.example"]
    path, _ = export(a, da)
    b, db = instance("tbexp_b")
    refused(lambda: dx.import_archive(b, db, path, max_domains=1), "more than 1 domain")
    assert all(not rows for rows in dump(b).values()) and not files(db)
    # Manifest says one domain but the rows hold two: the rows win.
    fd, lying = tempfile.mkstemp(suffix=".tar.gz")
    with os.fdopen(fd, "wb") as fh:
        dx.export_archive(a, da, fh, "test", extra={"domains": ["a.example"]})
    refused(lambda: dx.import_archive(b, db, lying, max_domains=1), "more than 1 domain")
    # Filtered to one domain ("for OS"): restore accepts it and holds only that domain's rows.
    fd, one = tempfile.mkstemp(suffix=".tar.gz")
    with os.fdopen(fd, "wb") as fh:
        m = dx.export_archive(
            a, da, fh, "test", run_uuids=dx.run_uuids_for_domain(a, "B.example"), extra={"edition": "os", "domains": ["b.example"]}, spec_domain="B.example"
        )
    assert m["edition"] == "os" and m["tables"]["qa_runs"]["rows"] == 1 and m["tables"]["sqa_tag"]["rows"] == 1
    assert m["tables"]["sqa_findings"]["rows"] == 1 and m["tables"]["sqa_screenshot"]["rows"] == 0
    assert m["tables"]["sqa_ignore"]["rows"] == 0
    assert m["tables"]["run_deleted"]["rows"] == 1
    assert all(m["tables"]["monitor_" + t]["rows"] == 0 for t in ("check", "day", "outage"))
    assert m["tables"]["sqa_compare"]["rows"] == 0 and m["tables"]["sqa_ai_eval"]["rows"] == 0
    fd, other = tempfile.mkstemp(suffix=".tar.gz")
    with os.fdopen(fd, "wb") as fh:  # all runs of the comparison are in: it goes along with its evaluation
        m = dx.export_archive(a, da, fh, "test", run_uuids=dx.run_uuids_for_domain(a, "a.example"), spec_domain="a.example")
    os.remove(other)
    assert m["tables"]["sqa_ignore"]["rows"] == 1
    assert all(m["tables"]["monitor_" + t]["rows"] == 1 for t in ("check", "day", "outage"))
    assert m["tables"]["sqa_compare"]["rows"] == 1 and m["tables"]["sqa_ai_eval"]["rows"] == 2
    counts = dx.import_archive(b, db, one, max_domains=1)
    assert counts["qa_runs"] == 1 and counts["files"] == 0
    got = dump(b)
    assert [r["run_uuid"] for r in got["run_deleted"]] == ["gone-b"]
    assert [r["run_uuid"] for r in got["qa_runs"]] == ["r3"] and [r["name"] for r in got["sqa_tag"]] == ["ux"]
    assert sorted(r["uuid"] for r in got["sqa_spec"]) == ["sp-b", "sp-none"]  # its domain + no target, no load test
    for p in (path, lying, one):
        os.remove(p)


def test_cleanup():
    admin = psycopg2.connect(**PG)
    admin.autocommit = True
    with admin.cursor() as cur:
        cur.execute("DROP SCHEMA IF EXISTS tbexp_a CASCADE; DROP SCHEMA IF EXISTS tbexp_b CASCADE; DROP SCHEMA IF EXISTS tbexp_c CASCADE")
    admin.close()


PLUGIN_DIR = [("tb_example", os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "plugins", "tb_example", "migrations"))]
PLUGIN_TABLES = {"tb_example": [{"name": "tb_example_note", "order": "id", "secret": "token"}]}


def test_plugin_tables():
    a, da = instance("tbexp_a")
    dbmigrate.migrate(a, plugins=PLUGIN_DIR)
    a.autocommit = False
    seed(a, da)
    with a, a.cursor() as cur:
        cur.execute("INSERT INTO tb_example_note (note, token) VALUES ('one', 'secret-token'), ('two', '')")

    def archive(**kw):
        fh = tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False)
        with fh:
            manifest = dx.export_archive(a, da, fh, plugin_tables=PLUGIN_TABLES, **kw)
        return fh.name, manifest

    path, manifest = archive()
    assert manifest["plugins"]["tb_example"]["tables"]["tb_example_note"]["rows"] == 2
    with tarfile.open(path) as tar:
        assert b"secret-token" not in tar.extractfile("data/plugins/tb_example_note.jsonl").read()
    b, db_ = instance("tbexp_b")

    def refused(needle):
        try:
            dx.import_archive(b, db_, path, plugin_tables=tables)
        except dx.ExportError as exc:
            assert needle in str(exc), exc
            b.rollback()
        else:
            raise AssertionError(f"error expected: {needle}")

    tables = {}
    refused("not installed here")
    tables = PLUGIN_TABLES
    refused("newer than the plugin here")
    b.rollback()
    dbmigrate.migrate(b, plugins=PLUGIN_DIR)
    counts = dx.import_archive(b, db_, path, plugin_tables=tables)
    assert counts["tb_example_note"] == 2
    with b, b.cursor() as cur:
        cur.execute("INSERT INTO tb_example_note (note) VALUES ('three')")
        cur.execute("SELECT id, note, token FROM tb_example_note ORDER BY id")
        assert cur.fetchall() == [(1, "one", ""), (2, "two", ""), (3, "three", "")]
    refused("not empty")
    # 'for OS' never holds plugin data.
    _, manifest = archive(extra={"edition": "os", "domains": ["a.example"]}, spec_domain="a.example")
    assert "plugins" not in manifest


if __name__ == "__main__":
    n = 0
    for name in (
        "test_roundtrip",
        "test_target_not_empty",
        "test_file_collision_rolls_back",
        "test_newer_schema_refused",
        "test_tampered_row_refused",
        "test_cli_restore",
        "test_restore_one_domain_only",
        "test_rows_can_be_changed_left_out_or_refused",
        "test_files_that_lie_elsewhere",
        "test_plugin_tables",
        "test_cleanup",
    ):
        globals()[name]()
        print("ok", name)
        n += 1
    print(f"OK ({n} tests)")
