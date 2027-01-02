"""Plugin loader for the dashboard and ingest services (contracts v1 to v29).

OS = the core alone; Enterprise = the same core plus plugin packages in DASH_PLUGINS_DIR (default /app/plugins).
Each plugin is a Python package with

    PLUGIN = {"name": "tb_example", "api": 1}
    def register(api): ...

`api` offers: service ("dashboard" | "ingest"), context (dict of core helpers the service hands over), cli(name, fn),
route("GET", path, fn) (dashboard only, fn(handler, query); also WebSocket upgrades via handler.ws_tunnel),
route("POST", path, fn) (dashboard only, fn(handler, body); the core has checked session and CSRF
header, the plugin checks roles), feature(name).

Contract v2 ("api": 2) adds own tables (<plugin>/migrations/NNNN_name.sql, see dbmigrate), table(name)
to include one in the Enterprise export, and an own UI: <plugin>/ui/index.js plus page(path) per page.

Contract v3 ("api": 3, dashboard only) adds work without a session: job(name, every_s, fn),
public_route(method, path, fn) below /api/public/ and login_provider(fn). area_provider(fn) is deprecated since v7.

Contract v4 is withdrawn: its only call, account_part, went with v27.

Contract v5 ("api": 5, dashboard only) adds license_provider(fn): it names the features that may be used.
Everything a plugin with locked features registered stays off; the ingest never locks, so data keeps arriving.

Contract v6 ("api": 6.3, dashboard only) adds ai_prompts(templates): the default AI instructions per section,
and the context helper ai_answer: ask the user's AI provider without seeing the key.

Contract v7 ("api": 7.2, dashboard only) adds limit(name, value): it raises one limit of the open source
edition. Each limit needs its own plugin; that some other plugin is loaded changes nothing.

Contract v8 ("api": 8.2, dashboard only) adds the limits of the website monitoring (monitor_*).

Contract v9 is withdrawn: its only call, address and token of the runner engine, became engine(obj) in v10.

Contract v10 ("api": 10.3, dashboard only) adds control(obj): it replaces methods of the core's Control class,
which holds the usual behaviour (sign-in, runs, targets, settings), for a dashboard that is managed from outside. engine(obj): the runner
engine for load tests from several zones. provide(name, value): a helper in the context for the other plugins, which read
it when they need it, not in register().

Contract v11 ("api": 11.4, dashboard only) adds monitor_kind(name, obj): checks of the website monitoring that do
more than open a page (KIND_METHODS), and notice_source(fn): fn() returns the events to mail since its last call. The context
helper notice_mailer (provide) replaces the SMTP server: {"ready": fn, "send": fn}.

Contract v12 ("api": 12.5, dashboard only) moves the pairing with a Moodle into the core (context helpers pairings,
site_versions). pairing_feature(name, consent): the plugin offers a paired Moodle one more function; consent(handler, on) asks
whoever has to agree and returns '' or a user-safe reason. Since the WordPress plugin a pairing and the entry of
site_versions name their system in "app": moodle or wordpress.

Contract v13 ("api": 13.1, dashboard only) adds access(fn): fn(account_id) returns {"admin": bool, "areas": {area: "read" |
"execute"}} for an account beyond the first, or None = no access. Without such a plugin, or without its license, only the first account
exists for the core. route(..., need=…) names what an account without admin rights needs (accesslib.plugin_rules); without it the
address is for admins only.

Contract v14 ("api": 14.7, dashboard only) adds files(size, read): screenshots and traces that are no longer on the disk.
size(store, name) returns the number of bytes or None, read(store, name, start, end) these bytes (end excluded) or raises OSError;
store is "screenshots" or "traces", name the checked relative path. No license governs it: what was moved stays readable.

Contract v15 ("api": 15, dashboard only) adds sign_in_option(fn): fn() returns {"name", "path"} for one more button on the
sign-in page, or None. The plugin proves who it is on public routes and then calls the context helper local_sign_in; login_page shows
its fixed message, account_seen tells when an account last used the dashboard.

Contract v16 ("api": 16, dashboard only) adds pairing_setting(name, values): one more setting a paired website takes from
the dashboard; values are the allowed ones, the first is the default. The core now has the public address "trigger" itself; the
reasons beyond an update of Moodle or WordPress need the pairing feature "trigger" of a plugin. New limits: accounts, crawl_pages.
start_unattended takes roles (guest, student, trainer): the pages of a released area are opened once per role; a control plugin gets them
as a further argument. The helper login_endpoint(domain) (provide) names where the website takes the one-time logins.

Contract v17 ("api": 17, dashboard only) adds runner_kind(name, obj): a kind of run that a runner of its own takes from the
queue, started like the others with /api/run/start {"kind": name}. obj has RUNNER_KIND_FIELDS and params(body), which returns the
checked parameters or raises runnerq.JobError. One such run at a time; it does not use up a place of the usual runner.

Contract v18 ("api": 18.5, dashboard only): start_unattended takes crawl, {"max_urls", "cred"}: follow links from the given
pages, once per role or with the stored account cred, and takes roles for "accessibility" too; a control plugin gets crawl as a further
argument. With "shots": True in crawl one role or account sees the whole site, and every page it can open is photographed. The helper rights_endpoint(domain) (provide) names where the website tells an account whether it is an administrator.
Context helper: entered_pages(domain).

Contract v19 ("api": 19, dashboard only): a managed dashboard sends a runner kind to the engine with its own time limit. The
engine of the control plugin tells with takes(kind) whether it runs a kind. The start slots get domain, the website a run would test.

Contract v20 ("api": 20, dashboard only): further accounts in a managed dashboard. The control names with member_user() the
user outside they act for, '' = nobody allowed them. handler._control_userid() is the user to name there, handler._session_userid()
stays who is signed in. Context helpers: main_account(conn), connect_public(host, port) = an open HTTPS connection for an address a
user has entered, ConnectionError for anything but a public target.

Contract v21 ("api": 21.2, dashboard only): ai_answer(…, job) names what a request is about, e.g. "finding:12";
ui.ai.running(job) tells whether it still runs and ui.ai.Progress shows its steps. ai.instructions() marks the step "prompt". The slot
ai-result stands beside "Evaluate with AI" of the core instead of replacing it, ai-answer has no fresh, ai-overlay no onChanged and
compare-ai no busy any more.

Contract v22 ("api": 22.10, dashboard only) adds run_data(delete, stays=None): the plugin keeps something about runs.
delete(cur, run_uuids) removes it when runs are deleted for good, in the transaction of the core; an error keeps the runs. stays(cur,
run_uuids) returns how many files of them lie where the dashboard cannot delete them. No license governs it. A row of
/api/run/list may carry "fixed": True: that run is not stored here and so cannot be deleted. Context helper: deleted_runs(run_uuids).

Contract v23 ("api": 23.2, dashboard only): the start page of a section shows the last run and the list of runs, a result
has a page of its own. New slots of the browser side: start-options (tests of the one start dialog), export-actions (menu "Export" of a
result), report-actions (rows of the page "Reports"), pages-bar (list of pages of a domain and the start dialog with the page list, with the domain in view); ui.page takes addTest. section-bar stands only
on a result page, saved-tests on the page "Tests"; both are deprecated.

Contract v24 ("api": 24.6, dashboard only): crawl of start_unattended takes "max_depth", how many links away from the given
pages. Context helper: excluded_pages(domain), the paths no search for pages follows.

Contract v25 ("api": 25) adds the language packs: api.pack reads <plugin>/locales/<language>.json, pack.text(lang, key, **values)
and pack.all(key) = {language: text}. Texts per language that a plugin hands over need only "en". Which languages are installed says
the module langpack of the core (dashboard only): pick(*wanted), LANGS, about(lang, "english").

Contract v26 ("api": 26, pages only) adds ui.Help and ui.FieldLabel: the question mark with a help text next to a field.

Contract v27 ("api": 27): the core no longer knows how a dashboard is operated; whoever manages one from outside brings a control. New
CONTROL_METHODS: closed(handler, path) answers a request itself and returns True (e.g. during an upgrade; /api/public/ included),
end_cookies() names cookies that end with the session, edition() the edition for news and usage data, login_name() what the sign-in button
says. In the browser ui.managed and ui.controlOn (this account came through the control) replace ui.portal, ui.control takes hints. log_sink(fn): fn(record) gets every log
record of the dashboard. ingest_route(path, fn) (ingest only) adds an address behind INGEST_TOKEN, fn(data) returns (status, answer); provide
works there too. The context has no mode and no id of the dashboard any more.

Contract v28 ("api": 28, pages only): websites without a proof look the same everywhere. ui.useProof() returns { missing(site), open },
ui.SiteOption is an entry of a <select>, ui.UnprovenMark the mark beside a name and ui.ProofNote the reason with the way to the domains.
A page gets target.unproven, the domains without a proof.

Contract v29 ("api": 29, pages only): the general settings are one page with four groups. ui.slot("settings", Card, { group }) puts a card
into website, notices, reports or access; without a group it stands in access. A card names itself with sqa-card-title, sqa-card-hint (what
it is for) and sqa-card-state (what applies now).

Contract v30 ("api": 30, pages only) adds the slot result-cover above a result, made for the first page of a printed report: area, run, runs
(how many), single (one run, not a section), question, state, headline, reasons, parts, first ([{ state, title, todo, who }]), facts
([label, text]) and note, all in the language of the dashboard. ui.areaOf(name) is the value of data-area for a suite or a
section, ui.Scale draws a value between its limits.

Contract v31 ("api": 31, dashboard only): complete of ai_answer takes quick=True, for short answers that need little thinking.

Contract v32 ("api": 32, dashboard only): an account belongs to one website. context["cred_login"] takes (cur, label, domain) and answers
None for the account of another one; clean and prepare of a monitor_kind get the website as config["domain"], its Fields as domain.

Older plugins keep working. Any problem (import error, wrong api version, duplicate CLI/route, clash
with a core name) raises PluginError: the service must not start rather than silently fall back to OS.
The core never imports a plugin by name. Stdlib only, shared by dashboard + ingest.
"""

