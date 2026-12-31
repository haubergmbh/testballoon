#!/usr/bin/env python3
"""Validation of saved comparisons (comparelib). No DB needed."""

import comparelib as cl


def refused(fn, value, code):
    try:
        fn(value)
    except cl.CompareError as exc:
        assert str(exc) == code, exc
    else:
        raise AssertionError(value)


def test_name():
    assert cl.clean_name("  Before \n after ") == "Before after"
    for bad in ("", "  ", None, "x" * 121):
        refused(cl.clean_name, bad, "compare_bad_name")


def test_runs():
    assert cl.clean_runs(["a-1", "b"]) == ["a-1", "b"]
    for bad in (None, "a,b", ["a"], ["a", "a"], ["a", 1], ["a", "b c"], ["a", ""], ["a", {}], list("abcdef")):
        refused(cl.clean_runs, bad, "compare_bad_runs")


if __name__ == "__main__":
    test_name()
    test_runs()
    print("OK (2 tests)")
