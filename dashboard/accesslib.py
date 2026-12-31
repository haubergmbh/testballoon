"""Rights of the dashboard accounts: what every address needs, checked in one place before it is answered.

An account is an admin, or has "read" or "execute" per area. RULES names what an address needs; one that is missing here is
for admins only, so a new address is closed until someone decides. A run, finding, picture, comparison or job is looked up to
find its area; what cannot be found is refused.
"""

AREAS = ("smoke", "load", "security", "accessibility", "lighthouse", "monitoring")
LEVELS = ("read", "execute")
ANY, ADMIN = "any", "admin"

# Suites of runs, kinds of jobs and kinds of settings -> area. Suites without an area are for admins.
_AREA_OF = {
    "smoke": "smoke",
    "e2e": "smoke",
    "custom": "smoke",
    "scope": "smoke",
    "qa": "smoke",
    "load": "load",
    "loadtest": "load",
    "performance": "load",
    "security": "security",
    "basecheck": "security",
    "accessibility": "accessibility",
    "a11y": "accessibility",
    "lighthouse": "lighthouse",
    "monitoring": "monitoring",
}

# What was asked for -> the suites or kinds behind it: (id, suite) rows.
_LOOKUPS = {
    # A running test has a job before it has a result.
    "run": "SELECT run_uuid::text, suite FROM qa_runs WHERE run_uuid::text = ANY(%(ids)s) "
    "UNION SELECT run_uuid::text, kind FROM runner_job WHERE run_uuid::text = ANY(%(ids)s)",
    "finding": "SELECT f.id::text, r.suite FROM sqa_findings f JOIN qa_runs r ON r.run_uuid = f.run_uuid WHERE f.id::text = ANY(%(ids)s)",
    "screenshot": "SELECT s.id::text, r.suite FROM sqa_screenshot s JOIN qa_runs r ON r.run_uuid = s.run_uuid WHERE s.id::text = ANY(%(ids)s)",
    "trace": "SELECT t.id::text, r.suite FROM sqa_trace t JOIN qa_runs r ON r.run_uuid = t.run_uuid WHERE t.id::text = ANY(%(ids)s)",
    "compare": "SELECT uuid::text, section FROM sqa_compare WHERE uuid::text = ANY(%(ids)s)",
    "eval": "SELECT e.id::text, coalesce(r.suite, c.section) FROM sqa_ai_eval e LEFT JOIN qa_runs r ON r.run_uuid = e.run_uuid "
    "LEFT JOIN sqa_compare c ON c.uuid::text = e.compare_uuid WHERE e.id::text = ANY(%(ids)s)",
    "ignore": "SELECT uuid::text, section FROM sqa_ignore WHERE uuid::text = ANY(%(ids)s)",
    "spec": "SELECT uuid::text, CASE WHEN kind IN ('load', 'jmx') THEN 'load' ELSE 'qa' END FROM sqa_spec WHERE uuid::text = ANY(%(ids)s)",
}


def area_of(name):
    """Area of a suite or kind, '' = none."""
    return _AREA_OF.get(name, "") if isinstance(name, str) else ""


def add_kind(name, area):
    """A kind of run a plugin adds (contract v17)."""
    if area not in AREAS or _AREA_OF.get(name, area) != area:
        raise ValueError(f"bad area of {name}")
    _AREA_OF[name] = area


def suites_of(areas):
    return sorted(name for name, area in _AREA_OF.items() if area in areas)


class Access:
    """What one session may do."""

    def __init__(self, admin=False, areas=None):
        self.admin = admin is True
        self.areas = {a: level for a, level in (areas or {}).items() if a in AREAS and level in LEVELS}

    def can(self, area, level="read"):
        return self.admin or self.areas.get(area) in (LEVELS if level == "read" else ("execute",))

    def readable(self):
        """Areas a list may show, None = all of them."""
        return None if self.admin else set(self.areas)

    def public(self):
        return {"admin": self.admin, "areas": dict(self.areas)}


ALL = Access(admin=True)