import importlib.util
import json
import os
import re
import sys

import langpack

API_VERSIONS = (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32)
ALWAYS_FREE = frozenset({"export"})  # the data stays exportable without a license
INGEST_PATHS = ("/health", "/ingest", "/screenshot", "/trace", "/live")
AI_AREAS = ("qa", "performance", "security", "accessibility", "lighthouse")
MIN_JOB_S = 15
RESERVED_RUNNER_KINDS = ("qa", "a11y", "accessibility", "lighthouse", "basecheck", "security", "loadtest", "performance", "suite", "set")
# What a control plugin may replace (class Control in dashboard/server.py), and what the core asks an engine.
CONTROL_METHODS = (
    "sign_in",
    "accepts",
    "login_url",
    "login_name",
    "logout_url",
    "member_user",
    "config",
    "post",
    "targets",
    "target_registry",
    "verified_domains",
    "domain_proof",
    "monitor_token",
    "runner_ready",
    "runner_state",
    "runner_start",
    "spec_start",
    "start_unattended",
    "unattended_allow",
    "closed",
    "end_cookies",
    "edition",
)
ENGINE_METHODS = ("connected", "zones", "start_load", "poll")
# clean(cur, config) -> config to store, raises monitorlib.MonitorError; prepare(cur, config) -> what ask needs, None = the check
# rests; ask(check, public_only, prepared) -> result of monitorprobe.measure, runs in a worker without the database;
# wait(reason, fails) -> least seconds until the next try after a failure. Plus min_interval_s.
KIND_METHODS = ("clean", "prepare", "ask", "wait")
# area: section whose rights apply; ticket: kind of its section and of the run ticket; timeout_s: longest run; label: {language: text} of its runner, "en" required.
RUNNER_KIND_FIELDS = {"area": str, "ticket": str, "timeout_s": int, "label": dict}
# The open source edition; accounts: stored logins, crawl_pages: pages one run finds by itself, checks or photographs; monitor_*: number of checks, shortest interval, days single and daily values are kept.
LIMITS = {
    "domains": 1,
    "parallel_runs": 1,
    "monitor_checks": 3,
    "monitor_interval_s": 300,
    "monitor_raw_days": 7,
    "monitor_day_days": 30,
    "accounts": 1,
    "crawl_pages": 50,
}
MAY_BE_OPEN = ("domains", "parallel_runs", "monitor_checks", "accounts")  # these may be raised to None = no limit
_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
_PUBLIC_RE = re.compile(r"^/api/public(?:/[a-z0-9][a-z0-9-]*){1,3}$")
_PAGE_RE = re.compile(r"^(?:/[a-z0-9][a-z0-9-]*){1,3}$")


