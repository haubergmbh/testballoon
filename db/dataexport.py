"""Dashboard export/import.

One .tar.gz holds everything a dashboard owns as test/result data:

  manifest.json                    format, schema version, row counts, SHA-256 of every other member
  data/<table>.jsonl               one JSON object per row, ids kept (rows reference each other by id)
  data/plugins/<table>.jsonl       rows of an Enterprise plugin table (contract v2; never 'for OS')
  data/extra/<table>.jsonl         rows to read or to use elsewhere, an import leaves them out (only when asked for)
  files/screenshots/<rel>          screenshot + thumbnail files referenced by sqa_screenshot
  files/traces/<rel>               trace.zip files referenced by sqa_trace

A run filter (`run_uuids`) limits the run-bound tables to those runs; the Enterprise plugin uses it for the
"for OS" export of one domain. `max_domains` on import is the OS restore limit.

Not exported: local accounts and schema_migrations. Stored test passwords only with an export password (secrets.json.enc, Enterprise, never 'for
OS'); the rows of sqa_setting/sqa_cred always go without them. Uploaded JMeter plans may hold passwords, so their
content travels there too; without the export password an import leaves them out and counts them (plans_missing). Import only into an empty dashboard and only from the same or an older schema version.
The archive is verified completely (members, hashes, paths) before anything is written; DB rows go in one
transaction, which commits only after all files are in place. Stdlib + psycopg2, shared by dashboard + ingest.
"""

import datetime
import decimal
import hashlib
import io
import json
import os
import shutil
import tarfile
import tempfile
import time
import zlib
from urllib.parse import urlsplit

FORMAT = "testballoon-dashboard-export"
FORMAT_VERSION = 1
# Order matters: sqa_ai_message references sqa_ai_eval. ids are kept.
TABLES = (
    "qa_runs",
    "sqa_findings",
    "sqa_screenshot",
    "sqa_trace",
    "sqa_annotation",
    "sqa_tag",
    "sqa_ai_eval",
    "sqa_ai_message",
    "sqa_compare",
    "sqa_ignore",
    "sqa_spec",
    "sqa_setting",
    "sqa_cred",
    "site_page",
    "site_exclude",
    "monitor_check",
    "monitor_day",
    "monitor_outage",
    "run_deleted",
)
# Tables without a serial id: their sort order. Their `secret` column is never exported (the ciphertext only opens
# with this dashboard's DASH_CRED_KEY); passwords travel only in the password-protected secrets.json.enc.
NO_ID_ORDER = {"sqa_setting": "target, kind", "sqa_cred": "label", "monitor_day": "check_id, day", "run_deleted": "run_uuid"}
SECRET_COLUMNS = {"sqa_setting": "secret", "sqa_cred": "secret"}
SECRETS_MEMBER = "secrets.json.enc"
# Values of load tests second by second. They belong to jobs of this installation, so no import takes them.
EXTRA_TABLES = {"load_live": "run_uuid, zone, t", "load_zone": "run_uuid, zone"}
# Columns that hold a relative file path, and the store (key in `dirs`) they point into.
FILE_COLUMNS = {
    "sqa_screenshot": (("s3_key", "screenshots"), ("thumb_key", "screenshots")),
    "sqa_trace": (("path", "traces"),),
}
# Tables whose rows belong to a run (run_uuid); the rest (tag catalog) is always exported in full.
RUN_TABLES = ("qa_runs", "sqa_findings", "sqa_screenshot", "sqa_trace", "sqa_annotation", "sqa_ai_eval")
# A comparison is exported only when all its runs are.
COMPARE_IN_RUNS = "run_uuids <@ to_jsonb(%s::text[])"
MAX_MEMBER = 512 * 1024 * 1024  # one file or table
FETCH_CHUNK = 8 * 1024 * 1024
MAX_TOTAL = 20 * 1024 * 1024 * 1024


class ExportError(Exception):
    """The archive or the target is not acceptable; the message is safe to show."""