class Rule:
    """level: read or execute; areas(params, lookup) -> the areas it is needed in ('' = unknown), none at all refuses."""

    def __init__(self, level, areas):
        self.level, self.areas = level, areas


def param(params, name):
    """One text value of the request, '' for anything else."""
    value = params.get(name)
    return str(value) if isinstance(value, (str, int)) and not isinstance(value, bool) else ""


def ids_of(params, name):
    """Several ids: a comma-separated query value or a list in a JSON body."""
    value = params.get(name)
    if isinstance(value, list):
        return [str(v) for v in value]
    return [v.strip() for v in param(params, name).split(",") if v.strip()]


def named(level, name):
    """The area is named in the request itself."""
    return Rule(level, lambda p, _: [area_of(param(p, name))])


def of(level, what, name):
    """The area of the object with the id (or ids) in `name`."""
    return Rule(level, lambda p, lookup: lookup(what, ids_of(p, name)))


def fixed(level, *areas):
    return Rule(level, lambda *_: areas)


def plugin_rules(needs):
    """What the plugins asked for (contract v13), as rules. Raises ValueError for one that cannot be checked.

    A need is "any", (level, "area", area) or (level, what, name of the parameter with the id), what being a key of _LOOKUPS.
    A list of the last kind is for an address that takes one of several ids: every one that is given is checked.
    """
    out = {}
    for address, need in needs.items():
        if need == ANY:
            out[address] = ANY
            continue
        if isinstance(need, list) and need and all(isinstance(n, tuple) and len(n) == 3 and n[0] == need[0][0] in LEVELS and n[1] in _LOOKUPS for n in need):
            out[address] = Rule(
                need[0][0],
                lambda p, lookup, need=tuple(need): [
                    a for _, what, name in need if p.get(name) not in (None, "") for a in lookup(what, ids_of(p, name)) or [""]
                ],
            )
            continue
        if not (isinstance(need, tuple) and len(need) == 3 and need[0] in LEVELS):
            raise ValueError(f"bad need of {address[1]}")
        level, what, name = need
        if what == "area" and name in AREAS:
            out[address] = fixed(level, name)
        elif what in _LOOKUPS:
            out[address] = of(level, what, name)
        else:
            raise ValueError(f"bad need of {address[1]}")
    return out


def _hide(params, lookup):
    scope = param(params, "scope")
    return lookup(scope, ids_of(params, "ids")) if scope in ("run", "finding", "screenshot", "compare") else []


def _save_compare(params, lookup):
    own = [param(params, "uuid")] if param(params, "uuid") else []
    return [area_of(param(params, "section")), *lookup("run", ids_of(params, "runs")), *(lookup("compare", own) if own else [])]