class PluginError(Exception):
    """A plugin cannot be loaded; the message names the plugin and is safe to log."""


class Registry:
    """What the loaded plugins added. Edition is 'enterprise' as soon as one plugin is loaded."""

    def __init__(self, service, reserved_cli=(), reserved_routes=(), context=None, is_page=None):
        self.service = service
        self.context = dict(context or {})
        self.plugins = []
        self.cli = {}
        self.routes = {}
        self.post_routes = {}
        self.features = []
        self.migrations = []  # [(plugin, directory)]
        self.tables = {}  # plugin -> [{"name", "order", "secret"}]
        self.ui = {}  # plugin -> directory with index.js
        self.pages = {}  # path -> plugin
        self.jobs = []  # [{"name", "every_s", "fn"}]
        self.public_routes = {}  # (method, path) -> fn
        self.login_providers = []
        self.access = None  # fn(account_id) -> rights, None = no access
        self.files = None  # (size, read) for files that are not on the disk
        self.run_data = []  # [(delete, stays)] for what plugins keep about runs
        self.sign_in_option = None  # fn() -> {"name", "path"} or None
        self.needs = {}  # (method, path) -> what accesslib.plugin_rules understands
        self.limits = {}  # name -> (plugin, value), None = no limit
        self.ingest_routes = {}  # path -> fn
        self.log_sinks = []
        self._kinds = {}  # name -> (plugin, object)
        self._runner_kinds = {}  # name -> (plugin, object)
        self._notice_sources = []  # (plugin, fn)
        self._pairing = []  # (plugin, name, consent)
        self._pairing_settings = {}  # name -> (plugin, values)
        self.license_provider = None  # fn() -> None (everything) or the usable features
        self.control = None  # object that replaces methods of the core's Control
        self._engine = None  # (plugin, object)
        self.ai_templates = None  # (plugin, {area: {lang: text}})
        self.plugin_features = {}  # plugin -> set of features
        self._reserved_cli = set(reserved_cli)
        self._reserved_routes = set(reserved_routes)
        self._is_page = is_page or (lambda path: True)

    def usable(self):
        """The features that may be used now. A broken license check counts as no license."""
        if self.license_provider is None:
            return set(self.features)
        try:
            granted = self.license_provider()
            return set(self.features) if granted is None else set(self.features) & (set(granted) | ALWAYS_FREE)
        except Exception:  # noqa: BLE001
            return set(self.features) & ALWAYS_FREE

    def ai_template(self, area, lang):
        """The default AI instructions of a section, '' without a plugin that brings them."""
        if self.ai_templates is None or not self.allowed(self.ai_templates[0]):
            return ""
        texts = self.ai_templates[1][area]
        return texts.get(lang) or texts["en"]

    def allowed(self, plugin):
        """A plugin without a feature of its own is always allowed, else one usable feature is enough."""
        own = self.plugin_features.get(plugin)
        return self.license_provider is None or not own or bool(own & self.usable())

    def limit(self, name, licensed=True):
        """The limit that applies now, None = no limit. licensed=False: also without a license (how long data is kept)."""
        plugin, value = self.limits.get(name, (None, LIMITS[name]))
        return value if plugin is None or not licensed or self.allowed(plugin) else LIMITS[name]

    def monitor_kinds(self):
        """The kinds of checks that may be used now."""
        return {name: obj for name, (plugin, obj) in self._kinds.items() if self.allowed(plugin)}

    def runner_kinds(self, licensed=True):
        """The kinds of runs with a runner of their own. licensed=False: also those that may not start now, for old runs."""
        return {name: obj for name, (plugin, obj) in self._runner_kinds.items() if not licensed or self.allowed(plugin)}

    @property
    def notice_sources(self):
        return [fn for plugin, fn in self._notice_sources if self.allowed(plugin)]

    @property
    def pairing_features(self):
        """What a paired Moodle may use beyond the core."""
        return [name for plugin, name, _ in self._pairing if self.allowed(plugin)]

    @property
    def pairing_consents(self):
        return [consent for plugin, _, consent in self._pairing if consent and self.allowed(plugin)]

    @property
    def pairing_settings(self):
        """{name: allowed values} a paired website takes from here, beyond those of the core."""
        return {name: values for name, (plugin, values) in self._pairing_settings.items() if self.allowed(plugin)}

    @property
    def has_engine(self):
        """An engine plugin is loaded, with or without a license."""
        return self._engine is not None

    def engine(self):
        """The runner engine, None without a plugin or without its license."""
        return self._engine[1] if self._engine and self.allowed(self._engine[0]) else None

    @property
    def edition(self):
        """Any plugin may extend the open source edition. It is Enterprise with a license or where somebody else manages the dashboard."""
        managed = self.license_provider is not None or self.control is not None
        return "enterprise" if managed and (self.license_provider is None or self.usable() - ALWAYS_FREE) else "os"

    @property
    def unlicensed(self):
        """An Enterprise installation that runs with the open source functions, because no license is valid."""
        return self.license_provider is not None and not self.usable() - ALWAYS_FREE

    def public(self):
        return {
            "edition": self.edition,
            "unlicensed": self.unlicensed,
            "features": sorted(self.usable()),
            "plugins": [
                {"name": name, "module": f"/plugins/{name}/index.js", "pages": sorted(p for p, owner in self.pages.items() if owner == name)}
                for name in sorted(self.ui)
                if self.allowed(name)
            ],
        }


