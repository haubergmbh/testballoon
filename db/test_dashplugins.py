#!/usr/bin/env python3
"""Plugin loader: discovery, registry, fail-closed errors. Stdlib only."""

import os
import sys
import tempfile
import textwrap

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashplugins as dp  # noqa: E402

GOOD = """
PLUGIN = {"name": "%(name)s", "api": 1}
def register(api):
    api.cli("hello", lambda args: None)
    if api.service == "dashboard":
        api.route("GET", "/api/hello", lambda h, q: None)
    api.feature("hello")
    assert api.context.get("x") == 1
"""


def plugdir(plugins):
    base = tempfile.mkdtemp()
    for name, code in plugins.items():
        os.makedirs(os.path.join(base, name))
        with open(os.path.join(base, name, "__init__.py"), "w") as fh:
            fh.write(textwrap.dedent(code))
    return base


def refused(base, needle, service="dashboard", **kw):
    try:
        dp.load(service, base, context={"x": 1}, **kw)
    except dp.PluginError as exc:
        assert needle in str(exc), (needle, str(exc))
    else:
        raise AssertionError(f"expected PluginError: {needle}")


def test_missing_dir_is_os():
    r = dp.load("dashboard", "/nonexistent-plugins")
    assert r.edition == "os" and r.public() == {"edition": "os", "unlicensed": False, "features": [], "plugins": []}


def test_empty_dir_and_ignored_entries_are_os():
    base = plugdir({})
    os.makedirs(os.path.join(base, "_private"))
    os.makedirs(os.path.join(base, "nodunder"))  # no __init__.py
    open(os.path.join(base, "file.py"), "w").close()
    assert dp.load("dashboard", base).edition == "os"


def test_good_plugin():
    base = plugdir({"tb_hello": GOOD % {"name": "tb_hello"}})
    r = dp.load("dashboard", base, context={"x": 1})
    assert r.edition == "os" and r.plugins == ["tb_hello"]  # a plugin alone does not make it Enterprise
    assert set(r.cli) == {"hello"} and set(r.routes) == {"/api/hello"} and r.features == ["hello"]
    r = dp.load("ingest", base, context={"x": 1})
    assert r.routes == {} and set(r.cli) == {"hello"}


def test_env_default_dir():
    base = plugdir({"tb_hello": GOOD % {"name": "tb_hello"}})
    os.environ["DASH_PLUGINS_DIR"] = base
    try:
        assert dp.load("ingest", context={"x": 1}).plugins == ["tb_hello"]
    finally:
        del os.environ["DASH_PLUGINS_DIR"]


def test_access_and_needs_v13():
    src = 'PLUGIN = {"name": "tb_a", "api": %s}\ndef register(api):\n    if api.service == \'dashboard\':\n        %s\n'
    reg = dp.load("dashboard", plugdir({"tb_a": src % (13, "api.access(lambda i: i)")}))
    assert reg.access(5) == 5
    reg.allowed = lambda plugin: False
    assert reg.access(5) is None
    reg = dp.load("dashboard", plugdir({"tb_a": src % (13, "api.route('GET', '/api/a', print, need='any')")}))
    assert reg.needs == {("GET", "/api/a"): "any"}
    refused(plugdir({"tb_a": src % (12, "api.access(print)")}), "needs api 13", service="dashboard")
    refused(plugdir({"tb_a": src % (12, "api.route('GET', '/api/a', print, need='any')")}), "needs api 13", service="dashboard")
    refused(plugdir({"tb_a": src % (13, "api.access(print); api.access(print)")}), "second access", service="dashboard")