# Settings the other pages show; the rest of them, with the login of the tested site, is for admins.
_READ_SETTINGS = {"performance": ("load",), "paramdimensions": ("smoke",)}
RUN = of("read", "run", "run")
RULES = {
    ("GET", "/api/config"): ANY,
    ("GET", "/api/qa-runs"): ANY,  # shows only readable areas
    ("GET", "/api/trend"): ANY,  # shows only readable areas
    ("GET", "/api/sites"): ANY,  # shows only readable areas
    ("GET", "/api/sqa-targets"): ANY,
    ("GET", "/api/news"): ANY,
    ("GET", "/api/status"): ANY,
    ("GET", "/api/pages"): ANY,  # the entered pages, to choose them for a test
    ("GET", "/api/findings"): RUN,
    ("GET", "/api/checks"): RUN,
    ("GET", "/api/ai_eval"): RUN,
    ("GET", "/api/ai/progress"): ANY,  # the name of a step, for who knows the id
    ("GET", "/api/screenshots"): RUN,
    ("GET", "/api/traces"): RUN,
    ("GET", "/api/annotation"): RUN,
    ("GET", "/api/annotations"): RUN,
    ("GET", "/api/load/live"): RUN,
    ("GET", "/api/run/steps"): RUN,
    ("GET", "/api/load/zones"): fixed("read", "load"),
    ("GET", "/api/compare"): of("read", "run", "runs"),
    ("GET", "/api/screenshots/compare"): of("read", "run", "runs"),
    ("GET", "/api/compare/list"): named("read", "section"),
    ("GET", "/api/compare/saved"): of("read", "compare", "uuid"),
    ("GET", "/api/ignore/list"): named("read", "section"),
    ("GET", "/api/screenshot/"): of("read", "screenshot", "id"),
    ("GET", "/api/trace/"): of("read", "trace", "id"),
    ("GET", "/api/monitor"): fixed("read", "monitoring"),
    ("GET", "/api/monitor/history"): fixed("read", "monitoring"),
    ("GET", "/api/versions"): fixed("read", "monitoring"),
    ("POST", "/api/session/renew"): ANY,
    ("POST", "/api/run/list"): ANY,  # shows only readable areas
    ("POST", "/api/target/list"): ANY,  # the proven domains, to choose one for a test
    ("POST", "/api/run/status"): of("read", "run", "task_uuid"),
    ("POST", "/api/run/cancel"): of("execute", "run", "task_uuid"),
    ("POST", "/api/run/start"): named("execute", "kind"),
    ("POST", "/api/run-set/start"): fixed("execute", "smoke", "security", "accessibility", "lighthouse"),
    ("POST", "/api/runner/start"): named("execute", "kind"),
    ("POST", "/api/load/place"): of("execute", "run", "run"),
    ("POST", "/api/load/continue"): of("execute", "run", "run"),
    ("POST", "/api/annotation"): of("execute", "run", "run"),
    ("POST", "/api/hide"): Rule("execute", _hide),
    ("POST", "/api/unhide"): Rule("execute", _hide),
    ("POST", "/api/run/delete"): of("execute", "run", "runs"),
    ("POST", "/api/ignore"): of("execute", "finding", "ids"),
    ("POST", "/api/ignore/undo"): of("execute", "ignore", "uuid"),
    ("POST", "/api/compare/save"): Rule("execute", _save_compare),
    ("POST", "/api/ai/evaluate"): of("execute", "run", "run"),
    ("POST", "/api/spec/list"): Rule("read", lambda p, _: ["load" if param(p, "kind") == "load" else "smoke"]),
    ("POST", "/api/spec/templates"): fixed("read", "smoke"),
    ("POST", "/api/spec/run"): of("execute", "spec", "spec_uuid"),
    ("POST", "/api/spec/export"): of("read", "spec", "spec_uuid"),
    ("POST", "/api/sqa-config/read"): Rule("read", lambda p, _: _READ_SETTINGS.get(param(p, "kind"), ())),
    ("POST", "/api/monitor/save"): fixed("execute", "monitoring"),
    ("POST", "/api/monitor/pause"): fixed("execute", "monitoring"),
    ("POST", "/api/monitor/delete"): fixed("execute", "monitoring"),
}
BY_ID = ("/api/screenshot/", "/api/trace/")  # the id is part of the address


def rule_for(method, path, params, plugin_rules):
    """(rule, params) of an address. ADMIN when nobody said what it needs."""
    for prefix in BY_ID:
        if method == "GET" and path.startswith(prefix):
            return RULES[(method, prefix)], {"id": path[len(prefix) :]}
    return RULES.get((method, path)) or plugin_rules.get((method, path)) or ADMIN, params


def allowed(access, method, path, params, select, plugin_rules=None):
    """May this session ask that? select(sql, params) returns rows."""
    if access.admin:
        return True
    rule, params = rule_for(method, path, params, plugin_rules or {})
    if rule in (ANY, ADMIN):
        return rule == ANY

    def lookup(what, ids):
        if not ids or not all(ids):
            return []
        found = {}  # id -> its areas
        for ident, suite in select(_LOOKUPS[what], {"ids": ids}):
            found.setdefault(ident, set()).add(area_of(suite))
        # One id nobody knows spoils the whole request: ''.
        return [a for i in ids for a in found.get(i, {""})]

    areas = list(rule.areas(params, lookup))
    return bool(areas) and all(a and access.can(a, rule.level) for a in areas)
