#!/usr/bin/env python3
"""Unit tests for the news feed (pure, no network)."""

import json

import newsfeed as nf


def feed(*items, version=1):
    return json.dumps({"version": version, "items": list(items)})


def item(**over):
    return {
        "id": "u1",
        "published": "2026-12-26T08:00:00Z",
        "title": {"de": "Neu", "en": "New"},
        "body": {"de": "Hallo", "en": "Hello"},
        "link": "https://docs.testballoon.com/x",
        **over,
    }


def test_url_by_edition():
    assert nf.feed_url("", "os").endswith("/feed.php/os.json")
    assert nf.feed_url("https://x.example/f/", "enterprise") == "https://x.example/f/external.json"
    assert nf.feed_url("", "partner").endswith("/partner.json")
    assert nf.feed_url("off", "os") == "" and nf.feed_url("http://x.example", "os") == ""


def test_parse_drops_bad_items_and_foreign_links():
    got = nf.parse(
        feed(
            item(),
            item(link="https://eviltestballoon.com/"),
            item(link="javascript:alert(1)"),
            item(link="https://a@testballoon.com/"),
            item(title={}),
            item(published="soon"),
            "x",
            item(title={"en": "Only"}),
        )
    )
    assert [i["link"] for i in got] == ["https://docs.testballoon.com/x", "", "", "", "https://docs.testballoon.com/x"]
    assert got[-1]["title"] == {"de": "Only", "en": "Only"}
    for bad in ("[]", feed(version=2), "<html>", '{"version": 1}'):
        try:
            nf.parse(bad)
            raise AssertionError(bad)
        except ValueError:
            pass


def test_cache_and_outage():
    now, calls, answer = [1000], [], [(200, feed(item()))]

    def fetch(url, limit):
        calls.append(url)
        if answer[0] is None:
            raise OSError("down")
        return answer[0]

    f = nf.Feed(fetch, clock=lambda: now[0])
    assert f.items("") == [] and not calls
    assert len(f.items("https://x/os.json")) == 1 and len(f.items("https://x/os.json")) == 1
    assert len(calls) == 1
    for broken in (None, (500, ""), (200, "<html>")):
        answer[0] = broken
        now[0] += nf.TTL_S
        assert len(f.items("https://x/os.json")) == 1
        n = len(calls)
        f.items("https://x/os.json")
        assert len(calls) == n  # no retry before RETRY_S
    answer[0] = (200, feed())
    now[0] += nf.RETRY_S
    assert f.items("https://x/os.json") == []


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
    print(f"OK ({len(fns)} tests)")