class _Api:
    """The object a plugin's register() receives; bound to one plugin for error messages."""

    def __init__(self, registry, plugin, version, folder):
        self._r = registry
        self._plugin = plugin
        self.version = version
        self.service = registry.service
        self.context = registry.context
        self.pack = langpack.plugin_pack(folder)

    def _fail(self, msg):
        raise PluginError(f"plugin {self._plugin}: {msg}")

    def _locked_route(self, fn):
        """The handler behind the license check; it answers before the plugin sees the request."""

        def call(handler, *args):
            if not self._r.allowed(self._plugin):
                handler._send(403, json.dumps({"error": "license_required"}))
                return None
            return fn(handler, *args)

        return call

    def _locked(self, fn):
        """A job or provider behind the license check: without a license it does nothing."""
        return lambda *args: fn(*args) if self._r.allowed(self._plugin) else None

    def license_provider(self, fn):
        """fn() returns the features that may be used, or None for all. Called often, so it must be cheap."""
        if self.version < 5:
            self._fail("license provider needs api 5")
        if self.service != "dashboard":
            self._fail("license provider is dashboard-only")
        if not callable(fn) or self._r.license_provider:
            self._fail("bad or second license provider")
        self._r.license_provider = fn

    def _v10(self, what):
        if self.version < 10:
            self._fail(f"{what} needs api 10")
        if self.service != "dashboard":
            self._fail(f"{what} is dashboard-only")

    def control(self, obj):
        """obj replaces the methods of CONTROL_METHODS it has. No license governs it: the dashboard must stay reachable."""
        self._v10("control")
        if self._r.control or not any(callable(getattr(obj, name, None)) for name in CONTROL_METHODS):
            self._fail("bad or second control")
        self._r.control = obj

    def engine(self, obj):
        """The runner engine, an object with ENGINE_METHODS. Off without a license."""
        self._v10("engine")
        if self._r._engine or not all(callable(getattr(obj, name, None)) for name in ENGINE_METHODS):
            self._fail("bad or second engine")
        self._r._engine = (self._plugin, obj)

    def provide(self, name, value):
        """Put a helper into the context of all plugins. Whoever uses it reads it at call time."""
        if self.service != "ingest" or self.version < 27:
            self._v10("provide")
        if not isinstance(name, str) or not _NAME_RE.match(name) or name in self._r.context:
            self._fail(f"bad helper {name!r}")
        self._r.context[name] = value

    def _v11(self, what):
        if self.version < 11:
            self._fail(f"{what} needs api 11")
        if self.service != "dashboard":
            self._fail(f"{what} is dashboard-only")

    def monitor_kind(self, name, obj):
        """A kind of check for the website monitoring, an object with KIND_METHODS. Without a license its checks rest."""
        self._v11("monitor kind")
        if (
            not isinstance(name, str)
            or not _NAME_RE.match(name)
            or name == "self"
            or name in self._r._kinds
            or type(getattr(obj, "min_interval_s", None)) is not int
            or not all(callable(getattr(obj, m, None)) for m in KIND_METHODS)
        ):
            self._fail(f"bad monitor kind {name!r}")
        self._r._kinds[name] = (self._plugin, obj)

    def runner_kind(self, name, obj):
        """A kind of run with a runner of its own, an object with RUNNER_KIND_FIELDS and params(body)."""
        if self.version < 17:
            self._fail("runner kind needs api 17")
        if self.service != "dashboard":
            self._fail("runner kind is dashboard-only")
        if (
            not isinstance(name, str)
            or not _NAME_RE.match(name)
            or name in RESERVED_RUNNER_KINDS
            or name in self._r._runner_kinds
            or not all(type(getattr(obj, f, None)) is t for f, t in RUNNER_KIND_FIELDS.items())
            or not callable(getattr(obj, "params", None))
            or not obj.label.get("en")
        ):
            self._fail(f"bad runner kind {name!r}")
        self._r._runner_kinds[name] = (self._plugin, obj)

    def notice_source(self, fn):
        """fn() returns a set of "anomaly" (needs attention) and "clear" (fine again); the core sends one mail per event to every confirmed address."""
        self._v11("notice source")
        if not callable(fn):
            self._fail("bad notice source")
        self._r._notice_sources.append((self._plugin, fn))

    def pairing_feature(self, name, consent=None):
        """A function for paired Moodles; its Moodle plugin only offers what is named here."""
        if self.version < 12:
            self._fail("pairing feature needs api 12")
        if self.service != "dashboard":
            self._fail("pairing feature is dashboard-only")
        if (
            not isinstance(name, str)
            or not _NAME_RE.match(name)
            or name in ("versions", "updates")
            or consent is not None
            and not callable(consent)
            or any(name == n for _, n, _ in self._r._pairing)
        ):
            self._fail(f"bad pairing feature {name!r}")
        self._r._pairing.append((self._plugin, name, consent))

    def pairing_setting(self, name, values):
        """A setting for paired websites: true/false or whole numbers, the first of the values is the default."""
        if self.version < 16:
            self._fail("pairing setting needs api 16")
        if self.service != "dashboard":
            self._fail("pairing setting is dashboard-only")
        if (
            not isinstance(name, str)
            or not _NAME_RE.match(name)
            or name in ("versions", "run_on_update")
            or name in self._r._pairing_settings
            or not isinstance(values, tuple)
            or len(values) < 2
            or not all(type(v) in (bool, int) for v in values)
        ):
            self._fail(f"bad pairing setting {name!r}")
        self._r._pairing_settings[name] = (self._plugin, values)

    def ai_prompts(self, templates):
        """{area: {language: text}}, "en" required, for every section: used until the user writes own instructions."""
        if self.version < 6:
            self._fail("ai prompts need api 6")
        if self.service != "dashboard":
            self._fail("ai prompts are dashboard-only")
        if (
            self._r.ai_templates is not None
            or not isinstance(templates, dict)
            or set(templates) != set(AI_AREAS)
            or not all(isinstance(t, dict) and isinstance(t.get("en"), str) and t["en"] for t in templates.values())
        ):
            self._fail("bad or second ai prompts")
        self._r.ai_templates = (self._plugin, templates)

    def limit(self, name, value):
        """Change a limit of the open source edition: a whole number from 1, or None for no limit (MAY_BE_OPEN)."""
        if self.version < 7:
            self._fail("limit needs api 7")
        if self.service != "dashboard":
            self._fail("limit is dashboard-only")
        if name not in LIMITS or not (value is None and name in MAY_BE_OPEN or type(value) is int and value >= 1):
            self._fail(f"bad limit {name!r}")
        if name.startswith("monitor_") and self.version < 8:
            self._fail(f"limit {name!r} needs api 8")
        if name in self._r.limits:
            self._fail(f"limit {name!r} already taken")
        if not self._r.plugin_features.get(self._plugin):
            self._fail("limit needs a feature first, else no license would govern it")
        self._r.limits[name] = (self._plugin, value)

    def cli(self, name, fn):
        if not isinstance(name, str) or not _NAME_RE.match(name.replace("-", "_")) or not callable(fn):
            self._fail(f"bad cli {name!r}")
        if name in self._r.cli or name in self._r._reserved_cli:
            self._fail(f"cli {name!r} already taken")
        self._r.cli[name] = fn

    def route(self, method, path, fn, need=None):
        if self.service != "dashboard":
            self._fail("routes are dashboard-only")
        if method not in ("GET", "POST") or not isinstance(path, str) or not path.startswith("/api/") or path.startswith("/api/public/") or not callable(fn):
            self._fail(f"bad route {method} {path!r}")
        table = self._r.routes if method == "GET" else self._r.post_routes
        if path in table or path in self._r._reserved_routes:
            self._fail(f"route {method} {path!r} already taken")
        table[path] = self._locked_route(fn)
        if need is not None:
            self._v13("need")
            self._r.needs[(method, path)] = need

    def access(self, fn):
        """fn(account_id) returns the rights of an account beyond the first, None = no access."""
        self._v13("access")
        if not callable(fn) or self._r.access:
            self._fail("bad or second access")
        self._r.access = self._locked(fn)

    def files(self, size, read):
        """Where the core finds a screenshot or trace that is missing on the disk."""
        if self.version < 14:
            self._fail("files needs api 14")
        if self.service != "dashboard":
            self._fail("files is dashboard-only")
        if not callable(size) or not callable(read) or self._r.files:
            self._fail("bad or second files")
        self._r.files = (size, read)

    def run_data(self, delete, stays=None):
        """What the plugin keeps about runs goes with them."""
        if self.version < 22:
            self._fail("run_data needs api 22")
        if self.service != "dashboard":
            self._fail("run_data is dashboard-only")
        if not callable(delete) or not (stays is None or callable(stays)):
            self._fail("bad run_data")
        self._r.run_data.append((delete, stays))

    def sign_in_option(self, fn):
        """One more way to sign in. fn() returns {"name": text, "path": address below /api/public/} or None."""
        if self.version < 15:
            self._fail("sign_in_option needs api 15")
        if self.service != "dashboard":
            self._fail("sign_in_option is dashboard-only")
        if not callable(fn) or self._r.sign_in_option:
            self._fail("bad or second sign_in_option")
        self._r.sign_in_option = self._locked(fn)

    def _v13(self, what):
        if self.version < 13:
            self._fail(f"{what} needs api 13")
        if self.service != "dashboard":
            self._fail(f"{what} is dashboard-only")

    def feature(self, name):
        if not isinstance(name, str) or not _NAME_RE.match(name):
            self._fail(f"bad feature {name!r}")
        if name not in self._r.features:
            self._r.features.append(name)
        self._r.plugin_features.setdefault(self._plugin, set()).add(name)

    def _v2(self, what):
        if self.version < 2:
            self._fail(f"{what} needs api 2")

    def _v3(self, what):
        if self.version < 3:
            self._fail(f"{what} needs api 3")
        if self.service != "dashboard":
            self._fail(f"{what} is dashboard-only")

    def job(self, name, every_s, fn):
        """Call fn() in the background, at most every `every_s` seconds and never twice at once."""
        self._v3("job")
        full = f"{self._plugin}.{name}"
        if not isinstance(name, str) or not _NAME_RE.match(name) or not callable(fn) or not isinstance(every_s, int) or every_s < MIN_JOB_S:
            self._fail(f"bad job {name!r}")
        if any(j["name"] == full for j in self._r.jobs):
            self._fail(f"job {name!r} declared twice")
        self._r.jobs.append({"name": full, "every_s": every_s, "fn": self._locked(fn)})

    def public_route(self, method, path, fn):
        """An address without a session: fn(handler, query) or fn(handler, raw_bytes) must authenticate the caller."""
        self._v3("public route")
        if method not in ("GET", "POST") or not isinstance(path, str) or not _PUBLIC_RE.match(path) or not callable(fn):
            self._fail(f"bad public route {method} {path!r}")
        if (method, path) in self._r.public_routes:
            self._fail(f"public route {method} {path!r} already taken")
        self._r.public_routes[(method, path)] = self._locked_route(fn)

    def login_provider(self, fn):
        """fn(domain, role) returns a one-time login token for a run against that domain, or None."""
        self._v3("login provider")
        if not callable(fn):
            self._fail("bad login provider")
        self._r.login_providers.append(self._locked(fn))

    def area_provider(self, fn):
        """Deprecated since v7: accepted and ignored. The plugin offers and starts its areas itself."""
        self._v3("area provider")
        if not callable(fn):
            self._fail("bad area provider")

    def ingest_route(self, path, fn):
        """An address of the ingest behind INGEST_TOKEN: fn(data) gets the JSON body and returns (status, answer)."""
        self._v27("ingest route")
        if self.service != "ingest":
            self._fail("ingest route is ingest-only")
        if not isinstance(path, str) or not re.fullmatch(r"/[a-z][a-z0-9-]{0,31}", path) or path in INGEST_PATHS or not callable(fn):
            self._fail(f"bad ingest route {path!r}")
        if path in self._r.ingest_routes:
            self._fail(f"ingest route {path!r} already taken")
        self._r.ingest_routes[path] = fn

    def log_sink(self, fn):
        """fn({"cat", "level", "msg", "fields"}) gets every log record. It must be fast; what it raises is dropped."""
        self._v27("log sink")
        if self.service != "dashboard":
            self._fail("log sink is dashboard-only")
        if not callable(fn):
            self._fail("bad log sink")
        self._r.log_sinks.append(fn)

    def _v27(self, what):
        if self.version < 27:
            self._fail(f"{what} needs api 27")

    def table(self, name, order="id", secret=None):
        """Include an own table in the Enterprise export; the `secret` column is always exported empty."""
        self._v2("table")
        names = [name, *(c.strip() for c in str(order).split(",")), *([secret] if secret else [])]
        if any(not isinstance(n, str) or not _NAME_RE.match(n) for n in names) or not name.startswith(self._plugin + "_"):
            self._fail(f"bad table {name!r}")
        tables = self._r.tables.setdefault(self._plugin, [])
        if any(t["name"] == name for t in tables):
            self._fail(f"table {name!r} declared twice")
        tables.append({"name": name, "order": order, "secret": secret})

    def page(self, path):
        """Announce the address of an own page; ui/index.js registers its component."""
        self._v2("page")
        if self._plugin not in self._r.ui:
            self._fail("page without ui/index.js")
        if not isinstance(path, str) or not _PAGE_RE.match(path) or not self._r._is_page(path):
            self._fail(f"bad page {path!r}")
        if path in self._r.pages:
            self._fail(f"page {path!r} already taken")
        self._r.pages[path] = self._plugin