def test_errors_stop_the_start():
    refused(plugdir({"tb_bad": "raise RuntimeError('boom')"}), "import failed")
    refused(plugdir({"tb_bad": 'PLUGIN = {"name": "other", "api": 1}\ndef register(api): pass'}), "PLUGIN name")
    refused(plugdir({"tb_bad": 'PLUGIN = {"name": "tb_bad", "api": 99}\ndef register(api): pass'}), "needs api 99")
    refused(plugdir({"tb_bad": 'PLUGIN = {"name": "tb_bad", "api": 1}'}), "register(api) missing")
    refused(plugdir({"tb_bad": 'PLUGIN = {"name": "tb_bad", "api": 1}\ndef register(api): 1/0'}), "register failed")
    refused(plugdir({"Bad-Name": "x = 1"}), "bad package name")
    refused(plugdir({"tb_a": GOOD % {"name": "tb_a"}, "tb_b": GOOD % {"name": "tb_b"}}), "already taken")
    refused(plugdir({"tb_hello": GOOD % {"name": "tb_hello"}}), "already taken", reserved_cli=("hello",))
    route = 'PLUGIN = {"name": "tb_r", "api": 1}\ndef register(api): api.route("GET", "/%s", lambda h, q: 0)'
    refused(plugdir({"tb_r": route % "api/x"}), "dashboard-only", service="ingest")
    refused(plugdir({"tb_r": route % "notapi"}), "bad route")
    put = 'PLUGIN = {"name": "tb_r", "api": 1}\ndef register(api): api.route("PUT", "/api/x", lambda h, q: 0)'
    refused(plugdir({"tb_r": put}), "bad route")
    refused(plugdir({"tb_r": route % "api/x"}), "already taken", reserved_routes=("/api/x",))
    post = 'PLUGIN = {"name": "tb_r", "api": 1}\ndef register(api): api.route("POST", "/api/x", lambda h, b: 0)'
    refused(plugdir({"tb_r": post}), "already taken", reserved_routes=("/api/x",))


def test_post_route_is_separate_from_get():
    both = (
        'PLUGIN = {"name": "tb_r", "api": 1}\ndef register(api):\n'
        '    api.route("GET", "/api/x", lambda h, q: 0)\n    api.route("POST", "/api/x", lambda h, b: 1)'
    )
    r = dp.load("dashboard", plugdir({"tb_r": both}))
    assert set(r.routes) == {"/api/x"} and set(r.post_routes) == {"/api/x"}
    assert r.post_routes["/api/x"](None, {}) == 1


def test_v2_example_plugin():
    base = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "plugins")
    r = dp.load("dashboard", base)
    assert r.migrations == [("tb_example", os.path.join(base, "tb_example", "migrations"))]
    assert r.tables == {"tb_example": [{"name": "tb_example_note", "order": "id", "secret": "token"}]}
    assert r.public()["plugins"] == [{"name": "tb_example", "module": "/plugins/tb_example/index.js", "pages": ["/example"]}]
    r = dp.load("ingest", base)
    assert r.migrations and r.tables and not r.ui and not r.pages


def test_v2_errors_stop_the_start():
    def plug(call, api=2, ui=True, extra=""):
        base = plugdir({"tb_r": f'PLUGIN = {{"name": "tb_r", "api": {api}}}\ndef register(api):\n    {call}\n{extra}'})
        if ui:
            os.makedirs(os.path.join(base, "tb_r", "ui"))
            open(os.path.join(base, "tb_r", "ui", "index.js"), "w").close()
        return base

    refused(plug("pass", api=1), "need api 2")
    refused(plug('api.table("tb_r_x")', api=1, ui=False), "needs api 2")
    refused(plug('api.table("qa_runs")'), "bad table")
    refused(plug('api.table("tb_r_x", order="id; DROP")'), "bad table")
    refused(plug('api.table("tb_r_x"); api.table("tb_r_x")'), "declared twice")
    refused(plug('api.page("/x")', ui=False), "page without ui")
    refused(plug('api.page("/x"); api.page("/x")'), "already taken")
    for bad in ("x", "/X", "/a/../b", "/a//b"):
        refused(plug(f'api.page("{bad}")'), "bad page")
    refused(plug('api.page("/login")'), "bad page", is_page=lambda path: path != "/login")


def test_v3_jobs_public_routes_and_logins():
    base = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "plugins")
    r = dp.load("dashboard", base)
    assert [(j["name"], j["every_s"]) for j in r.jobs] == [("tb_example.note", 15)]
    assert set(r.public_routes) == {("GET", "/api/public/example/ping"), ("POST", "/api/public/example/echo")}
    assert r.login_providers[0]("ok.example.com", "student") == "token-student"
    assert dp.load("ingest", base).jobs == []

    def plug(body, api=3):
        code = 'PLUGIN = {"name": "tb_r", "api": %d}\ndef register(api):\n    f = lambda *a: None\n    %s\n' % (api, body)
        return plugdir({"tb_r": code})

    refused(plug('api.job("x", 60, f)', api=2), "needs api 3")
    refused(plug('api.job("x", 60, f)'), "dashboard-only", service="ingest")
    refused(plug('api.job("x", 5, f)'), "bad job")
    refused(plug('api.job("x", 60, f); api.job("x", 60, f)'), "declared twice")
    refused(plug('api.public_route("GET", "/api/x", f)'), "bad public route")
    refused(plug('api.public_route("PUT", "/api/public/x", f)'), "bad public route")
    refused(plug('api.public_route("GET", "/api/public/x", f); api.public_route("GET", "/api/public/x", f)'), "already taken")
    refused(plug('api.route("GET", "/api/public/x", f)'), "bad route")  # the session route table never serves these
    refused(plug("api.login_provider(None)"), "bad login provider")
    refused(plug("api.area_provider(None)"), "bad area provider")
    refused(plug("api.area_provider(f)", api=2), "needs api 3")


