"""News feed for the overview: fetched from a fixed public address, checked and cached here.

The browser never talks to the feed. Everything from it is plain text; links outside testballoon.com are dropped.
"""

import json
import re
import threading
import time
from urllib.parse import urlsplit

import langpack

DEFAULT_URL = "https://app.testballoon.com/local/tbnews/feed.php"
MAX_BYTES = 65536
MAX_ITEMS = 20
TTL_S = 3600
RETRY_S = 600
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")


def feed_url(setting, edition):
    """Feed address of this dashboard, '' when switched off (DASH_NEWS_URL=off) or not https."""
    base = str(setting or DEFAULT_URL).strip().rstrip("/")
    if not base.startswith("https://"):
        return ""
    audience = "external" if edition == "enterprise" else edition  # the name of its feed
    return f"{base}/{audience}.json"


def safe_link(link):
    try:
        parts = urlsplit(str(link or ""))
        host = (parts.hostname or "").lower()
        ok = (
            parts.scheme == "https"
            and not parts.username
            and not parts.password
            and parts.port is None
            and (host == "testballoon.com" or host.endswith(".testballoon.com"))
        )
    except ValueError:
        ok = False
    return str(link) if ok else ""


def _texts(value, limit):
    value = value if isinstance(value, dict) else {}
    out = {lang: str(value.get(lang) or "").strip()[:limit] for lang in dict.fromkeys(("en", "de", *langpack.LANGS))}
    return {lang: text or out["en"] or out["de"] for lang, text in out.items()}


def parse(raw):
    """Checked items of a version 1 feed. Raises ValueError when it is not one."""
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("items"), list):
        raise ValueError("not a version 1 feed")
    items = []
    for it in data["items"][:MAX_ITEMS]:
        if not isinstance(it, dict):
            continue
        title, published = _texts(it.get("title"), 200), str(it.get("published") or "")
        if not title["de"] or not _DATE_RE.fullmatch(published):
            continue
        items.append(
            {
                "id": str(it.get("id") or "")[:64],
                "published": published,
                "title": title,
                "body": _texts(it.get("body"), 1000),
                "link": safe_link(it.get("link")),
            }
        )
    return items


class Feed:
    """Cached feed: one fetch per hour, the last good copy survives an outage."""

    def __init__(self, fetch, clock=time.time):
        self._fetch = fetch  # fetch(url, max_bytes) -> (status, text)
        self._clock = clock
        self._lock = threading.Lock()
        self._items = []
        self._next = 0

    def items(self, url):
        if not url:
            return []
        # Only one request refreshes; the others get the cached copy at once.
        if self._clock() >= self._next and self._lock.acquire(blocking=False):
            try:
                self._next = self._clock() + RETRY_S
                status, text = self._fetch(url, MAX_BYTES)
                if status == 200:
                    self._items = parse(text)
                    self._next = self._clock() + TTL_S
            except Exception:  # noqa: BLE001 — news are optional: keep the last good copy
                pass
            finally:
                self._lock.release()
        return self._items