def _sha256_file(fh):
    h = hashlib.sha256()
    for chunk in iter(lambda: fh.read(1024 * 1024), b""):
        h.update(chunk)
    return h.hexdigest()


def _json_default(value):
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if isinstance(value, decimal.Decimal):
        return float(value)
    raise TypeError(f"not serialisable: {type(value).__name__}")


def safe_rel(rel):
    """A normalised relative path inside a store, or None if it is empty, absolute or escapes the store."""
    if not isinstance(rel, str) or not rel or "\x00" in rel or "\\" in rel:
        return None
    norm = os.path.normpath(rel)
    if norm != rel or os.path.isabs(norm) or norm == "." or norm == ".." or norm.startswith("../"):
        return None
    return norm


def domain_of(target):
    """Lower-case host of a run target ('https://a.example:8443/x' or 'a.example/x'), or '' if there is none."""
    if not isinstance(target, str) or not target.strip():
        return ""
    t = target.strip()
    try:
        host = urlsplit(t if "://" in t else "//" + t).hostname
    except ValueError:
        return ""
    return (host or "").lower()


def domains(conn):
    """Sorted distinct domains of all runs."""
    with conn, conn.cursor() as cur:  # ends its transaction (callers may switch autocommit next)
        cur.execute("SELECT DISTINCT target FROM qa_runs WHERE target IS NOT NULL AND target <> ''")
        return sorted({d for (t,) in cur.fetchall() if (d := domain_of(t))})


def run_uuids_for_domain(conn, domain):
    """run_uuids of all runs whose target host is `domain`."""
    domain = (domain or "").strip().lower()
    with conn, conn.cursor() as cur:
        cur.execute("SELECT run_uuid, target FROM qa_runs WHERE run_uuid IS NOT NULL")
        return {u for u, t in cur.fetchall() if domain and domain_of(t) == domain}


