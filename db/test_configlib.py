#!/usr/bin/env python3
"""Settings + credential library without a DB: crypto, validator port, shaping."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import configlib  # noqa: E402

KEY = bytes(range(32))
OTHER = bytes(range(1, 33))


def refused(fn, code):
    try:
        fn()
    except configlib.ConfigError as exc:
        assert str(exc) == code, exc
        return
    raise AssertionError(f"expected ConfigError {code}")


def test_load_key():
    assert configlib.load_key(KEY.hex()) == KEY
    assert configlib.load_key(" " + KEY.hex().upper() + "\n") == KEY
    for bad in ("", "abc", KEY.hex()[:-2], "zz" * 32, KEY.hex() + "00"):
        assert configlib.load_key(bad) is None, bad


def test_seal_roundtrip_and_binding():
    aad = configlib.setting_aad("", "qa")
    blob = configlib.seal(KEY, "s3cr3t ü", aad)
    assert blob.startswith("v1:") and "s3cr3t" not in blob
    assert configlib.open_secret(KEY, blob, aad) == "s3cr3t ü"
    assert configlib.seal(KEY, "x", aad) != configlib.seal(KEY, "x", aad)  # fresh nonce
    refused(lambda: configlib.open_secret(OTHER, blob, aad), "cred_unreadable")
    refused(lambda: configlib.open_secret(KEY, blob, configlib.setting_aad("t1", "qa")), "cred_unreadable")
    refused(lambda: configlib.open_secret(KEY, blob, configlib.cred_aad("qa")), "cred_unreadable")
    refused(lambda: configlib.open_secret(KEY, "v2:a:b", aad), "cred_unreadable")
    refused(lambda: configlib.open_secret(KEY, blob[:-4], aad), "cred_unreadable")
    refused(lambda: configlib.open_secret(None, blob, aad), "cred_key_missing")
    refused(lambda: configlib.seal(None, "x", aad), "cred_key_missing")
    assert configlib.open_secret(None, "", aad) == ""


def test_export_encryption():
    data = [{"table": "sqa_cred", "label": "a", "password": "s3cr3t-export"}]
    blob = configlib.encrypt_export("correct horse battery", data)
    assert b"s3cr3t-export" not in blob
    assert configlib.decrypt_export("correct horse battery", blob) == data
    refused(lambda: configlib.decrypt_export("wrong password!!", blob), "export_password_wrong")
    refused(lambda: configlib.decrypt_export("x", b"not json"), "export_secrets_invalid")
    refused(lambda: configlib.encrypt_export("short", data), "export_password_short")


def test_normalize_qa():
    entry, err = configlib.normalize("qa", {"preset": "moodle", "crawler_urls": "https://a.example/x\n\n", "username": " u ", "password": "p", "role": "admin"})
    assert not err and entry["crawler_urls"] == ["https://a.example/x"] and entry["username"] == "u"
    assert "password" not in entry
    _, err = configlib.normalize("qa", {"preset": "joomla"})
    assert err == {"preset": "invalid"}
    _, err = configlib.normalize("qa", {"preset": "joomla"}, managed=True)
    assert err == {}  # Moodle owns the preset list managed
    _, err = configlib.normalize("qa", {"preset": "generic", "crawler_urls": ["ftp://x"]})
    assert err == {"crawler_urls": "invalid"}
    _, err = configlib.normalize("qa", {"preset": "generic", "crawler_urls": [f"https://a/{i}" for i in range(26)]})
    assert err == {"crawler_urls": "toomany"}
    _, err = configlib.normalize("qa", {"preset": "generic", "schedule": "daily", "schedule_time": "25:00"})
    assert err == {"schedule_time": "invalid"}
    _, err = configlib.normalize("qa", {"preset": "generic", "zone": "z1"})
    assert err == {"zone": "invalid"}
    _, err = configlib.normalize("qa", {"preset": "generic", "zone": "z1"}, managed=True)
    assert err == {}
    _, err = configlib.normalize("qa", {"preset": "generic", "role": "root"})
    assert err == {"role": "invalid"}


def test_normalize_target_path_all_kinds():
    for kind in configlib.RUN_KINDS:
        base = {"preset": "generic"} if kind == "qa" else {}
        if kind == "performance":
            base = {"threads": 5, "rampup": 1, "duration": 60}
        entry, err = configlib.normalize(kind, {**base, "target_path": "/?a11y=image-alt"})
        assert not err and entry["target_path"] == "/?a11y=image-alt", (kind, err)
        _, err = configlib.normalize(kind, {**base, "target_path": "x"})
        assert err.get("target_path") == "invalid", kind


def test_load_test_minimum():
    _, err = configlib.normalize("performance", {"threads": 2, "rampup": 0, "duration": 59})
    assert err == {"threads": "range", "duration": "range"}
    old = configlib.shape({"threads": 1, "rampup": 0, "duration": 10}, False)  # stored before there was a minimum
    assert (old["threads"], old["duration"]) == (3, 60)


def test_normalize_other_kinds():
    _, err = configlib.normalize("performance", {"threads": 0, "rampup": -1, "duration": 9999})
    assert err == {"threads": "range", "rampup": "range", "duration": "range"}
    entry, err = configlib.normalize("performance", {"threads": "20", "rampup": 5, "duration": 60})
    assert not err and entry["threads"] == 20
    assert configlib.normalize("security", {"preset": "full"})[1] == {"preset": "invalid"}
    assert configlib.normalize("accessibility", {"preset": "wcag3"})[1] == {"preset": "invalid"}
    assert configlib.normalize("lighthouse", {"categories": ["accessibility"]})[1] == {"categories": "invalid"}
    assert configlib.normalize("lighthouse", {"budgets": {"performance": 120}})[1] == {"budgets": "range"}
    assert configlib.normalize("lighthouse", {"budgets": {"foo": 1}})[1] == {"budgets": "invalid"}
    entry, err = configlib.normalize("lighthouse", {"budgets": '{"lcp_ms": 2500, "seo": null}', "categories": "performance, seo"})
    assert not err and entry["budgets"] == {"lcp_ms": 2500, "seo": None} and entry["categories"] == ["performance", "seo"]
    for kind in configlib.PAGES_DEFAULT:
        assert configlib.normalize(kind, {"max_pages": "5"})[0]["max_pages"] == 5 and configlib.normalize(kind, {})[0]["max_pages"] is None
        for bad in (0, 501, "x"):
            assert configlib.normalize(kind, {"max_pages": bad})[1] == {"max_pages": "range"}
        assert [configlib.page_count(kind, e, 20) for e in ({}, None, {"max_pages": 3})] == [configlib.PAGES_DEFAULT[kind]] * 2 + [3]
        assert configlib.page_count(kind, {}, 1) == 1
        assert configlib.normalize(kind, {"max_depth": 6})[1] == configlib.normalize(kind, {"max_depth": "x"})[1] == {"max_depth": "range"}
        entry = configlib.normalize(kind, {"max_pages": 200, "max_depth": "2"})[0]
        assert configlib.page_params(kind, entry, 200, ["/old/*"]) == {"max_urls": 200, "max_depth": 2, "exclude": ["/old/*"]}
        assert configlib.page_params(kind, entry, 1, ["/old/*"]) == {"max_urls": 1} and configlib.page_params(kind, {"max_pages": 5}, 200, []) == {
            "max_urls": 5
        }
    refused(lambda: configlib.normalize("domain", {}), "bad_kind")
    refused(lambda: configlib.normalize("qa", []), "bad_payload")


def test_dims_and_shape():
    assert configlib.normalize_dims({"dimensions": None}) is None
    dims = configlib.normalize_dims({"dimensions": [{"param": "la ng!", "values": ["en", "en", " de "], "label": "L"}, {"param": "", "values": ["x"]}, "junk"]})
    assert dims == [{"param": "lang", "values": ["en", "de"], "label": "L"}]
    assert configlib.normalize_dims({"dimensions": []}) == []
    shaped = configlib.shape({"username": "u", "threads": 7}, True)
    assert shaped["has_password"] is True and shaped["threads"] == 7 and shaped["target_path"] == "/"
    assert "password" not in shaped


def test_labels_and_cred_errors():
    assert configlib.valid_label("admin-1_x") and not configlib.valid_label("a b") and not configlib.valid_label("")
    assert configlib.valid_target("") and configlib.valid_target("t-1") and not configlib.valid_target("../x")
    assert configlib.cred_errors("a", "", "") == {"username": "required"}
    assert configlib.cred_errors("a", "u", "joomla") == {"target_app": "invalid"}
    assert configlib.cred_errors("a", "u", "joomla", login_apps=None) == {}
    assert configlib.cred_errors("a b", "u", "") == {"label": "invalid"}


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