def load(service, plugins_dir=None, reserved_cli=(), reserved_routes=(), context=None, is_page=None):
    """Load all plugins from `plugins_dir` (DASH_PLUGINS_DIR, default /app/plugins) in name order.

    is_page(path) tells whether the dashboard can serve a plugin page there. A missing directory means
    OS (no plugins). Returns a Registry; raises PluginError on any problem.
    """
    if plugins_dir is None:
        plugins_dir = os.environ.get("DASH_PLUGINS_DIR", "/app/plugins")
    registry = Registry(service, reserved_cli, reserved_routes, context, is_page)
    if not os.path.isdir(plugins_dir):
        return registry
    for entry in sorted(os.listdir(plugins_dir)):
        path = os.path.join(plugins_dir, entry)
        if entry.startswith((".", "_")) or not os.path.isdir(path):
            continue
        init = os.path.join(path, "__init__.py")
        if not os.path.isfile(init):
            continue
        if not _NAME_RE.match(entry):
            raise PluginError(f"plugin {entry!r}: bad package name")
        modname = f"dashplugin_{entry}"
        try:
            spec = importlib.util.spec_from_file_location(modname, init, submodule_search_locations=[path])
            module = importlib.util.module_from_spec(spec)
            sys.modules[modname] = module
            spec.loader.exec_module(module)
        except Exception as exc:  # noqa: BLE001 — any import failure stops the start
            raise PluginError(f"plugin {entry}: import failed ({exc.__class__.__name__}: {exc})") from None
        meta = getattr(module, "PLUGIN", None)
        if not isinstance(meta, dict) or meta.get("name") != entry:
            raise PluginError(f"plugin {entry}: PLUGIN name must be {entry!r}")
        version = meta.get("api")
        if version not in API_VERSIONS:
            raise PluginError(f"plugin {entry}: needs api {version!r}, core has {API_VERSIONS[-1]}")
        migrations, ui = os.path.join(path, "migrations"), os.path.join(path, "ui")
        if version < 2 and (os.path.isdir(migrations) or os.path.isdir(ui)):
            raise PluginError(f"plugin {entry}: migrations and ui need api 2")
        if os.path.isdir(migrations):
            registry.migrations.append((entry, migrations))
        if service == "dashboard" and os.path.isfile(os.path.join(ui, "index.js")):
            registry.ui[entry] = os.path.realpath(ui)
        register = getattr(module, "register", None)
        if not callable(register):
            raise PluginError(f"plugin {entry}: register(api) missing")
        try:
            register(_Api(registry, entry, version, path))
        except PluginError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise PluginError(f"plugin {entry}: register failed ({exc.__class__.__name__}: {exc})") from None
        registry.plugins.append(entry)
    return registry
