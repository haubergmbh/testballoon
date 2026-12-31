#!/usr/bin/env python3
"""Pure tests for the migration runner (no DB, stdlib only). Run: `python3 test_dbmigrate.py`."""

import hashlib
import os
import tempfile

import dbmigrate


def _dir(files):
    d = tempfile.mkdtemp()
    for name, sql in files.items():
        with open(os.path.join(d, name), "w", encoding="utf-8") as fh:
            fh.write(sql)
    return d


def _raises(fn, text):
    try:
        fn()
    except dbmigrate.MigrationError as exc:
        assert text in str(exc), exc
        return
    raise AssertionError("MigrationError expected")


def test_real_set_is_valid():
    migs = dbmigrate.load()
    assert migs and migs[0][0] == 1 and migs[0][1] == "baseline"
    assert [m[0] for m in migs] == list(range(1, len(migs) + 1))


def test_load_sorts_and_hashes():
    d = _dir({"0002_b.sql": "SELECT 2;", "0001_a.sql": "SELECT 1;", "README.txt": "ignored"})
    migs = dbmigrate.load(d)
    assert [(m[0], m[1]) for m in migs] == [(1, "a"), (2, "b")]
    assert migs[0][3] == hashlib.sha256(b"SELECT 1;").hexdigest()


def test_load_rejects_gaps_and_bad_names():
    _raises(lambda: dbmigrate.load(_dir({"0001_a.sql": "", "0003_c.sql": ""})), "without gaps")
    _raises(lambda: dbmigrate.load(_dir({"0002_b.sql": ""})), "without gaps")
    _raises(lambda: dbmigrate.load(_dir({"1_a.sql": ""})), "bad migration file name")
    _raises(lambda: dbmigrate.load(_dir({"0001_A-b.sql": ""})), "bad migration file name")


def test_plan():
    migs = [(1, "a", "", "c1"), (2, "b", "", "c2")]
    assert [m[0] for m in dbmigrate.plan(migs, {})] == [1, 2]
    assert [m[0] for m in dbmigrate.plan(migs, {1: "c1"})] == [2]
    assert dbmigrate.plan(migs, {1: "c1", 2: "c2"}) == []
    _raises(lambda: dbmigrate.plan(migs, {1: "c1", 2: "c2", 3: "x"}), "newer than this image")
    _raises(lambda: dbmigrate.plan(migs, {1: "changed"}), "changed after release")


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn

    def execute(self, sql, params=None):
        self.conn.log.append(("sql", sql.strip().split("\n")[0][:40], params, self.conn.autocommit))
        if "FAIL" in sql:
            raise RuntimeError("boom")

    def fetchall(self):
        return list(self.conn.applied.items())

    def close(self):
        pass


class FakeConn:
    def __init__(self, applied=None):
        self.applied = applied or {}
        self.log = []
        self.autocommit = False

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.log.append(("commit",))

    def rollback(self):
        self.log.append(("rollback",))


def test_migrate_applies_pending_in_transactions_under_lock():
    d = _dir({"0001_a.sql": "SELECT 1;", "0002_b.sql": "SELECT 2;"})
    conn = FakeConn()
    assert dbmigrate.migrate(conn, d) == [1, 2]
    sqls = [e for e in conn.log if e[0] == "sql"]
    assert sqls[0][1].startswith("SELECT pg_advisory_lock")
    assert sqls[-1][1].startswith("SELECT pg_advisory_unlock")
    # Migration bodies run outside autocommit (own transaction), each followed by a commit.
    body = [e for e in sqls if e[1].startswith("SELECT 1") or e[1].startswith("SELECT 2")]
    assert all(e[3] is False for e in body)
    assert conn.log.count(("commit",)) == 2
    assert conn.autocommit is True


def test_migrate_second_run_is_noop():
    d = _dir({"0001_a.sql": "SELECT 1;"})
    checksum = hashlib.sha256(b"SELECT 1;").hexdigest()
    conn = FakeConn({1: checksum})
    assert dbmigrate.migrate(conn, d) == []
    assert ("commit",) not in conn.log


def test_migrate_rolls_back_and_unlocks_on_error():
    d = _dir({"0001_a.sql": "SELECT FAIL;"})
    conn = FakeConn()
    try:
        dbmigrate.migrate(conn, d)
    except RuntimeError:
        pass
    else:
        raise AssertionError("error expected")
    assert ("rollback",) in conn.log and ("commit",) not in conn.log
    assert conn.log[-1][1].startswith("SELECT pg_advisory_unlock")


def test_migrate_refuses_newer_db_and_unlocks():
    d = _dir({"0001_a.sql": "SELECT 1;"})
    conn = FakeConn({1: hashlib.sha256(b"SELECT 1;").hexdigest(), 2: "x"})
    _raises(lambda: dbmigrate.migrate(conn, d), "newer than this image")
    assert conn.log[-1][1].startswith("SELECT pg_advisory_unlock")


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("OK")
