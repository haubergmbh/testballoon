"""A user's own .jmx plan. The file is never handed to JMeter: read_plan() builds a new plan
from the few elements and properties listed here. Everything else is left out and noted, or makes the plan unusable."""

import os
import re
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit

MAX_BYTES = 1024 * 1024
MAX_ELEMENTS = 5000
MAX_DEPTH = 40
MAX_FILES = 10
METHODS = ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
PAUSE_MS = 1000

# Element → the properties that are kept. Classes, scripts and file names are never among them.
KEEP = {
    "Arguments": r"Arguments\.arguments",
    "HeaderManager": r"HeaderManager\.headers",
    "CookieManager": r"CookieManager\.(cookies|clearEachIteration)",
    "CacheManager": r"clearEachIteration|useExpires|maxSize",
    "HTTPSamplerProxy": r"HTTPsampler\.Arguments|HTTPSampler\.(method|contentEncoding|use_keepalive|DO_MULTIPART_POST|BROWSER_COMPATIBLE_MULTIPART|postBodyRaw)",
    "RegexExtractor": r"RegexExtractor\.\w+|Sample\.scope|Scope\.variable",
    "BoundaryExtractor": r"BoundaryExtractor\.\w+|Sample\.scope|Scope\.variable",
    "HtmlExtractor": r"HtmlExtractor\.(refname|expr|attribute|default|match_number|default_empty_value)|Sample\.scope|Scope\.variable",
    "JSONPostProcessor": r"JSONPostProcessor\.\w+|Sample\.scope|Scope\.variable",
    "ResponseAssertion": r"Asserion\.test_strings|Assertion\.\w+|Assess_status|Sample\.scope|Scope\.variable",
    "DurationAssertion": r"DurationAssertion\.duration|Sample\.scope",
    "SizeAssertion": r"Assertion\.test_field|SizeAssertion\.\w+|Sample\.scope",
    "LoopController": r"LoopController\.(loops|continue_forever)",
    "GenericController": r"(?!)",
    "OnceOnlyController": r"(?!)",
    "RandomController": r"InterleaveControl\.\w+",
    "RandomOrderController": r"(?!)",
    "InterleaveControl": r"InterleaveControl\.\w+",
    "ThroughputController": r"ThroughputController\.\w+|FloatProperty",
    "ConstantTimer": r"ConstantTimer\.\w+",
    "UniformRandomTimer": r"ConstantTimer\.\w+|RandomTimer\.\w+",
    "GaussianRandomTimer": r"ConstantTimer\.\w+|RandomTimer\.\w+",
    "PoissonRandomTimer": r"ConstantTimer\.\w+|RandomTimer\.\w+",
    "TestAction": r"ActionProcessor\.\w+",
    "CounterConfig": r"CounterConfig\.\w+",
    "RandomVariableConfig": r"maximumValue|minimumValue|outputFormat|perThread|randomSeed|variableName",
    "CSVDataSet": r"delimiter|fileEncoding|ignoreFirstLine|quotedData|recycle|stopThread|variableNames|shareMode",
}
# JMeter hands cookies and headers to a request only when the name of their GUI class is the known one.
GUI = {
    "Arguments": "ArgumentsPanel",
    "RandomVariableConfig": "TestBeanGUI",
    "CSVDataSet": "TestBeanGUI",
    "CookieManager": "CookiePanel",
    "HeaderManager": "HeaderPanel",
}
# Without effect on the load, or replaced by our own: left out and only noted.
DROP = {
    "ResultCollector",
    "BeanShellListener",
    "JSR223Listener",
    "BSFListener",
    "BackendListener",
    "Summariser",
    "DebugSampler",
    "DebugPostProcessor",
    "ConstantThroughputTimer",
    "PreciseThroughputTimer",
    "MailerResultCollector",
    "ProxyControl",
}
# As a plain group: their own sample would count the requests inside twice.
AS_GROUP = {"TransactionController", "RecordingController"}
NESTED = {"Argument", "HTTPArgument", "Header", "Cookie", "Arguments"}  # elementType inside a list
NESTED_KEEP = re.compile(r"(Argument|HTTPArgument|Header|Cookie|Arguments)\.\w+")
VALUES = {"stringProp", "boolProp", "intProp", "longProp", "doubleProp"}
# Functions that read files, run code or evaluate text again are not in this list.
FUNCTIONS = {
    "P",
    "property",
    "time",
    "timeShift",
    "Random",
    "RandomString",
    "RandomDate",
    "UUID",
    "counter",
    "threadNum",
    "threadGroupName",
    "urlencode",
    "urldecode",
    "escapeHtml",
    "unescapeHtml",
    "char",
    "intSum",
    "longSum",
    "changeCase",
    "digest",
    "samplerName",
    "TestPlanName",
}
# A function call JMeter would run, in any value: ${ (any spaces) __name. Checked on the resolved, unescaped form,
# because JMeter drops backslash escapes inside ${} and a variable can assemble the "${" from parts (see _calls).
_CALL = re.compile(r"\$\{\s*__(\w*)")


