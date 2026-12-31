#!/usr/bin/env python3
"""Migration tests against a real Postgres (fresh install, former texts, rerun = no-op).

Needs psycopg2 and a scratch database via PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD. The test drops and
recreates the `public` schema of that database, so never point it at real data. Without PGHOST it skips,
unless REQUIRE_PG=1 (CI), where a missing DB is a failure.
Run: `PGHOST=localhost PGUSER=sqa PGPASSWORD=sqa PGDATABASE=sqa python3 test_dbmigrate_pg.py`
"""

import os
import shutil
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

import dbmigrate  # noqa: E402

PG = {
    "host": os.environ["PGHOST"],
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}


def connect():
    conn = psycopg2.connect(**PG)
    conn.autocommit = True
    return conn


def reset():
    with connect() as conn, conn.cursor() as cur:
        cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;")


def run_sql(sql):
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql)


def query(sql):
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql)
        return cur.fetchall()


def migrate(directory=dbmigrate.MIGRATIONS_DIR):
    conn = connect()
    try:
        return dbmigrate.migrate(conn, directory)
    finally:
        conn.close()


def snapshot():
    """Comparable schema description: columns, indexes, constraints (sequence names normalised)."""
    cols = query(
        "SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2"
    )
    idx = query("SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2")
    cons = query(
        "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2"
    )
    return cols, idx, cons


def state():
    return snapshot(), query("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY 1")


def seed():
    run_sql(
        "INSERT INTO qa_runs (run_uuid, suite, status, origin) "
        "VALUES ('r1', 'qa', 'passed', 'scheduled');"
        "INSERT INTO sqa_findings (run_uuid, tool, severity, name) "
        "VALUES ('r1', 'zap', 'high', 'XSS');"
        "INSERT INTO sqa_tag (name) VALUES ('login');"
    )


def fresh_install_snapshot():
    reset()
    applied = migrate()
    assert applied == list(range(1, len(dbmigrate.load()) + 1)), applied
    return snapshot()


def test_fresh_install_and_rerun():
    fresh = fresh_install_snapshot()
    before = state()
    assert migrate() == []
    assert state() == before
    assert fresh == before[0]


def test_databases_with_the_former_text_stay_valid():
    fresh_install_snapshot()
    known = dbmigrate.former()
    assert known and {v for v, _ in known} <= {m[0] for m in dbmigrate.load()}
    run_sql(
        "ALTER TABLE qa_runs ADD COLUMN gone TEXT;"
        + "".join(f"UPDATE schema_migrations SET checksum = '{checksum}' WHERE version = {version};" for version, checksum in known)
    )
    seed()
    before = state()
    assert migrate() == [] and state() == before
    assert query("SELECT run_uuid, origin FROM qa_runs") == [("r1", "scheduled")]
    run_sql("UPDATE schema_migrations SET checksum = 'x' WHERE version = 1")
    try:
        migrate()
    except dbmigrate.MigrationError as exc:
        assert "was changed after release" in str(exc)
    else:
        raise AssertionError("MigrationError expected")


def test_newer_db_refuses_start():
    fresh_install_snapshot()
    run_sql("INSERT INTO schema_migrations (version, name, checksum) VALUES (999, 'future', 'x')")
    try:
        migrate()
    except dbmigrate.MigrationError as exc:
        assert "newer than this image" in str(exc)
    else:
        raise AssertionError("MigrationError expected")


def test_failed_migration_rolls_back():
    reset()
    d = tempfile.mkdtemp()
    try:
        shutil.copy(os.path.join(dbmigrate.MIGRATIONS_DIR, "0001_baseline.sql"), d)
        with open(os.path.join(d, "0002_broken.sql"), "w", encoding="utf-8") as fh:
            fh.write("CREATE TABLE half_done (id INT); SELECT * FROM no_such_table;")
        try:
            migrate(d)
        except psycopg2.Error:
            pass
        else:
            raise AssertionError("error expected")
        assert query("SELECT max(version) FROM schema_migrations") == [(1,)]
        assert query("SELECT to_regclass('public.half_done')") == [(None,)]
        # The lock was released: a clean run still works.
        os.remove(os.path.join(d, "0002_broken.sql"))
        assert migrate(d) == []
    finally:
        shutil.rmtree(d)


def test_concurrent_start_applies_once():
    reset()
    results, errors = [], []

    def worker():
        try:
            results.append(migrate())
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, errors
    n = len(dbmigrate.load())
    assert sorted(results, key=len) == [[]] * 3 + [list(range(1, n + 1))], results
    assert query("SELECT count(*) FROM schema_migrations") == [(n,)]


EXAMPLE = [("tb_example", os.path.join(HERE, "fixtures", "plugins", "tb_example", "migrations"))]


def migrate_plugins(plugins):
    conn = connect()
    try:
        return dbmigrate.migrate(conn, plugins=plugins)
    finally:
        conn.close()


def test_plugin_tables_survive_without_the_plugin():
    reset()
    migrate_plugins(EXAMPLE)
    run_sql("INSERT INTO tb_example_note (note) VALUES ('keep')")
    before = state()
    assert migrate_plugins(EXAMPLE) == [] and state() == before
    migrate()  # OS image: the plugin is gone
    migrate_plugins(EXAMPLE)
    assert query("SELECT note FROM tb_example_note") == [("keep",)]


def test_plugin_migration_errors():
    def refused(files, needle, name="tb_x"):
        d = tempfile.mkdtemp()
        try:
            for fname, sql in files.items():
                with open(os.path.join(d, fname), "w", encoding="utf-8") as fh:
                    fh.write(sql)
            migrate_plugins([(name, d)])
        except dbmigrate.MigrationError as exc:
            assert needle in str(exc), exc
        else:
            raise AssertionError(f"error expected: {needle}")
        finally:
            shutil.rmtree(d)

    reset()
    refused({"0001_a.sql": "CREATE TABLE other (id INT)"}, "foreign table 'other'")
    refused({"0001_a.sql": "DROP TABLE sqa_tag"}, "foreign table 'sqa_tag'")
    assert query("SELECT to_regclass('other'), to_regclass('sqa_tag')") == [(None, "sqa_tag")]
    refused({"0002_a.sql": "SELECT 1"}, "without gaps")
    migrate_plugins(EXAMPLE)
    refused({}, "newer than this image", name="tb_example")
    refused({"0001_note.sql": "SELECT 1"}, "changed after release", name="tb_example")


def test_service_entry_points():
    # Both services resolve the shared runner from the repo layout and migrate on start.
    reset()
    sys.path.insert(0, os.path.join(HERE, "..", "ingest"))
    import app  # noqa: E402

    app.run_migrations()
    before = state()
    sys.path.insert(0, os.path.join(HERE, "..", "dashboard"))
    import server  # noqa: E402

    server.run_migrations(retries=1)
    assert state() == before


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
    reset()
    print("OK")