def test_v27_log_sinks_and_ingest_routes():
    def plug(body, api=27):
        code = 'PLUGIN = {"name": "tb_a", "api": %d}\ndef register(api):\n    f = lambda data: (201, data)\n    %s\n' % (api, body)
        return plugdir({"tb_a": code})

    assert len(dp.load("dashboard", plug("api.log_sink(f)")).log_sinks) == 1
    assert dp.load("ingest", plug('api.ingest_route("/mine", f)')).ingest_routes["/mine"]({}) == (201, {})
    refused(plug("api.log_sink(f)", api=26), "needs api 27")
    refused(plug("api.log_sink(None)"), "log sink")
    refused(plug('api.ingest_route("/mine", f)'), "ingest-only")
    for bad in ('"/ingest", f', '"mine", f', '"/mine", None'):
        refused(plug("api.ingest_route(%s)" % bad), "bad ingest route", service="ingest")
    refused(plug('api.ingest_route("/mine", f); api.ingest_route("/mine", f)'), "already taken", service="ingest")


def test_v7_limits():
    def plug(body, api=7):
        return plugdir({"tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\ndef register(api):\n    %s\n' % (api, body)})

    assert dp.load("dashboard", plugdir({})).limit("domains") == 1
    # Another plugin raises nothing, not even in an Enterprise edition.
    r = dp.load("dashboard", plug('api.feature("alpha"); api.limit("parallel_runs", 3)'))
    assert r.limit("parallel_runs") == 3 and r.limit("domains") == 1
    assert dp.load("dashboard", plug('api.feature("a"); api.limit("domains", None)')).limit("domains") is None
    # The limit goes with the feature of its plugin, whatever else is licensed.
    r.features.append("beta")
    for granted, limit in (({"alpha"}, 3), ({"beta"}, 1), (set(), 1), (None, 3)):
        r.license_provider = lambda granted=granted: granted
        assert r.limit("parallel_runs") == limit, granted
    refused(plug('api.limit("domains", None)', api=6), "needs api 7")
    refused(plug('api.limit("domains", None)'), "dashboard-only", service="ingest")
    for bad in ('"users", 3', '"domains", 0', '"domains", "3"', '"domains", True'):
        refused(plug(f"api.limit({bad})"), "bad limit")
    refused(plug('api.limit("domains", 2)'), "needs a feature first")
    refused(plug('api.feature("a"); api.limit("domains", 2); api.limit("domains", 3)'), "already taken")


def test_v10_control_engine_and_helpers():
    def plug(body, api=10):
        return plugdir(
            {
                "tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\nclass C:\n    def accepts(self, s): return True\n'
                "class E:\n    connected = zones = start_load = poll = lambda self, *a: 7\n"
                'def register(api):\n    api.feature("a")\n    %s\n' % (api, body)
            }
        )

    r = dp.load("dashboard", plug("api.control(C()); api.engine(E()); api.provide('helper', 5)"))
    assert r.edition == "enterprise"  # managed from outside
    assert r.control.accepts(None) and r.engine().poll() == 7 and r.has_engine and r.context["helper"] == 5
    r.license_provider = lambda: set()
    assert r.engine() is None and r.has_engine and r.control  # a managed dashboard stays reachable without a license
    empty = dp.load("dashboard", plugdir({}))
    assert empty.control is None and empty.engine() is None and not empty.has_engine
    for body, why in (
        ("api.control(C()); api.control(C())", "bad or second control"),
        ("api.control(object())", "bad or second control"),
        ("api.engine(E()); api.engine(E())", "bad or second engine"),
        ("api.engine(C())", "bad or second engine"),
        ("api.provide('x', 1); api.provide('x', 2)", "bad helper"),
        ("api.provide('A b', 1)", "bad helper"),
    ):
        refused(plug(body), why)
    for body in ("api.control(C())", "api.engine(E())", "api.provide('x', 1)"):
        refused(plug(body, api=9), "needs api 10")
        refused(plug(body), "dashboard-only", service="ingest")


def test_v11_monitor_kinds_and_notices():
    def plug(body, api=11):
        return plugdir(
            {
                "tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\nclass K:\n    min_interval_s = 300\n'
                "    clean = prepare = ask = wait = lambda self, *a: 7\n"
                'def register(api):\n    api.feature("a")\n    %s\n' % (api, body)
            }
        )

    r = dp.load("dashboard", plug("api.monitor_kind('login', K()); api.notice_source(lambda: {'clear'})"))
    assert r.monitor_kinds()["login"].min_interval_s == 300 and [s() for s in r.notice_sources] == [{"clear"}]
    r.license_provider = lambda: set()
    assert r.monitor_kinds() == {} and r.notice_sources == []
    for body, why in (
        ("api.monitor_kind('x', K()); api.monitor_kind('x', K())", "bad monitor kind"),
        ("api.monitor_kind('self', K())", "bad monitor kind"),
        ("api.monitor_kind('x', object())", "bad monitor kind"),
        ("api.notice_source(5)", "bad notice source"),
    ):
        refused(plug(body), why)
    for body in ("api.monitor_kind('x', K())", "api.notice_source(set)"):
        refused(plug(body, api=10), "needs api 11")
        refused(plug(body), "dashboard-only", service="ingest")


def test_v17_runner_kinds():
    def plug(body, api=17):
        return plugdir(
            {
                "tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\nclass K:\n    area = ticket = "security"\n    timeout_s = 60\n'
                '    label = {"de": "x", "en": "x"}\n    params = lambda self, body: {}\n'
                'class Bad(K):\n    label = {"de": "x"}\n'
                'def register(api):\n    api.feature("a")\n    %s\n' % (api, body)
            }
        )

    r = dp.load("dashboard", plug("api.runner_kind('extra', K())"))
    assert r.runner_kinds()["extra"].timeout_s == 60
    r.license_provider = lambda: set()
    assert r.runner_kinds() == {} and list(r.runner_kinds(licensed=False)) == ["extra"]
    for body in (
        "api.runner_kind('x', K()); api.runner_kind('x', K())",
        "api.runner_kind('security', K())",
        "api.runner_kind('x', object())",
        "api.runner_kind('x', Bad())",
    ):
        refused(plug(body), "bad runner kind")
    refused(plug("api.runner_kind('x', K())", api=16), "needs api 17")
    refused(plug("api.runner_kind('x', K())"), "dashboard-only", service="ingest")


def test_v12_pairing_features():
    def plug(body, api=12):
        return plugdir({"tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\ndef register(api):\n    api.feature("a")\n    %s\n' % (api, body)})

    r = dp.load("dashboard", plug("api.pairing_feature('x'); api.pairing_feature('y', lambda h, on: 'no' if on else '')"))
    assert r.pairing_features == ["x", "y"] and [c(None, True) for c in r.pairing_consents] == ["no"]
    r.license_provider = lambda: set()
    assert r.pairing_features == [] and r.pairing_consents == []
    for body in ("api.pairing_feature('versions')", "api.pairing_feature('x', 5)", "api.pairing_feature('x'); api.pairing_feature('x')"):
        refused(plug(body), "bad pairing feature")
    refused(plug("api.pairing_feature('x')", api=11), "needs api 12")
    refused(plug("api.pairing_feature('x')"), "dashboard-only", service="ingest")


def test_v16_pairing_settings():
    def plug(body, api=16):
        return plugdir({"tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\ndef register(api):\n    api.feature("a")\n    %s\n' % (api, body)})

    r = dp.load("dashboard", plug("api.pairing_setting('hours', (0, 24)); api.pairing_setting('on', (False, True))"))
    assert r.pairing_settings == {"hours": (0, 24), "on": (False, True)}
    r.license_provider = lambda: set()
    assert r.pairing_settings == {}
    for body in (
        "api.pairing_setting('versions', (0, 1))",
        "api.pairing_setting('x', (1,))",
        "api.pairing_setting('x', ('a', 'b'))",
        "api.pairing_setting('x', None)",
        "api.pairing_setting('x', (0, 1)); api.pairing_setting('x', (0, 1))",
    ):
        refused(plug(body), "bad pairing setting")
    refused(plug("api.pairing_setting('x', (0, 1))", api=15), "needs api 16")
    refused(plug("api.pairing_setting('x', (0, 1))"), "dashboard-only", service="ingest")


def test_v8_monitor_limits():
    def plug(body, api=8):
        return plugdir({"tb_a": 'PLUGIN = {"name": "tb_a", "api": %d}\ndef register(api):\n    api.feature("a")\n    %s\n' % (api, body)})

    r = dp.load("dashboard", plug('api.limit("monitor_checks", None); api.limit("monitor_raw_days", 30); api.limit("monitor_interval_s", 60)'))
    assert (r.limit("monitor_checks"), r.limit("monitor_raw_days"), r.limit("monitor_interval_s"), r.limit("monitor_day_days")) == (None, 30, 60, 30)
    r.license_provider = lambda: set()
    # Without a license the open source limits apply, but stored values are kept as long as before.
    assert (r.limit("monitor_checks"), r.limit("monitor_interval_s"), r.limit("monitor_raw_days")) == (3, 300, 7)
    assert r.limit("monitor_raw_days", False) == 30
    refused(plug('api.limit("monitor_checks", 9)', api=7), "needs api 8")
    refused(plug('api.limit("monitor_raw_days", None)'), "bad limit")


def test_v5_license():
    """Without a usable feature everything the plugin registered stays off; export and plugins without a feature stay on."""
    base = plugdir(
        {
            "tb_a": """
        PLUGIN = {"name": "tb_a", "api": 3}
        def register(api):
            api.feature("alpha")
            if api.service != "dashboard":
                return
            api.route("GET", "/api/a", lambda h, q: h._send(200, "a"))
            api.route("POST", "/api/a", lambda h, b: h._send(200, "a"))
            api.public_route("GET", "/api/public/a", lambda h, q: h._send(200, "a"))
            api.job("a", 60, lambda: "ran")
            api.login_provider(lambda domain, role: "token")
            api.area_provider(lambda domain: {"areas": []})
        """,
            "tb_export": """
        PLUGIN = {"name": "tb_export", "api": 1}
        def register(api):
            api.feature("export")
        """,
            "tb_license": """
        PLUGIN = {"name": "tb_license", "api": 5}
        STATE = {"granted": None}
        def register(api):
            if api.service != "dashboard":
                return
            api.route("GET", "/api/license", lambda h, q: h._send(200, "l"))
            def granted():
                if STATE["granted"] == "broken":
                    raise ValueError
                return STATE["granted"]
            api.license_provider(granted)
        """,
        }
    )
    for name in ("tb_a", "tb_license"):
        os.makedirs(os.path.join(base, name, "ui"))
        open(os.path.join(base, name, "ui", "index.js"), "w").close()
    r = dp.load("dashboard", base)
    state = sys.modules["dashplugin_tb_license"].STATE

    class H:
        def _send(self, code, body):
            self.sent = (code, body)

    def answer(fn, *args):
        h = H()
        fn(h, *args)
        return h.sent

    def off(granted):
        state["granted"] = granted
        assert r.edition == "os" and r.unlicensed and r.public()["features"] == ["export"], granted
        assert [p["name"] for p in r.public()["plugins"]] == ["tb_license"]
        for fn in (r.routes["/api/a"], r.post_routes["/api/a"], r.public_routes[("GET", "/api/public/a")]):
            assert answer(fn, {}) == (403, '{"error": "license_required"}')
        assert r.jobs[0]["fn"]() is None and r.login_providers[0]("d", "x") is None
        assert answer(r.routes["/api/license"], {}) == (200, "l")

    def on(granted):
        state["granted"] = granted
        assert r.edition == "enterprise" and not r.unlicensed and r.public()["features"] == ["alpha", "export"]
        assert answer(r.routes["/api/a"], {}) == (200, "a") and r.jobs[0]["fn"]() == "ran"
        assert r.login_providers[0]("d", "x") == "token"

    on(None)
    off(set())
    on({"alpha", "unknown"})
    off({"other"})
    off("broken")
    assert dp.load("ingest", base).public()["features"] == ["alpha", "export"]

    def plug(body, api=5):
        code = 'PLUGIN = {"name": "tb_l", "api": %d}\ndef register(api):\n    f = lambda: None\n    %s\n' % (api, body)
        return plugdir({"tb_l": code})

    refused(plug("api.license_provider(f)", api=4), "needs api 5")
    refused(plug("api.license_provider(f)"), "dashboard-only", service="ingest")
    refused(plug("api.license_provider(None)"), "bad or second")
    refused(plug("api.license_provider(f); api.license_provider(f)"), "bad or second")


def test_files_v14():
    def plug(body, api=14):
        return plugdir({"tb_f": 'PLUGIN = {"name": "tb_f", "api": %d}\ndef register(api):\n    f = lambda *a: a\n    %s\n' % (api, body)})

    assert dp.load("dashboard", plugdir({})).files is None
    r = dp.load("dashboard", plug("api.feature('s3'); api.files(f, f)"))
    r.license_provider = lambda: set()
    assert r.files[0]("traces", "a") == ("traces", "a")  # readable without a license
    refused(plug("api.files(f, f)", api=13), "needs api 14", service="dashboard")
    refused(plug("api.files(f, f)"), "dashboard-only", service="ingest")
    refused(plug("api.files(f, None)"), "bad or second")
    refused(plug("api.files(f, f); api.files(f, f)"), "bad or second")


def test_run_data_v22():
    def plug(body, api=22):
        return plugdir({"tb_d": 'PLUGIN = {"name": "tb_d", "api": %d}\ndef register(api):\n    f = lambda *a: a\n    %s\n' % (api, body)})

    assert dp.load("dashboard", plugdir({})).run_data == []
    r = dp.load("dashboard", plug("api.feature('x'); api.run_data(f, f); api.run_data(f)"))
    r.license_provider = lambda: set()
    assert [stays is None for _, stays in r.run_data] == [False, True]  # deleted without a license too
    assert r.run_data[0][0](1, 2) == (1, 2)
    refused(plug("api.run_data(f)", api=21), "needs api 22", service="dashboard")
    refused(plug("api.run_data(f)"), "dashboard-only", service="ingest")
    refused(plug("api.run_data(None)"), "bad run_data")
    refused(plug("api.run_data(f, 1)"), "bad run_data")


def test_sign_in_option_v15():
    def plug(body, api=15):
        return plugdir({"tb_s": 'PLUGIN = {"name": "tb_s", "api": %d}\ndef register(api):\n    f = lambda: 1\n    %s\n' % (api, body)})

    assert dp.load("dashboard", plugdir({})).sign_in_option is None
    r = dp.load("dashboard", plug("api.feature('sso'); api.sign_in_option(f)"))
    assert r.sign_in_option() == 1
    r.license_provider = lambda: set()
    assert r.sign_in_option() is None  # no button without a license
    refused(plug("api.sign_in_option(f)", api=14), "needs api 15", service="dashboard")
    refused(plug("api.sign_in_option(f)"), "dashboard-only", service="ingest")
    refused(plug("api.sign_in_option(1)"), "bad or second")
    refused(plug("api.sign_in_option(f); api.sign_in_option(f)"), "bad or second")


def test_ai_prompts():
    def plug(body, api=6):
        code = (
            'PLUGIN = {"name": "tb_p", "api": %d}\ndef register(api):\n    from dashplugins import AI_AREAS\n'
            '    t = {a: {"de": a + " de", "en": a + " en"} for a in AI_AREAS}\n    %s\n' % (api, body)
        )
        return plugdir({"tb_p": code})

    assert dp.load("dashboard", plugdir({})).ai_template("qa", "de") == ""
    r = dp.load("dashboard", plug("api.feature('ai_prompts'); api.ai_prompts(t)"))
    assert r.ai_template("security", "de") == "security de"
    r.license_provider = lambda: set()
    assert r.ai_template("security", "de") == ""  # locked like the plugin
    refused(plug("api.ai_prompts(t)", api=5), "need api 6")
    refused(plug("api.ai_prompts(t)"), "dashboard-only", service="ingest")
    refused(plug("api.ai_prompts({'qa': t['qa']})"), "bad or second")
    refused(plug("api.ai_prompts(t); api.ai_prompts(t)"), "bad or second")


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
    print(f"OK ({n} tests)")
