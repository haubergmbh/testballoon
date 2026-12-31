#!/usr/bin/env python3
"""Pure tests for dataexport: path safety and archive verification, no DB needed.

Run: `python3 test_dataexport.py` → OK. Stdlib only.
"""

import hashlib
import io
import json
import os
import sys
import tarfile
import tempfile

import dataexport as dx


def _archive(members, manifest=None, extra=None):
    """Build an export-shaped .tar.gz from {name: bytes}; manifest defaults to a matching one."""
    if manifest is None:
        tables, files = {}, {}
        for name, data in members.items():
            digest = hashlib.sha256(data).hexdigest()
            if name.startswith("data/"):
                tables[name[5:-6]] = {"rows": data.count(b"\n"), "sha256": digest}
            else:
                files[name] = digest
        manifest = {"format": dx.FORMAT, "format_version": dx.FORMAT_VERSION, "schema_version": 1, "tables": tables, "files": files}
    fd, path = tempfile.mkstemp(suffix=".tar.gz")
    os.close(fd)
    with tarfile.open(path, "w:gz") as tar:
        for name, data in list(members.items()) + list((extra or {}).items()):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        raw = json.dumps(manifest).encode()
        info = tarfile.TarInfo("manifest.json")
        info.size = len(raw)
        tar.addfile(info, io.BytesIO(raw))
    return path


def _refused(path, needle):
    try:
        dx.verify_archive(path)
    except dx.ExportError as exc:
        assert needle in str(exc), (needle, str(exc))
    else:
        raise AssertionError(f"expected refusal: {needle}")
    finally:
        os.remove(path)


ROW = b'{"id": 1, "run_uuid": "r1"}\n'


def test_safe_rel():
    assert dx.safe_rel("run-1/page.png") == "run-1/page.png"
    for bad in ("", None, "/etc/passwd", "../x", "a/../../x", "a/./b", "a//b", ".", "..", "a\\b", "a\x00b", 5):
        assert dx.safe_rel(bad) is None, bad


def test_valid_archive_passes():
    path = _archive({"data/qa_runs.jsonl": ROW, "files/screenshots/r1/a.png": b"png"})
    try:
        m = dx.verify_archive(path)
        assert m["tables"]["qa_runs"]["rows"] == 1
    finally:
        os.remove(path)


def test_checksum_mismatch():
    m = {"format": dx.FORMAT, "format_version": 1, "schema_version": 1, "files": {}, "tables": {"qa_runs": {"rows": 1, "sha256": "0" * 64}}}
    _refused(_archive({"data/qa_runs.jsonl": ROW}, manifest=m), "checksum mismatch")


def test_unlisted_member():
    _refused(_archive({"data/qa_runs.jsonl": ROW}, extra={"evil.sh": b"x"}), "unexpected archive member")


def test_traversal_in_manifest():
    data = b"x"
    m = {
        "format": dx.FORMAT,
        "format_version": 1,
        "schema_version": 1,
        "tables": {},
        "files": {"files/screenshots/../../etc/cron.d/x": hashlib.sha256(data).hexdigest()},
    }
    _refused(_archive({"files/screenshots/../../etc/cron.d/x": data}, manifest=m), "bad file path")
    m["files"] = {"files/other/a": hashlib.sha256(data).hexdigest()}
    _refused(_archive({"files/other/a": data}, manifest=m), "bad file path")


def test_missing_member():
    m = {
        "format": dx.FORMAT,
        "format_version": 1,
        "schema_version": 1,
        "files": {},
        "tables": {"qa_runs": {"rows": 1, "sha256": hashlib.sha256(ROW).hexdigest()}},
    }
    _refused(_archive({}, manifest=m), "members missing")


def test_unknown_table():
    _refused(_archive({"data/dash_local_account.jsonl": ROW}), "unknown tables")


def test_not_an_export():
    _refused(_archive({}, manifest={"format": "other"}), "not a TestBalloon dashboard export")
    _refused(_archive({}, manifest={"format": dx.FORMAT, "format_version": 99, "tables": {}, "files": {}}), "unsupported format version")
    fd, path = tempfile.mkstemp()
    os.write(fd, b"not a tarball")
    os.close(fd)
    _refused(path, "damaged or incomplete")


def test_cut_or_damaged_archive():
    noise = os.urandom(200_000)
    path = _archive({"data/qa_runs.jsonl": ROW, "files/screenshots/r1/a.png": noise})
    with open(path, "rb") as fh:
        whole = fh.read()
    os.remove(path)
    middle = len(whole) // 2
    for broken in (b"", whole[:1000], whole[:middle], whole[:middle] + b"\xff" * 5000 + whole[middle + 5000 :]):
        fd, path = tempfile.mkstemp(suffix=".tar.gz")
        os.write(fd, broken)
        os.close(fd)
        _refused(path, "")


def test_symlink_member_refused():
    fd, path = tempfile.mkstemp(suffix=".tar.gz")
    os.close(fd)
    m = {"format": dx.FORMAT, "format_version": 1, "schema_version": 1, "tables": {}, "files": {"files/screenshots/a.png": hashlib.sha256(b"").hexdigest()}}
    with tarfile.open(path, "w:gz") as tar:
        info = tarfile.TarInfo("files/screenshots/a.png")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        tar.addfile(info)
        raw = json.dumps(m).encode()
        info = tarfile.TarInfo("manifest.json")
        info.size = len(raw)
        tar.addfile(info, io.BytesIO(raw))
    _refused(path, "not a regular file")


def test_domain_of():
    d = dx.domain_of
    assert d("https://A.Example:8443/x?y") == "a.example"
    assert d("a.example/path") == "a.example"
    assert d("http://[::1]:80/") == "::1"
    assert d("") == "" and d(None) == "" and d("   ") == ""
    assert d("https://") == ""


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
    print(f"OK ({n} tests)")
    sys.exit(0)