class PlanError(ValueError):
    """The plan cannot run; .code is fixed, .names are the names of the elements (text of the user)."""

    def __init__(self, code, names=()):
        super().__init__(code)
        self.code, self.names = code, list(names)[:50]


class _Reader:
    def __init__(self, target, files):
        self.url = urlsplit(target)
        self.files = files
        self.count = 0
        self.vars = {}
        self.headed = set()  # data files whose first line names the columns
        self.notes, self.bad, self.foreign, self.missing = [], [], [], []

    def note(self, code, e):
        self.notes.append({"code": code, "name": str(e.get("testname") or e.tag)[:200], "type": str(e.tag)[:60]})

    # --- text ---

    def text(self, value, e):
        value = value or ""
        for name in self._calls(value):
            if name not in FUNCTIONS:
                self.bad.append(f"__{name}"[:60])
        return value

    def _calls(self, value):
        """Function names a value could invoke at run time. JMeter removes backslash escapes inside ${}, so a name
        like ${_\\_FileToString( passes a naive scan but still resolves; and a variable worth "$" can assemble the
        "${__" from harmless parts (${d}{__FileToString(..)} with d=$). So the raw and the variable-resolved form
        are both inspected with backslashes stripped. Detection only; the value itself is returned unchanged."""
        raw = value.replace("\\", "")
        resolved = self.static(raw).replace("\\", "")
        return set(_CALL.findall(raw)) | set(_CALL.findall(resolved))

    def static(self, value, depth=0):
        """Text with the values of the plan's own variables and of ${__P(name,default)} filled in, as far as they are known."""
        value = re.sub(r"\$\{\s*__(?:P|property)\((?:[^(),]*,){1,2}([^(),]*)\)\s*\}", r"\1", value)
        new = re.sub(r"\$\{([^{}()]+)\}", lambda m: self.vars.get(m[1], m[0]), value)
        return new if new == value or depth > 5 or len(new) > 10000 else self.static(new, depth + 1)

    @staticmethod
    def prop(e, name):
        for c in e:
            if c.get("name") == name and c.tag in VALUES:
                return c.text or ""
        return ""

    # --- structure ---

    def children(self, tree, depth):
        """[(element, its hashTree or None)] of the enabled elements."""
        if depth > MAX_DEPTH:
            raise PlanError("too_large")
        kids, out, i = list(tree), [], 0
        while i < len(kids):
            e = kids[i]
            sub = kids[i + 1] if i + 1 < len(kids) and kids[i + 1].tag == "hashTree" else None
            i += 1 if sub is None else 2
            self.count += 1
            if self.count > MAX_ELEMENTS:
                raise PlanError("too_large")
            if e.tag != "hashTree" and e.get("enabled", "true") != "false":
                out.append((e, sub))
        return out

    def collect_vars(self, tree, depth=0):
        for e, sub in self.children(tree, depth):
            if e.tag in ("Arguments", "TestPlan"):
                for a in e.iter("elementProp"):
                    if a.get("elementType") == "Argument":
                        self.vars[self.prop(a, "Argument.name") or a.get("name", "")] = self.prop(a, "Argument.value")
            if sub is not None:
                self.collect_vars(sub, depth + 1)

    def copy_props(self, e, out, keep, depth=0):
        if depth > 6:
            raise PlanError("too_large")
        for c in e:
            name = c.get("name") or ""
            if depth == 0 and not re.fullmatch(keep, name):
                continue
            if c.tag in VALUES:
                if depth and name and not NESTED_KEEP.fullmatch(name) and not re.fullmatch(r"-?\d+|[\w.]*", name):
                    continue
                ET.SubElement(out, c.tag, {"name": name}).text = self.text(c.text, e)
            elif c.tag == "FloatProperty":
                f = ET.SubElement(out, "FloatProperty")
                for part in ("name", "value", "savedValue"):
                    ET.SubElement(f, part).text = self.text(c.findtext(part), e)
            elif c.tag == "collectionProp":
                self.copy_props(c, ET.SubElement(out, c.tag, {"name": name}), keep, depth + 1)
            elif c.tag == "elementProp" and c.get("elementType") in NESTED:
                self.copy_props(c, ET.SubElement(out, c.tag, {"name": self.text(name, e), "elementType": c.get("elementType")}), keep, depth + 1)

    def element(self, tree, tag, name, gui=None):
        e = ET.SubElement(
            tree, tag, {"guiclass": gui or GUI.get(tag, f"{tag}Gui"), "testclass": tag, "testname": name.replace("${", "$ {")[:200], "enabled": "true"}
        )
        return e, ET.SubElement(tree, "hashTree")

    def walk(self, tree, out, defaults, depth):
        kids = self.children(tree, depth)
        for e, _ in kids:  # request defaults count for everything beside and below them, wherever they stand
            if e.tag == "ConfigTestElement" and e.get("guiclass") == "HttpDefaultsGui":
                defaults = {k: self.prop(e, f"HTTPSampler.{k}") or defaults.get(k, "") for k in ("domain", "path", "port")}
                if next(e.iter("collectionProp"), None) is not None and len(next(e.iter("collectionProp"))):
                    self.bad.append(str(e.get("testname") or e.tag)[:200])  # default parameters
        for e, sub in kids:
            name = str(e.get("testname") or e.tag)
            if e.tag in DROP:
                self.note("left_out", e)
                continue
            if e.tag == "ConfigTestElement" and e.get("guiclass") == "HttpDefaultsGui":
                continue
            tag = "GenericController" if e.tag in AS_GROUP else e.tag
            if tag not in KEEP:
                self.bad.append(name[:200])
                continue
            new, inner = self.element(out, tag, name)
            self.copy_props(e, new, KEEP[tag])
            if tag == "HTTPSamplerProxy":
                self.sampler(e, new, defaults, name)
            elif tag == "CSVDataSet":
                self.data_file(e, new, name)
            elif tag == "HeaderManager":
                self.headers(new, name)
            if sub is not None:
                self.walk(sub, inner, defaults, depth + 1)

    def headers(self, new, name):
        """No Host header: behind a CDN it would lead to another site."""
        for items in new.iter("collectionProp"):
            for h in list(items):
                header = self.prop(h, "Header.name")
                if "${" in header:
                    self.bad.append(name[:200])
                elif header.strip().lower() in ("host", "content-length"):
                    items.remove(h)

    def sampler(self, e, new, defaults, name):
        if any(c.get("elementType") == "HTTPFileArg" for c in e.iter("elementProp")) or self.prop(e, "HTTPSampler.FILE_NAME"):
            self.bad.append(name[:200])  # file uploads
        if self.prop(e, "HTTPSampler.method").upper() not in METHODS:
            self.bad.append(name[:200])
        path = self.text(self.prop(e, "HTTPSampler.path") or defaults.get("path", ""), e).strip()
        host = self.static(self.prop(e, "HTTPSampler.domain") or defaults.get("domain", "")).strip().lower()
        port = self.static(self.prop(e, "HTTPSampler.port") or defaults.get("port", "")).strip()
        full = re.match(r"(?i)https?://([^/?#]*)(.*)", self.static(path), re.S)
        if full:  # a whole address in the path field wins in JMeter
            host, path = full[1].lower(), full[2]
            host, _, port = host.partition(":")
        elif path.startswith("${"):
            path = self.static(path)
        if host != self.url.hostname or port not in ("", "80", "443", str(self.url.port or 443)):
            self.foreign.append((host or name)[:200])
        path = re.sub(r"\s", "%20", path)
        # A leading slash keeps every value on the tested host, also one that is only known during the test.
        for key, value in (
            ("domain", self.url.hostname),
            ("port", str(self.url.port or 443)),
            ("protocol", "https"),
            ("path", path if path.startswith("/") else "/" + path),
            ("connect_timeout", "30000"),
            ("response_timeout", "30000"),
        ):
            ET.SubElement(new, "stringProp", {"name": f"HTTPSampler.{key}"}).text = value
        for key, value in (("follow_redirects", "true"), ("auto_redirects", "false"), ("image_parser", "false")):
            ET.SubElement(new, "boolProp", {"name": f"HTTPSampler.{key}"}).text = value

    def data_file(self, e, new, name):
        wanted = os.path.basename(self.static(self.prop(e, "filename")).replace("\\", "/"))
        known = [n for n, _ in self.files]
        index = known.index(wanted) if wanted in known else (0 if len(known) == 1 else None)
        if index is None:
            self.missing.append(wanted[:200] or name[:200])
            return
        ET.SubElement(new, "stringProp", {"name": "filename"}).text = f"data{index}.csv"
        if self.prop(e, "ignoreFirstLine") == "true" or not self.prop(e, "variableNames").strip():
            self.headed.add(index)


