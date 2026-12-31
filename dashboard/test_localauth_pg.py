#!/usr/bin/env python3
"""localauth DB tests against a real Postgres (first start, forced change, lockout, reset).

Needs psycopg2, argon2-cffi and a scratch database via PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD. The test
drops and recreates the `public` schema, so never point it at real data. Without PGHOST it skips, unless
REQUIRE_PG=1 (CI). Run: `PGHOST=localhost PGUSER=sqa PGPASSWORD=sqa PGDATABASE=sqa python3 test_localauth_pg.py`
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

if not os.environ.get("PGHOST"):
    if os.environ.get("REQUIRE_PG") == "1":
        sys.exit("PGHOST not set but REQUIRE_PG=1")
    print("SKIP (no PGHOST)")
    sys.exit(0)

import psycopg2  # noqa: E402

sys.path.insert(0, os.path.join(HERE, "..", "db"))
import dbmigrate  # noqa: E402
import localauth as la  # noqa: E402

PG = {
    "host": os.environ["PGHOST"],
    "port": int(os.environ.get("PGPORT", "5432")),
    "dbname": os.environ.get("PGDATABASE", "sqa"),
    "user": os.environ.get("PGUSER", "sqa"),
    "password": os.environ.get("PGPASSWORD", ""),
}
EMAIL = "admin@example.com"
START = "start-password-123"
NEW = "a-much-better-password"


def fresh():
    conn = psycopg2.connect(**PG)
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
    conn.autocommit = False
    dbmigrate.migrate(conn)
    return conn


def row(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT email, pw_hash, must_change, session_epoch, failed_count, locked_until IS NOT NULL FROM dash_local_account")
        rows = cur.fetchall()
    conn.commit()
    assert len(rows) == 1, rows
    return dict(zip(("email", "pw_hash", "must_change", "epoch", "failed", "locked"), rows[0]))


def unlock(conn):
    with conn, conn.cursor() as cur:
        cur.execute("UPDATE dash_local_account SET locked_until = now() - interval '1 second'")


def test_first_start_creates_admin_with_forced_change():
    conn = fresh()
    assert la.bootstrap_admin(conn, " Admin@Example.com ", START) == "created"
    r = row(conn)
    assert r["email"] == EMAIL and r["must_change"] and r["pw_hash"].startswith("$argon2id$")
    assert START not in r["pw_hash"]
    status, acct = la.attempt_login(conn, EMAIL, START)
    assert status == "must_change" and acct["id"]


def test_restart_ignores_env_password():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    before = row(conn)["pw_hash"]
    assert la.bootstrap_admin(conn, EMAIL, "some-other-password") == "exists"
    assert row(conn)["pw_hash"] == before


def test_changed_email_renames_single_admin():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    assert la.bootstrap_admin(conn, "new@example.com", "") == "email_updated"
    assert row(conn)["email"] == "new@example.com"
    assert la.attempt_login(conn, "new@example.com", START)[0] == "must_change"


def test_first_start_without_usable_password_fails():
    conn = fresh()
    for pw in ("", "short"):
        try:
            la.bootstrap_admin(conn, EMAIL, pw)
        except ValueError:
            pass
        else:
            raise AssertionError("expected ValueError")
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM dash_local_account")
        assert cur.fetchone()[0] == 0


def test_forced_change_then_login_ok():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    _, acct = la.attempt_login(conn, EMAIL, START)
    assert la.change_password(conn, acct["id"], 0, "wrong-current-pass", NEW) == ("wrong_current", None)
    assert la.change_password(conn, acct["id"], 0, START, "short") == ("too_short", None)
    assert la.change_password(conn, acct["id"], 0, START, START) == ("unchanged", None)
    assert la.change_password(conn, acct["id"], 0, START, "Admin@Example.com") == ("equals_email", None)
    assert la.change_password(conn, acct["id"], 5, START, NEW) == ("session", None)
    problem, epoch = la.change_password(conn, acct["id"], 0, START, NEW)
    assert problem is None and epoch == 1
    r = row(conn)
    assert not r["must_change"] and r["epoch"] == 1
    assert la.attempt_login(conn, EMAIL, START)[0] == "invalid"
    status, acct = la.attempt_login(conn, EMAIL, NEW)
    assert status == "ok" and acct["session_epoch"] == 1
    assert la.current_epoch(conn, acct["id"]) == 1 and la.current_epoch(conn, 0) is None
    assert la.main_account(conn) == acct["id"] == la.main_account(conn, EMAIL.upper())


def test_emergency_account_takes_over_no_other():
    conn = fresh()
    assert la.main_account(conn) is None
    with conn, conn.cursor() as cur:
        cur.execute("INSERT INTO dash_local_account (email, pw_hash) VALUES ('member@example.com', 'x') RETURNING id")
        member = cur.fetchone()[0]
    assert la.main_account(conn) == member and la.main_account(conn, EMAIL) is None and la.reset_admin(conn, EMAIL) is None
    assert la.bootstrap_admin(conn, EMAIL, START, rename=False) == "created"
    assert la.main_account(conn, EMAIL) not in (None, member) and la.account_email(conn, member) == "member@example.com"
    assert la.reset_admin(conn, EMAIL)[0] == EMAIL


def test_unknown_email_is_invalid():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    assert la.attempt_login(conn, "nobody@example.com", START) == ("invalid", None)
    assert la.attempt_login(conn, "", START) == ("invalid", None)
    assert la.attempt_login(conn, EMAIL, "") == ("invalid", None)
    assert row(conn)["failed"] == 0


def test_lockout_after_five_failures():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    for _ in range(4):
        assert la.attempt_login(conn, EMAIL, "wrong-password-x")[0] == "invalid"
    assert la.attempt_login(conn, EMAIL, "wrong-password-x")[0] == "locked"
    r = row(conn)
    assert r["failed"] == 5 and r["locked"]
    # While locked even the right password is refused and nothing is counted.
    assert la.attempt_login(conn, EMAIL, START)[0] == "locked"
    assert row(conn)["failed"] == 5
    unlock(conn)
    # The next failure locks again (longer); a success resets the counter.
    assert la.attempt_login(conn, EMAIL, "wrong-password-x")[0] == "locked"
    unlock(conn)
    assert la.attempt_login(conn, EMAIL, START)[0] == "must_change"
    r = row(conn)
    assert r["failed"] == 0 and not r["locked"]


def test_lock_duration_in_db():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    for _ in range(5):
        la.attempt_login(conn, EMAIL, "wrong-password-x")
    with conn.cursor() as cur:
        cur.execute("SELECT EXTRACT(EPOCH FROM locked_until - now()) FROM dash_local_account")
        secs = float(cur.fetchone()[0])
    conn.commit()
    assert 50 < secs <= 60, secs


def test_reset_admin():
    conn = fresh()
    assert la.reset_admin(conn) is None
    la.bootstrap_admin(conn, EMAIL, START)
    _, acct = la.attempt_login(conn, EMAIL, START)
    la.change_password(conn, acct["id"], 0, START, NEW)
    for _ in range(5):
        la.attempt_login(conn, EMAIL, "wrong-password-x")
    email, pw = la.reset_admin(conn)
    assert email == EMAIL and pw
    r = row(conn)
    assert r["must_change"] and r["failed"] == 0 and not r["locked"] and r["epoch"] == 2
    assert la.attempt_login(conn, EMAIL, NEW)[0] == "invalid"
    assert la.attempt_login(conn, EMAIL, pw)[0] == "must_change"


def test_rehash_on_weaker_params():
    conn = fresh()
    from argon2 import PasswordHasher

    weak = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash(START)
    with conn, conn.cursor() as cur:
        cur.execute("INSERT INTO dash_local_account (email, pw_hash, must_change) VALUES (%s, %s, FALSE)", [EMAIL, weak])
    assert la.attempt_login(conn, EMAIL, START)[0] == "ok"
    upgraded = row(conn)["pw_hash"]
    assert upgraded != weak and not la._ph().check_needs_rehash(upgraded)


def test_migration_rerun_keeps_accounts():
    conn = fresh()
    la.bootstrap_admin(conn, EMAIL, START)
    dbmigrate.migrate(conn)
    assert row(conn)["email"] == EMAIL


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
            n += 1
    print(f"OK ({n} tests)")
