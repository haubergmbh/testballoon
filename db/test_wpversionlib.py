#!/usr/bin/env python3
"""wpversionlib without a database: reports, answers of WordPress.org, rating."""

import io
import os
import sys
import urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import versionlib as vl  # noqa: E402
import wpversionlib as wp  # noqa: E402

NOW = 1_800_000_000
CORE = {"version": "6.7.1", "release": "", "branch": "6.7", "php": "8.1"}
RELEASES = {"6.6.9": "outdated", "6.7": "insecure", "6.7.1": "insecure", "6.7.10": "outdated", "6.7.9": "insecure", "7.2": "outdated", "7.2.1": "latest"}


def test_compare():
    rising = ["1.0-dev", "1.0-alpha", "1.0-beta1", "1.0b2", "1.0-RC1", "1.0", "1.0.0", "1.0.1", "1.2", "1.10"]
    for i, a in enumerate(rising):
        for j, b in enumerate(rising):
            assert wp.compare(a, b) == (i > j) - (i < j), (a, b)
    assert (
        wp.compare("5.0.0-rc.1", "5.0.0") == -1
        and wp.compare("2026.1", "2025.12") == 1
        and wp.compare("1_0", "1.0") == 0
        and wp.compare("1.0-pl1", "1.0.1") == 1
    )


def test_clean():
    assert wp.clean({"core": None, "plugins": []}) == (None, [])
    core, plugins = wp.clean(
        {
            "core": {"version": "6.7.1", "php": "8.1", "x": 1},
            "plugins": [
                {"type": "theme", "component": "acme", "name": "Acme\n theme", "version": "1.0"},
                {"type": "plugin", "component": "acme", "version": "2.0"},
                {"type": "plugin", "component": "own", "name": "Own", "version": "1", "external": True},
                {"type": "x", "component": "a", "version": "1"},
                {"type": "plugin", "component": "../a", "version": "1"},
                {"type": "plugin", "component": "a", "version": ""},
                {"type": ["plugin"], "component": "b", "version": "1"},
                5,
            ],
        }
    )
    assert core == CORE and [p["component"] for p in plugins] == ["plugin/acme", "plugin/own", "theme/acme"]
    assert plugins[0]["name"] == "acme" and plugins[1]["external"] and plugins[2]["name"] == "Acme  theme"
    assert wp.clean({"core": {"version": "7.3-alpha-60000", "php": "x"}, "plugins": []})[0] == {
        "version": "7.3-alpha-60000",
        "release": "",
        "branch": "7.3",
        "php": "",
    }
    for bad in (
        {},
        {"core": {"version": "6"}},
        {"core": {"version": 6.7}, "plugins": []},
        {"core": {"version": "6 7"}, "plugins": []},
        {"core": CORE, "plugins": [{}] * 501},
        {"core": None, "plugins": [{}]},
    ):
        try:
            wp.clean(bad)
        except vl.Refused:
            continue
        raise AssertionError(bad)


def test_look_up():
    asked = []

    def ask(name, params):
        asked.append((name, params))
        if name == wp.CORE:
            return RELEASES
        return {
            "new": {"version": "2.0", "requires": "6.0", "requires_php": "7.4"},
            "wp7": {"version": "3.0", "requires": "7.0"},
            "php84": {"version": "3.0", "requires": False, "requires_php": "8.4"},
        }.get(params["slug"])

    plugins = [{"component": c} for c in ("plugin/new", "plugin/wp7", "plugin/php84", "theme/own")] + [{"component": "plugin/paid", "external": True}]
    found = wp.look_up(CORE, plugins, ask)
    assert found == {
        "core": [{"version": "6.7.10", "release": ""}, {"version": "7.2.1", "release": ""}],
        "insecure": True,
        "plugins": {"plugin/new": {"version": "2.0", "release": ""}, "plugin/wp7": {}, "plugin/php84": {}, "theme/own": None, "plugin/paid": None},
    }
    assert asked[0] == (wp.CORE, {}) and asked[1] == ("plugins/info/1.2/", {"action": "plugin_information", "slug": "new"})
    assert asked[4] == ("themes/info/1.2/", {"action": "theme_information", "slug": "own"}) and "paid" not in str(asked)
    for down in (lambda *_: None, lambda *_: {}, lambda *_: {"6.7": "odd"}):
        try:
            wp.look_up(CORE, [], down)
        except ValueError:
            continue
        raise AssertionError("a service that is down was taken for an answer")


def test_rate():
    def core(version, *offers, insecure=False):
        return wp.rate_core(
            {"version": version, "branch": wp._branch(version)}, {"core": [{"version": v, "release": ""} for v in offers], "insecure": insecure}
        )

    assert core("7.2.1", "7.2.1") == ("ok", []) == core("7.3-beta1", "7.2.1")
    assert core("6.7.10", "6.7.10", "7.2.1") == ("warn", [{"version": "7.2.1", "release": "", "kind": "branch"}])
    state, updates = core("6.7.1", "6.7.10", "7.2.1")
    assert state == "down" and [(u["version"], u["kind"]) for u in updates] == [("6.7.10", "fix"), ("7.2.1", "branch")]
    assert core("6.7.10", "6.7.10", "7.2.1", insecure=True)[0] == "down"  # nobody maintains this branch any more
    row = {
        "domain": "a.example",
        "app": "wordpress",
        "core": {**CORE, "version": "7.2.1", "branch": "7.2"},
        "reported": NOW - 100,
        "checked": NOW - 50,
        "tried": NOW - 50,
        "plugins": [
            {"component": "plugin/a", "name": "A", "version": "1.9", "release": ""},
            {"component": "theme/b", "name": "B", "version": "1", "release": ""},
        ],
        "found": {
            "core": [{"version": "7.2.1", "release": ""}],
            "insecure": False,
            "plugins": {"plugin/a": {"version": "1.10", "release": ""}, "theme/b": None},
        },
    }
    site = vl.rate(row, NOW)
    assert (site["app"], site["state"], site["core"]["state"]) == ("wordpress", "warn", "ok")
    assert [(p["state"], p["why"], p["url"]) for p in site["plugins"]] == [("warn", "", "https://wordpress.org/plugins/a/"), ("unknown", "unlisted", "")]


def test_fetch():
    seen, answer = [], None

    def read(url, hosts):
        seen.append(url)
        if type(answer) is int:
            raise urllib.error.HTTPError(url, answer, "", {}, io.BytesIO())
        return answer

    def failed(*args):
        try:
            wp.fetch(*args)
        except (OSError, ValueError):
            return True
        return False

    before, vl.read_json = vl.read_json, read
    try:
        answer = {"version": "1"}
        assert wp.fetch("plugins/info/1.2/", {"slug": "a"}) == answer and seen[0] == "https://api.wordpress.org/plugins/info/1.2/?slug=a"
        assert wp.fetch(wp.CORE, {}) == answer and seen[1] == "https://api.wordpress.org/core/stable-check/1.0/"
        for answer in (404, {"error": "Plugin not found."}, False):
            assert wp.fetch("x", {"slug": "a"}) is None and failed(wp.CORE, {}), answer
        for answer in (503, None, [], "x"):
            assert failed("x", {"slug": "a"}), answer
    finally:
        vl.read_json = before


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
    print(f"OK ({len(tests)} tests)")
