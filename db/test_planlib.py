#!/usr/bin/env python3
"""Unit test for planlib.py (pure, no DB): python3 test_planlib.py"""

import json

import configlib
import planlib
import speclib

KEY = b"k" * 32
CSV = '<CSVDataSet testname="Users"><stringProp name="filename">users.csv</stringProp></CSVDataSet><hashTree/>'


def request(host, path="/"):
    return (
        f'<HTTPSamplerProxy testname="{host or "R"}"><stringProp name="HTTPSampler.domain">{host}</stringProp>'
        f'<stringProp name="HTTPSampler.path">{path}</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree/>'
    )


def plan(body):
    return (
        '<jmeterTestPlan><hashTree><TestPlan/><hashTree><ThreadGroup><stringProp name="ThreadGroup.num_threads">5</stringProp></ThreadGroup>'
        f"<hashTree>{body}</hashTree></hashTree></hashTree></jmeterTestPlan>"
    )


class Conn:
    """Takes the INSERT of speclib.save()."""

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def cursor(self):
        return self

    def commit(self):
        pass

    def execute(self, _sql, params):
        self.row = dict(zip(("uuid", "name", "description", "kind", "spec", "target"), params))


def refused(fn, code, names=None):
    try:
        fn()
    except planlib.PlanError as exc:
        assert exc.code == code and (names is None or exc.names == names), (exc.code, exc.names)
        return
    raise AssertionError("not refused: " + code)


def test_saved_sealed_and_opened_for_its_site_only():
    conn, users = Conn(), [{"name": "users.csv", "text": "anna,Geheim-1\n"}]
    jmx = plan(CSV + request("Shop.Example.com", "/a") + '<ResultCollector testname="Tree"/><hashTree/>')
    out = planlib.save(conn, KEY, "Shop", jmx, users, "42")
    assert (out["target"], [n["name"] for n in out["notes"]]) == ("shop.example.com", ["Tree"])
    assert (conn.row["kind"], conn.row["target"]) == (speclib.JMX_KIND, "shop.example.com")
    assert conn.row["spec"].startswith("v1:") and "Geheim" not in json.dumps(conn.row)
    assert planlib.job_plan(conn.row, KEY, "shop.example.com") == {"jmx": jmx, "files": users}
    refused(lambda: planlib.job_plan(conn.row, KEY, "other.example.com"), "other_site")
    for key in (b"", b"x" * 32):
        try:
            planlib.job_plan(conn.row, key, "shop.example.com")
        except configlib.ConfigError:
            continue
        raise AssertionError("opened with a wrong key")


def test_pages_a_person_can_open():
    def req(name, path, method="GET", args=""):
        return (
            f'<HTTPSamplerProxy testname="{name}"><stringProp name="HTTPSampler.domain">shop.example.com</stringProp>'
            f'<stringProp name="HTTPSampler.path">{path}</stringProp><stringProp name="HTTPSampler.method">{method}</stringProp>'
            '<elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">'
            + "".join(
                f'<elementProp name="{k}" elementType="HTTPArgument"><stringProp name="Argument.name">{k}</stringProp>'
                f'<stringProp name="Argument.value">{v}</stringProp></elementProp>'
                for k, v in args
            )
            + "</collectionProp></elementProp>"
            "</HTTPSamplerProxy><hashTree/>"
        )

    body = "".join(
        (
            req("Course", "/course/view.php?id=2"),
            req("Search", "search", args=[("q", "a b&amp;c")]),
            req("Whole", "https://shop.example.com/x#top"),
            req("Send", "/send", "POST"),
            req("Variable", "/course/${id}"),
            req("Value", "/c", args=[("id", "${id}")]),
            req("Secret", "/c?sesskey=abc"),
            req("Token", "/c", args=[("wstoken", "abc")]),
            req("Keyword", "/c?keyword=a"),
            req("Two", "/a"),
            req("Two", "/b"),
            req("Same", "/s"),
            req("Same", "/s"),
            req("Slash", "//evil.example/"),
        )
    )
    assert planlib.pages({"jmx": plan(body), "files": []}, "shop.example.com") == {
        "Course": "/course/view.php?id=2",
        "Search": "/search?q=a+b%26c",
        "Whole": "/x",
        "Keyword": "/c?keyword=a",
        "Same": "/s",
    }


def test_refusals():
    def save(jmx, files=(), key=KEY):
        return lambda: planlib.save(Conn(), key, "x", jmx, list(files))

    refused(save(None), "not_a_plan")
    refused(save("<html/>"), "not_a_plan")
    refused(save(plan(request("a.example.com")), [{"name": "x"}]), "not_a_plan")
    refused(save(plan(request("a.example.com")), ["x"]), "not_a_plan")
    refused(save(plan('<JSR223Sampler testname="Script"/><hashTree/>' + request("a.example.com"))), "unsupported", ["Script"])
    refused(save(plan(request("a.example.com") + request("b.example.com"))), "other_site", ["b.example.com"])
    refused(save(plan(CSV + request("a.example.com"))), "data_missing", ["users.csv"])
    refused(save(plan("")), "no_requests")
    for host in ("", "${host}", "localhost", "10.0.0.1", "none.invalid"):
        refused(save(plan(request(host))), "no_domain")
    refused(save(plan(request("a.example.com")), [{"name": "users.csv", "text": "x" * planlib.MAX_BYTES}]), "too_large")
    try:
        save(plan(request("a.example.com")), key=b"")()
    except configlib.ConfigError as exc:
        assert str(exc) == "cred_key_missing"
    else:
        raise AssertionError("stored without a key")


if __name__ == "__main__":
    test_saved_sealed_and_opened_for_its_site_only()
    test_pages_a_person_can_open()
    test_refusals()
    print("ok")