def schema_version(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT COALESCE(max(version), 0) FROM schema_migrations")
        return int(cur.fetchone()[0])


def plugin_versions(conn):
    """{plugin: highest applied migration}; empty before the first plugin with own tables."""
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('plugin_migrations')")
        if cur.fetchone()[0] is None:
            return {}
        cur.execute("SELECT plugin, max(version) FROM plugin_migrations GROUP BY plugin")
        return {p: int(v) for p, v in cur.fetchall()}


def table_columns(conn, table):
    """(column, data_type) of a table in physical order."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = %s ORDER BY ordinal_position",
            [table],
        )
        return cur.fetchall()


def _rows(conn, table, run_uuids=None, spec_domain=None, order=None, secret=None):
    cols = [c for c, _ in table_columns(conn, table)]
    sql = f"SELECT {', '.join(cols)} FROM {table}"  # noqa: S608 — names from TABLES/catalog
    params = []
    if run_uuids is not None and table in RUN_TABLES:
        sql += " WHERE run_uuid = ANY(%s)"
        params = [sorted(run_uuids)]
        if table == "sqa_ai_eval":
            sql += f" OR compare_uuid IN (SELECT uuid FROM sqa_compare WHERE {COMPARE_IN_RUNS})"
            params *= 2
    elif run_uuids is not None and table == "sqa_ai_message":
        sql += (
            f" WHERE eval_id IN (SELECT id FROM sqa_ai_eval WHERE run_uuid = ANY(%s) OR compare_uuid IN (SELECT uuid FROM sqa_compare WHERE {COMPARE_IN_RUNS}))"
        )
        params = [sorted(run_uuids)] * 2
    elif run_uuids is not None and table == "sqa_compare":
        sql += f" WHERE {COMPARE_IN_RUNS}"
        params = [sorted(run_uuids)]
    elif run_uuids is not None and table == "sqa_ignore":  # the rules of the exported sites
        sql += " WHERE site IN (SELECT lower(substring(target from '^(?:https?://)?([^/?#]+)')) FROM qa_runs WHERE run_uuid = ANY(%s))"
        params = [sorted(run_uuids)]
    elif spec_domain is not None and table in ("site_page", "site_exclude"):  # 'for OS': the pages of this domain
        sql += " WHERE domain = %s"
        params = [spec_domain]
    elif spec_domain is not None and table.startswith("monitor_"):  # 'for OS': the monitoring of this domain
        sql += " WHERE domain = %s" if table == "monitor_check" else " WHERE check_id IN (SELECT id FROM monitor_check WHERE domain = %s)"
        params = [spec_domain]
    elif table.startswith("monitor_"):
        sql += _own_check(table)
    with conn.cursor(name=f"exp_{table}") as cur:  # server-side cursor: large tables stream
        cur.itersize = 1000
        cur.execute(sql + " ORDER BY " + (order or NO_ID_ORDER.get(table, "id")), params)
        for r in cur:
            row = dict(zip(cols, r))
            if table in SECRET_COLUMNS:
                row[SECRET_COLUMNS[table]] = ""
            if secret:
                row[secret] = ""
            if table == "sqa_spec" and row.get("kind") == "jmx":
                if spec_domain is not None:
                    continue  # 'for OS': load tests from zones need Enterprise there
                row["spec_content"] = ""  # sealed with the key of this installation; travels in secrets.json.enc
            if spec_domain is not None and table == "sqa_setting" and row.get("target"):
                continue  # 'for OS': only the settings of the primary target
            if spec_domain is not None and table == "sqa_cred" and row.get("domain") not in ("", spec_domain):
                continue  # 'for OS': the accounts of this domain
            if spec_domain is not None and table == "sqa_spec" and domain_of(row.get("target")) not in ("", spec_domain):
                continue  # 'for OS': specs of this domain plus specs without a target
            if spec_domain is not None and table == "run_deleted" and domain_of(row.get("target")) != spec_domain:
                continue  # 'for OS': the record of this domain
            if spec_domain is not None and table == "sqa_spec" and row.get("kind") == "load":
                continue  # 'for OS': load tests from zones need Enterprise there
            yield row


def _fetch(remote, store, rel, path):
    """Copy a file that lies elsewhere to `path`; False when it is not there. A storage that fails stops the export."""
    size, read = remote
    total = size(store, rel)
    if total is None:
        return False
    try:
        with open(path, "wb") as fh:
            for start in range(0, total, FETCH_CHUNK):
                fh.write(read(store, rel, start, min(start + FETCH_CHUNK, total)))
    except OSError:
        raise ExportError("a file could not be fetched from the file storage") from None
    return True


def export_archive(
    conn,
    dirs,
    out,
    dashboard_version="dev",
    run_uuids=None,
    extra=None,
    spec_domain=None,
    secrets_password=None,
    cred_key=None,
    plugin_tables=None,
    remote=None,
    extra_tables=False,
):
    """Write the export of the connected DB + file stores (`dirs`: {'screenshots': path, 'traces': path}) to the
    binary file object `out`. Returns the manifest. Missing referenced files are listed, not fatal.

    run_uuids: only these runs (and their rows) instead of all. extra: additional manifest keys (edition, domains).
    spec_domain: only test-library specs whose target is this domain or empty (the 'for OS' export).
    secrets_password: also export the stored test passwords, encrypted with this password (scrypt + AES-GCM) in
    secrets.json.enc; needs cred_key (DASH_CRED_KEY). Never for the 'for OS' export.
    plugin_tables: {plugin: [{"name", "order", "secret"}]} of the loaded plugins; left out 'for OS'.
    extra_tables: also EXTRA_TABLES, for a person or another program.
    remote: (size, read) of the plugin contract v14 for files that are not on the disk.
    """
    if secrets_password and spec_domain is not None:
        raise ExportError("the export for OS never holds passwords")
    if conn.autocommit:
        conn.autocommit = False  # the server-side cursor needs a transaction
    manifest = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "schema_version": schema_version(conn),
        "created_at": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
        "dashboard_version": dashboard_version,
        "tables": {},
        "files": {},
        "missing_files": [],
    }
    for key, value in (extra or {}).items():
        if key not in manifest:
            manifest[key] = value
    with tempfile.TemporaryDirectory() as tmp, tarfile.open(fileobj=out, mode="w:gz") as tar:

        def add(arcname, path):
            with open(path, "rb") as fh:
                digest = _sha256_file(fh)
            info = tar.gettarinfo(path, arcname)
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mode = 0o644
            with open(path, "rb") as fh:
                tar.addfile(info, fh)
            return digest

        wanted = {}
        with conn:
            for table in TABLES:
                path = os.path.join(tmp, table + ".jsonl")
                count = 0
                with open(path, "w", encoding="utf-8") as fh:
                    for row in _rows(conn, table, run_uuids, None if spec_domain is None else spec_domain.strip().lower()):
                        fh.write(json.dumps(row, default=_json_default, ensure_ascii=False, sort_keys=True) + "\n")
                        count += 1
                        for col, store in FILE_COLUMNS.get(table, ()):
                            rel = safe_rel(row.get(col))
                            if rel:
                                wanted[f"files/{store}/{rel}"] = (store, rel)
                manifest["tables"][table] = {"rows": count, "sha256": add(f"data/{table}.jsonl", path)}
            if extra_tables and spec_domain is None:
                manifest["extra"] = {}
                for table, order in EXTRA_TABLES.items():
                    path = os.path.join(tmp, table + ".jsonl")
                    count = 0
                    with open(path, "w", encoding="utf-8") as fh:
                        for row in _rows(conn, table, order=order):
                            fh.write(json.dumps(row, default=_json_default, ensure_ascii=False, sort_keys=True) + "\n")
                            count += 1
                    manifest["extra"][table] = {"rows": count, "sha256": add(f"data/extra/{table}.jsonl", path)}
            if plugin_tables and spec_domain is None and (extra or {}).get("edition") != "os":
                versions = plugin_versions(conn)
                manifest["plugins"] = {}
                for plugin in sorted(plugin_tables):
                    entry = {"schema_version": versions.get(plugin, 0), "tables": {}}
                    for spec in plugin_tables[plugin]:
                        table = spec["name"]
                        path = os.path.join(tmp, table + ".jsonl")
                        count = 0
                        with open(path, "w", encoding="utf-8") as fh:
                            for row in _rows(conn, table, order=spec["order"], secret=spec["secret"]):
                                fh.write(json.dumps(row, default=_json_default, ensure_ascii=False, sort_keys=True) + "\n")
                                count += 1
                        entry["tables"][table] = {"rows": count, "sha256": add(f"data/plugins/{table}.jsonl", path)}
                    manifest["plugins"][plugin] = entry
        if secrets_password:
            import configlib  # noqa: PLC0415 — needs cryptography; only for password exports

            try:
                items = configlib.export_secrets(conn, cred_key)
                blob = configlib.encrypt_export(secrets_password, items)
            except configlib.ConfigError as exc:
                raise ExportError(str(exc)) from None
            spath = os.path.join(tmp, SECRETS_MEMBER)
            with open(spath, "wb") as fh:
                fh.write(blob)
            manifest["secrets"] = {"count": len(items), "sha256": add(SECRETS_MEMBER, spath)}
        for arcname in sorted(wanted):
            store, rel = wanted[arcname]
            src = os.path.join(dirs[store], rel)
            if os.path.isfile(src) and not os.path.islink(src):
                manifest["files"][arcname] = add(arcname, src)
            elif remote and _fetch(remote, store, rel, os.path.join(tmp, "remote")):
                manifest["files"][arcname] = add(arcname, os.path.join(tmp, "remote"))
            else:
                manifest["missing_files"].append(arcname)
        data = json.dumps(manifest, indent=2, sort_keys=True).encode()
        info = tarfile.TarInfo("manifest.json")
        info.size = len(data)
        info.mtime = int(time.time())
        info.mode = 0o644
        tar.addfile(info, io.BytesIO(data))
    return manifest


def _read_manifest(tar):
    try:
        member = tar.getmember("manifest.json")
    except KeyError:
        raise ExportError("manifest.json missing") from None
    if not member.isfile() or member.size > 64 * 1024 * 1024:
        raise ExportError("manifest.json invalid")
    try:
        manifest = json.loads(tar.extractfile(member).read())
    except ValueError:
        raise ExportError("manifest.json is not JSON") from None
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise ExportError("not a TestBalloon dashboard export")
    if manifest.get("format_version") != FORMAT_VERSION:
        raise ExportError(f"unsupported format version {manifest.get('format_version')}")
    if not isinstance(manifest.get("tables"), dict) or not isinstance(manifest.get("files"), dict):
        raise ExportError("manifest.json incomplete")
    return manifest


def _plugin_entries(manifest):
    """[(plugin, table, {"rows", "sha256"})] of the manifest; ExportError when it is malformed."""
    out = []
    plugins = manifest.get("plugins") or {}
    if not isinstance(plugins, dict):
        raise ExportError("manifest.json incomplete")
    for plugin, entry in plugins.items():
        tables = entry.get("tables") if isinstance(entry, dict) else None
        if not isinstance(tables, dict) or not isinstance(entry.get("schema_version"), int):
            raise ExportError("manifest.json incomplete")
        for table, meta in tables.items():
            if not isinstance(meta, dict) or not table.startswith(plugin + "_") or not table.isidentifier():
                raise ExportError(f"bad plugin table in manifest: {table!r}")
            out.append((plugin, table, meta))
    return out


def _check_plugins(conn, manifest, plugin_tables):
    """Refuse plugin data this dashboard cannot hold (plugin missing or older), so nothing is lost silently."""
    known = {p: {t["name"] for t in tables} for p, tables in plugin_tables.items()}
    versions = plugin_versions(conn)
    for plugin, table, _ in _plugin_entries(manifest):
        if table not in known.get(plugin, ()):
            raise ExportError(f"plugin {plugin} with table {table} is not installed here")
        if manifest["plugins"][plugin]["schema_version"] > versions.get(plugin, 0):
            raise ExportError(f"plugin {plugin}: the export is newer than the plugin here")


def verify_archive(path):
    """Check an archive without touching any DB or store. Returns the manifest or raises ExportError.

    Every member must be a regular file listed in the manifest with the right SHA-256; every table and file the
    manifest lists must be present; file paths must stay inside their store.
    """
    try:
        return _verify(path)
    except (tarfile.TarError, OSError, EOFError, zlib.error):
        raise ExportError("file is damaged or incomplete") from None


def _verify(path):
    with tarfile.open(path, mode="r:gz") as tar:
        manifest = _read_manifest(tar)
        expected = {f"data/{t}.jsonl": v.get("sha256") for t, v in manifest["tables"].items() if isinstance(v, dict)}
        unknown_tables = set(manifest["tables"]) - set(TABLES)
        if unknown_tables:
            raise ExportError(f"unknown tables: {', '.join(sorted(unknown_tables))}")
        extra = manifest.get("extra") or {}
        if not isinstance(extra, dict) or not all(t.isidentifier() and isinstance(m, dict) for t, m in extra.items()):
            raise ExportError("manifest.json incomplete")
        for table, meta in extra.items():
            expected[f"data/extra/{table}.jsonl"] = meta.get("sha256")
        for _, table, meta in _plugin_entries(manifest):
            expected[f"data/plugins/{table}.jsonl"] = meta.get("sha256")
        for arcname, digest in manifest["files"].items():
            parts = arcname.split("/", 2)
            if len(parts) != 3 or parts[0] != "files" or parts[1] not in ("screenshots", "traces") or safe_rel(parts[2]) != parts[2]:
                raise ExportError(f"bad file path in manifest: {arcname!r}")
            expected[arcname] = digest
        if manifest.get("secrets") is not None:
            if not isinstance(manifest["secrets"], dict):
                raise ExportError("manifest.json incomplete")
            expected[SECRETS_MEMBER] = manifest["secrets"].get("sha256")
        seen = set()
        total = 0
        for member in tar:
            if member.name == "manifest.json":
                continue
            if member.name not in expected or member.name in seen:
                raise ExportError(f"unexpected archive member: {member.name!r}")
            if not member.isfile():
                raise ExportError(f"not a regular file: {member.name!r}")
            if member.size > MAX_MEMBER:
                raise ExportError(f"member too large: {member.name!r}")
            total += member.size
            if total > MAX_TOTAL:
                raise ExportError("archive too large")
            if _sha256_file(tar.extractfile(member)) != expected[member.name]:
                raise ExportError(f"checksum mismatch: {member.name!r}")
            seen.add(member.name)
        missing = set(expected) - seen
        if missing:
            raise ExportError(f"members missing: {', '.join(sorted(missing))}")
    return manifest


def _own_check(table):
    """The monitoring of a dashboard itself (id 0) belongs to this installation: every dashboard has one."""
    return "" if table not in ("monitor_check", "monitor_day", "monitor_outage") else f" WHERE {'id' if table == 'monitor_check' else 'check_id'} > 0"


def target_is_empty(conn, plugin_tables=()):
    with conn.cursor() as cur:
        for table in (*TABLES, *plugin_tables):
            cur.execute(f"SELECT EXISTS (SELECT 1 FROM {table}{_own_check(table)})")  # noqa: S608 — fixed names
            if cur.fetchone()[0]:
                return False
    return True


def _insert(cur, table, cols, row, json_type):
    names = sorted(set(row) & set(cols))  # an older version may have had columns that are gone now
    values = [json_type(row[c]) if cols[c] in ("json", "jsonb") and row[c] is not None else row[c] for c in names]
    cur.execute(
        f"INSERT INTO {table} ({', '.join(names)}) "  # noqa: S608 — catalog names
        f"VALUES ({', '.join(['%s'] * len(names))})",
        values,
    )


def _reset_serial(cur, table):
    cur.execute(
        f"SELECT setval(pg_get_serial_sequence(%s, 'id'), "  # noqa: S608 — catalog names
        f"COALESCE((SELECT max(id) FROM {table}), 0) + 1, false)",
        [table],
    )


def import_archive(conn, dirs, path, max_domains=None, secrets_password=None, cred_key=None, plugin_tables=None, adapt=None):
    """Import a verified archive into an empty dashboard. Returns {table: rows, 'files': n}.

    Refuses a non-empty target, a newer schema version or an existing file in a store. Columns the export has
    but this schema no longer knows are refused too (no silent data loss). max_domains (OS restore: 1) refuses
    archives whose runs span more domains (manifest and run rows are both checked).
    secrets_password opens secrets.json.enc (a wrong one stops before anything is written); the passwords are
    sealed again with cred_key (this dashboard's DASH_CRED_KEY). Without it the passwords are left out.
    adapt(table, row) returns the row to store, or None to leave it out; it may raise ExportError. counts["left_out"] = those rows.
    counts["plans_missing"] = uploaded JMeter plans whose content is not in the archive or was not opened; they are left out.
    """
    manifest = verify_archive(path)
    secret_items = None
    if manifest.get("secrets") and secrets_password:
        import configlib  # noqa: PLC0415 — needs cryptography; only for password imports

        if not cred_key:
            raise ExportError("DASH_CRED_KEY missing; cannot store the passwords")
        with tarfile.open(path, mode="r:gz") as tar:
            blob = tar.extractfile(SECRETS_MEMBER).read()
        try:
            secret_items = configlib.decrypt_export(secrets_password, blob)
        except configlib.ConfigError as exc:
            raise ExportError(str(exc)) from None
    if max_domains is not None:
        listed = manifest.get("domains", [])
        if not isinstance(listed, list) or len(set(listed)) > max_domains:
            raise ExportError(f"archive holds more than {max_domains} domain(s); export it 'for OS' first")
    if conn.autocommit:
        conn.autocommit = False  # one transaction for all rows
    current = schema_version(conn)
    if int(manifest.get("schema_version", 0)) > current:
        raise ExportError(f"export schema {manifest.get('schema_version')} is newer than this dashboard ({current})")
    plugin_tables = plugin_tables or {}
    _check_plugins(conn, manifest, plugin_tables)
    own_tables = [t["name"] for tables in plugin_tables.values() for t in tables]
    from psycopg2.extras import Json

    counts = {"left_out": 0, "plans_missing": 0}
    plans = (
        {
            str(i.get("uuid")): i["plan"]
            for i in secret_items
            if isinstance(i, dict) and i.get("table") == "sqa_spec" and isinstance(i.get("plan"), str) and i["plan"]
        }
        if isinstance(secret_items, list)
        else {}
    )
    written = []
    seen_domains = set()

    def store(cur, table, cols, row):
        if table == "sqa_spec" and row.get("kind") == "jmx":
            plan = plans.get(str(row.get("uuid")))
            if not plan:
                counts["plans_missing"] += 1
                return
            row = {**row, "spec_content": configlib.seal(cred_key, plan, configlib.PLAN_AAD)}
        row = adapt(table, row) if adapt else row
        if row is None:
            counts["left_out"] += 1
        else:
            _insert(cur, table, cols, row, Json)

    try:
        with conn:  # one transaction: commits only if all rows and files are in place
            with conn.cursor() as cur:
                cur.execute("LOCK TABLE " + ", ".join([*TABLES, *own_tables]) + " IN EXCLUSIVE MODE")
            if not target_is_empty(conn, own_tables):
                raise ExportError("target dashboard is not empty")
            with tarfile.open(path, mode="r:gz") as tar:
                for table in TABLES:
                    if table not in manifest["tables"]:
                        counts[table] = 0
                        continue
                    cols = dict(table_columns(conn, table))
                    n = 0
                    with conn.cursor() as cur:
                        for line in tar.extractfile(f"data/{table}.jsonl"):
                            row = json.loads(line)
                            if max_domains is not None and table in ("qa_runs", "sqa_spec"):
                                d = domain_of(row.get("target"))
                                if d:
                                    seen_domains.add(d)
                                if len(seen_domains) > max_domains:
                                    raise ExportError(f"archive holds more than {max_domains} domain(s); export it 'for OS' first")
                            store(cur, table, cols, row)
                            n += 1
                        if table not in NO_ID_ORDER:
                            _reset_serial(cur, table)
                    if n != manifest["tables"][table].get("rows"):
                        raise ExportError(f"{table}: row count differs from manifest")
                    counts[table] = n - counts["plans_missing"] if table == "sqa_spec" else n
                for _, table, meta in _plugin_entries(manifest):
                    cols = dict(table_columns(conn, table))
                    n = 0
                    with conn.cursor() as cur:
                        for line in tar.extractfile(f"data/plugins/{table}.jsonl"):
                            store(cur, table, cols, json.loads(line))
                            n += 1
                        if cols.get("id") in ("bigint", "integer"):
                            _reset_serial(cur, table)
                    if n != meta.get("rows"):
                        raise ExportError(f"{table}: row count differs from manifest")
                    counts[table] = n
                if secret_items is not None:
                    with conn.cursor() as cur:
                        configlib.import_secrets_sql(cur, cred_key, secret_items)
                counts["secrets"] = len(secret_items) - len(plans) if secret_items is not None else 0
                for arcname in sorted(manifest["files"]):
                    _, place, rel = arcname.split("/", 2)
                    dest = os.path.join(dirs[place], rel)
                    if os.path.lexists(dest):
                        raise ExportError(f"file already exists: {place}/{rel}")
                    os.makedirs(os.path.dirname(dest), exist_ok=True)
                    tmp = dest + ".importing"
                    with tar.extractfile(arcname) as src, open(tmp, "xb") as dst:
                        shutil.copyfileobj(src, dst)
                    os.replace(tmp, dest)
                    written.append(dest)
    except BaseException:
        for dest in written:
            try:
                os.remove(dest)
            except OSError:
                pass
        raise
    counts["files"] = len(written)
    return counts
