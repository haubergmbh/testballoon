"""Uploaded JMeter plans: checked, then kept sealed.

A plan is only read as data here. It runs in our runner engine and never on the machine of the dashboard.
"""

import json
import re
from urllib.parse import parse_qsl, quote_plus, urlsplit

import configlib
import jmximport
import runnerq
import speclib

MAX_BYTES = 1400 * 1024  # plan and data files as JSON; the runner takes 2 MB for the whole job
NAME_MAX = 200
AAD = configlib.PLAN_AAD
_SECRET = re.compile(r"pass|pwd|token|secret|api.?key|auth|sess|credential|signature|^(key|code|sid|sig|hash|otp)$", re.I)


class PlanError(ValueError):
    """The plan is refused: .code is fixed, .names are parts of the plan (text of the user, shown as text only)."""

    def __init__(self, code, names=()):
        super().__init__(code)
        self.code, self.names = code, list(names)


def _files(raw):
    if not isinstance(raw, list) or any(
        not isinstance(f, dict) or not isinstance(f.get("name"), str) or not f["name"] or not isinstance(f.get("text"), str) for f in raw
    ):
        raise PlanError("not_a_plan")
    return [{"name": f["name"][:NAME_MAX], "text": f["text"]} for f in raw]


def _import(jmx, files, domain):
    try:
        return jmximport.read_plan(jmx, [(f["name"], f["text"]) for f in files], f"https://{domain}/", 10, 10, 60)
    except jmximport.PlanError as exc:
        raise PlanError(exc.code, exc.names) from None


def read(jmx, files, domain):
    """What is left out of the plan when it runs against this domain: [{code, name, type}]. Raises PlanError."""
    return _import(jmx, files, domain)[1]


def _page(e):
    """The path a person can open for a request, None when it sends data, needs values of the run or carries a secret."""
    prop = jmximport._Reader.prop
    path = prop(e, "HTTPSampler.path").partition("#")[0]
    if prop(e, "HTTPSampler.method").upper() != "GET" or prop(e, "HTTPSampler.postBodyRaw") == "true":
        return None
    more = [(prop(a, "Argument.name"), prop(a, "Argument.value")) for a in e.iter("elementProp") if a.get("elementType") == "HTTPArgument"]
    if more:
        path += ("&" if "?" in path else "?") + "&".join(f"{quote_plus(k)}={quote_plus(v)}" for k, v in more)
    if any("${" in x for x in (path, *(x for pair in more for x in pair))) or not re.fullmatch(r"/(?!/)[^\s\\\x00-\x1f]{0,999}", path):
        return None
    return None if any(_SECRET.search(k) for k, _ in parse_qsl(urlsplit(path).query, keep_blank_values=True)) else path


def pages(plan, domain):
    """{name of a request: path to open}, for the links in the result. Names that stand for several pages have none."""
    found = {}
    for e in _import(plan["jmx"], plan["files"], domain)[0].iter("HTTPSamplerProxy"):
        found.setdefault(e.get("testname"), set()).add(_page(e))
    return {name: paths.pop() for name, paths in found.items() if len(paths) == 1 and None not in paths}


def site_of(jmx, files):
    """The domain the plan belongs to: the host of its first request."""
    try:
        read(jmx, files, "none.invalid")
    except PlanError as exc:
        if exc.code != "other_site":
            raise
        domain = runnerq.normalize_domain(exc.names[0])
        if domain:
            return domain
        raise PlanError("no_domain", exc.names) from None
    raise PlanError("no_domain")


def save(conn, key, name, jmx, files, created_by=""):
    """Check and store a plan: {"spec_uuid", "target", "notes"}. Raises PlanError, or ConfigError without a key."""
    if not isinstance(jmx, str):
        raise PlanError("not_a_plan")
    files = _files(files)
    text = json.dumps({"jmx": jmx, "files": files})
    if len(text) > MAX_BYTES:
        raise PlanError("too_large")
    domain = site_of(jmx, files)
    notes = read(jmx, files, domain)
    new = speclib.save(conn, name, configlib.seal(key, text, AAD), speclib.JMX_KIND, created_by, target=domain)
    return {"spec_uuid": new, "target": domain, "notes": notes[:100]}


def job_plan(rec, key, domain):
    """The plan of a library entry for the sealed job. Raises PlanError (also for another domain) or ConfigError."""
    plan = json.loads(configlib.open_secret(key, rec["spec"], AAD))
    read(plan["jmx"], plan["files"], domain)
    return plan