def _root(text):
    if len(text.encode("utf-8", "replace")) > MAX_BYTES:
        raise PlanError("too_large")
    if re.search(r"<!(DOCTYPE|ENTITY)", text, re.I):
        raise PlanError("not_a_plan")
    try:
        root = ET.fromstring(re.sub(r"^\s*<\?xml[^>]*\?>", "", text))
    except (ET.ParseError, ValueError):
        raise PlanError("not_a_plan") from None
    top = root.find("hashTree")
    if root.tag != "jmeterTestPlan" or top is None or top.find("TestPlan") is None or top.find("hashTree") is None:
        raise PlanError("not_a_plan")
    return top.find("TestPlan"), top.find("hashTree")


def read_plan(text, files, target, threads, rampup, duration, delay_s=0):
    """(plan as an ElementTree root, notes, numbers of the files with a head line). files = [(name, text)]; users and times come from us, not from the plan.
    Raises PlanError: not_a_plan, too_large, no_requests, unsupported, other_site, data_missing."""
    if len(files) > MAX_FILES:
        raise PlanError("too_large")
    test, body = _root(text)
    r = _Reader(target, files)
    r.collect_vars(_wrap(test))
    r.collect_vars(body)
    r.count = 0
    root = ET.Element("jmeterTestPlan", {"version": "1.2", "properties": "5.0", "jmeter": "5.6.3"})
    _, out = r.element(ET.SubElement(root, "hashTree"), "TestPlan", "TestBalloon")
    own = next((c for c in test if c.get("name") == "TestPlan.user_defined_variables"), None)
    if own is not None:
        new, _ = r.element(out, "Arguments", "variables")
        r.copy_props(own, new, KEEP["Arguments"])
    kids = r.children(body, 0)
    groups = [(e, sub) for e, sub in kids if e.tag == "ThreadGroup" and sub is not None]
    if r.prop(test, "TestPlan.serialize_threadgroups") == "true":  # one after the other: the ones before the last only warm up
        for e, _ in groups[:-1]:
            r.note("group_left_out", e)
        groups = groups[-1:]
    rest = ET.Element("hashTree")
    for e, sub in kids:
        if e.tag != "ThreadGroup":
            rest.append(e)
            rest.append(sub if sub is not None else ET.Element("hashTree"))
    defaults = {}
    for e, _ in kids:
        if e.tag == "ConfigTestElement" and e.get("guiclass") == "HttpDefaultsGui":
            defaults = {k: r.prop(e, f"HTTPSampler.{k}") for k in ("domain", "path", "port")}
    r.walk(rest, out, {}, 0)
    for (e, sub), users in zip(groups, share(threads, [_number(r.static(r.prop(e, "ThreadGroup.num_threads"))) for e, _ in groups])):
        if not users:
            r.note("group_left_out", e)
            continue
        group, inner = r.element(out, "ThreadGroup", str(e.get("testname") or "users"))
        for tag, key, value in (
            ("stringProp", "on_sample_error", "continue"),
            ("stringProp", "num_threads", users),
            ("stringProp", "ramp_time", rampup),
            ("boolProp", "scheduler", "true"),
            ("stringProp", "duration", duration),
            ("stringProp", "delay", max(0, int(delay_s))),
            ("boolProp", "same_user_on_next_iteration", "true"),
            ("boolProp", "delayedStart", "true"),
        ):
            ET.SubElement(group, tag, {"name": f"ThreadGroup.{key}"}).text = str(value)
        loop = ET.SubElement(
            group,
            "elementProp",
            {"name": "ThreadGroup.main_controller", "elementType": "LoopController", "guiclass": "LoopControlPanel", "testclass": "LoopController"},
        )
        ET.SubElement(loop, "boolProp", {"name": "LoopController.continue_forever"}).text = "false"
        ET.SubElement(loop, "intProp", {"name": "LoopController.loops"}).text = "-1"
        r.walk(sub, inner, defaults, 1)
        pause, _ = r.element(inner, "TestAction", "pause")  # the load follows the users, also in a plan without timers
        for key, value in (("action", 1), ("target", 0)):
            ET.SubElement(pause, "intProp", {"name": f"ActionProcessor.{key}"}).text = str(value)
        ET.SubElement(pause, "stringProp", {"name": "ActionProcessor.duration"}).text = str(PAUSE_MS)
    if r.bad:
        raise PlanError("unsupported", dict.fromkeys(r.bad))
    if r.foreign:
        raise PlanError("other_site", dict.fromkeys(r.foreign))
    if r.missing:
        raise PlanError("data_missing", dict.fromkeys(r.missing))
    if next(root.iter("HTTPSamplerProxy"), None) is None:
        raise PlanError("no_requests")
    return root, r.notes, r.headed


def _wrap(test):
    tree = ET.Element("hashTree")
    tree.append(test)
    return tree


def _number(text):
    return int(text) if re.fullmatch(r"\d{1,6}", text.strip()) else 1


def share(total, weights):
    """Users per group in the proportion of the plan; every group gets one as long as there are enough."""
    if not weights:
        return []
    weights = [max(0, w) for w in weights]
    if not sum(weights):
        weights = [1] * len(weights)
    out = [1 if w and i < total else 0 for i, w in enumerate(weights)]
    left, whole = total - sum(out), sum(weights)
    for i, w in enumerate(weights):
        out[i] += left * w // whole if out[i] else 0
    for i in range(total - sum(out)):
        out[i % len(out)] += 1
    return out


def zone_rows(text, index, zones, header):
    """The rows of one zone, so no two zones use the same account; with fewer rows than zones all get all."""
    lines = [x for x in text.replace("\r\n", "\n").replace("\r", "\n").split("\n") if x]
    head, rows = (lines[:1], lines[1:]) if header else ([], lines)
    mine = rows[index::zones] if len(rows) >= zones else rows
    return "\n".join(head + mine) + "\n"
