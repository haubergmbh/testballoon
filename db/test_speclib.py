#!/usr/bin/env python3
"""Spec validator against the shared cases (fixtures/spec_validator_cases.json)."""

import json
import os

import speclib

HERE = os.path.dirname(os.path.abspath(__file__))


def test_shared_cases():
    with open(os.path.join(HERE, "fixtures", "spec_validator_cases.json"), encoding="utf-8") as fh:
        data = json.load(fh)
    assert len(data["cases"]) >= 10
    for case in data["cases"]:
        assert speclib.validate(case["spec"]) == case["reason"], case["name"]
    big = data["too_large"]
    spec = big["prefix"] + big["pad_char"] * (big["total_bytes"] - len(big["prefix"].encode()))
    assert speclib.validate(spec) == big["reason"]
    assert speclib.validate(spec[:-1]) == ""  # exactly 100 KB is fine


def test_identities():
    assert speclib.identities({"default_identities": ["role:a", "", "cred:b"]}) == ["role:a", "cred:b"]
    assert speclib.identities('{"default_identities": "x"}') == []
    assert speclib.identities("not json") == []


def test_validate_load():
    def entries(items):
        return json.dumps({"log": {"entries": items}})

    ok = {"request": {"url": "https://a.example/"}}
    assert speclib.validate_load(entries([ok])) == ""
    for text, reason in (
        ("x", "not_json"),
        ("[]", "no_entries"),
        ('{"log":[]}', "no_entries"),
        (entries([]), "empty"),
        (entries([ok, {"request": {}}]), "bad_entry"),
        (entries([1]), "bad_entry"),
        (entries([ok] * 2001), "too_many_entries"),
        ("a" * (speclib.LOAD_MAX_BYTES + 1), "too_large"),
        ("[" * 200000, "not_json"),
    ):
        assert speclib.validate_load(text) == reason, reason
    # Odd entries never break the host lookup.
    assert (
        speclib.load_host(
            entries([{"request": {"url": "http://[bad"}, "response": 1}, {"request": {"url": "https://A.example/"}, "response": {"headers": [1]}}])
        )
        == "a.example"
    )


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for fn in fns:
        fn()
    print(f"OK ({len(fns)} tests)")
