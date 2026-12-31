"""Every built-in template is listed, valid and carries no real credentials."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import speclib  # noqa: E402
import spectemplates  # noqa: E402


def test_six_valid_templates():
    tpl = spectemplates.list_templates("de")
    assert [t["id"] for t in tpl] == ["reachable", "navigation", "links", "form", "search", "login"], tpl
    for t in tpl:
        assert t["name"] and t["description"], t["id"]
        assert speclib.validate(t["spec"]) == "", t["id"]


def test_language_fallback_and_lookup():
    assert spectemplates.get("login", "en")["name"] == "Login"
    assert spectemplates.get("reachable", "fr")["name"] == "Page is reachable"
    assert spectemplates.get("nope") is None


def test_login_uses_placeholders_only():
    spec = spectemplates.get("login")["spec"]
    assert "'{{username}}'" in spec and "'{{password}}'" in spec


if __name__ == "__main__":
    for name in ("test_six_valid_templates", "test_language_fallback_and_lookup", "test_login_uses_placeholders_only"):
        globals()[name]()
        print("ok", name)
