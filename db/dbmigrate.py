"""Numbered SQL migrations for the dashboard database (shared by ingest and dashboard).

Files live in db/migrations as NNNN_<name>.sql, numbered 0001, 0002, ... without gaps. Each pending file runs
in its own transaction together with its row in `schema_migrations`. Both services call migrate() at start;
a Postgres advisory lock makes sure only one of them applies migrations at a time.

Rules: forward only (no down scripts; rollback = backup restore). An applied file is never edited (checksum
check). A service refuses to start when the DB carries a version it does not know (image older than DB).
Destructive changes ship in two steps: stop using the object first, drop it in a later release.
Plugins (contract v2) bring their own migrations: same rules, tracked per plugin in
`plugin_migrations`, applied after the core under the same lock. Their tables start with "<plugin>_". Tables of a
plugin that is not installed stay untouched.
Stdlib + a DB-API connection (psycopg2) only.
"""

import hashlib
import os
import re

MIGRATIONS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "migrations")
# Arbitrary fixed key for pg_advisory_lock, shared by every service that migrates this DB.
LOCK_KEY = 7_313_001
_FILE_RE = re.compile(r"^(\d{4})_([a-z0-9_]+)\.sql$")

TABLE_DDL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    checksum    TEXT NOT NULL,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
)
"""

PLUGIN_TABLE_DDL = """
CREATE TABLE IF NOT EXISTS plugin_migrations (
    plugin      TEXT NOT NULL,
    version     INTEGER NOT NULL,
    name        TEXT NOT NULL,
    checksum    TEXT NOT NULL,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (plugin, version)
)
"""


class MigrationError(RuntimeError):
    """The migration set or the DB state is inconsistent; the service must not start."""


def load(directory=MIGRATIONS_DIR):
    """Return [(version, name, sql, checksum)] sorted by version; validate names and numbering."""
    found = []
    for fname in sorted(os.listdir(directory)):
        if not fname.endswith(".sql"):
            continue
        m = _FILE_RE.match(fname)
        if not m:
            raise MigrationError(f"bad migration file name: {fname}")
        with open(os.path.join(directory, fname), "rb") as fh:
            raw = fh.read()
        found.append((int(m.group(1)), m.group(2), raw.decode("utf-8"), hashlib.sha256(raw).hexdigest()))
    for expected, item in enumerate(found, start=1):
        if item[0] != expected:
            raise MigrationError(f"migration numbering must be 1..n without gaps, got {item[0]} at {expected}")
    return found


def former(directory=MIGRATIONS_DIR):
    """{(version, checksum)} of texts that count as applied although the file says it differently now."""
    try:
        with open(os.path.join(directory, "former.sha256"), encoding="utf-8") as fh:
            lines = [line.split() for line in fh if not line.startswith("#")]
    except FileNotFoundError:
        return set()
    return {(int(name.split("_")[0]), checksum) for checksum, name in filter(None, lines)}


def plan(migrations, applied, known_former=frozenset()):
    """Return the pending migrations. applied = {version: checksum} from schema_migrations."""
    known = {v: c for v, _, _, c in migrations}
    unknown = sorted(v for v in applied if v not in known)
    if unknown:
        raise MigrationError(f"database schema version {unknown[-1]} is newer than this image knows ({len(known)}); deploy a newer image or restore a backup")
    for version, checksum in applied.items():
        if known[version] != checksum and (version, checksum) not in known_former:
            raise MigrationError(f"applied migration {version:04d} was changed after release")
    return [m for m in migrations if m[0] not in applied]


def _tables(cur):
    cur.execute("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()")
    return {r[0] for r in cur.fetchall()}


def check_tables(plugin, before, after):
    """A plugin migration may only add or drop tables named "<plugin>_..."."""
    foreign = sorted(t for t in before ^ after if not t.startswith(plugin + "_"))
    if foreign:
        raise MigrationError(f"plugin {plugin}: migration touches foreign table {foreign[0]!r}, plugin tables start with {plugin + '_'!r}")


def _migrate_plugin(conn, cur, plugin, directory):
    try:
        migrations = load(directory)
        cur.execute("SELECT version, checksum FROM plugin_migrations WHERE plugin = %s", [plugin])
        pending = plan(migrations, dict(cur.fetchall()))
    except MigrationError as exc:
        raise MigrationError(f"plugin {plugin}: {exc}") from None
    for version, name, sql, checksum in pending:
        conn.autocommit = False
        try:
            before = _tables(cur)
            cur.execute(sql)
            check_tables(plugin, before, _tables(cur))
            cur.execute("INSERT INTO plugin_migrations (plugin, version, name, checksum) VALUES (%s, %s, %s, %s)", [plugin, version, name, checksum])
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.autocommit = True


def migrate(conn, directory=MIGRATIONS_DIR, plugins=()):
    """Apply all pending migrations on an open connection; return the list of applied core versions.

    plugins: [(plugin name, migrations directory)], applied after the core.

    The connection is used in autocommit mode for the lock; each migration runs in its own transaction.
    """
    migrations = load(directory)
    conn.autocommit = True
    cur = conn.cursor()
    cur.execute("SELECT pg_advisory_lock(%s)", [LOCK_KEY])
    try:
        cur.execute(TABLE_DDL)
        cur.execute("SELECT version, checksum FROM schema_migrations")
        pending = plan(migrations, dict(cur.fetchall()), former(directory))
        done = []
        for version, name, sql, checksum in pending:
            conn.autocommit = False
            try:
                cur.execute(sql)
                cur.execute("INSERT INTO schema_migrations (version, name, checksum) VALUES (%s, %s, %s)", [version, name, checksum])
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.autocommit = True
            done.append(version)
        if plugins:
            cur.execute(PLUGIN_TABLE_DDL)
        for plugin, plugin_dir in plugins:
            _migrate_plugin(conn, cur, plugin, plugin_dir)
        return done
    finally:
        cur.execute("SELECT pg_advisory_unlock(%s)", [LOCK_KEY])
        cur.close()
