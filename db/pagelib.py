"""The pages the user entered for the tests of all sections: one list, no limit of the edition."""

import re
from urllib.parse import urlsplit

LIST_PATH = "/api/pages"
POST_PATHS = ("/api/pages/add", "/api/pages/remove", "/api/pages/exclude")
MAX_LENGTH = 2000
MAX_PAGES = 5000  # what one run takes (runner/modules/util.mjs); a technical bound, far above any list kept by hand
# Seconds one page may take in a run, so that a long list does not end in a timeout.
CRAWL_PAGE_S = 12  # one page for one role while following links
CRAWL_SHOT_S = 6  # its picture (runner/modules/qa.mjs CRAWL_SHARE)
PAGE_S = {"a11y": 45, "lighthouse": 90, "basecheck": 21, "qa": 60}
FIND_KINDS = ("a11y", "lighthouse")  # follow links up to max_urls (runner/lib/find-pages.mjs)
MAX_S = 36000  # the longest run
_BAD_RE = re.compile(r"[\s\\\x00-\x1f\x7f]")


def clean(url, domains):
    """The address without its fragment, '' when it is no https page of one of the domains."""
    if not isinstance(url, str) or len(url) > MAX_LENGTH or _BAD_RE.search(url):
        return ""
    try:
        parts = urlsplit(url if "://" in url else "https://" + url)
        ok = parts.scheme == "https" and "@" not in parts.netloc and parts.port in (None, 443) and (parts.hostname or "") in domains
    except ValueError:
        return ""
    return f"https://{parts.hostname}{parts.path or '/'}" + ("?" + parts.query if parts.query else "") if ok else ""


def add(conn, text, domains, user):
    """Store the addresses of a text, one per line or separated by spaces. Returns (new ones, the refused lines)."""
    good, bad = {}, []
    for word in str(text).split():
        url = clean(word, domains)
        if url:
            good[url] = urlsplit(url).hostname
        else:
            bad.append(word[:200])
    added = 0
    with conn.cursor() as cur:
        for url, domain in good.items():
            cur.execute("INSERT INTO site_page (domain, url, created_by) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING", (domain, url, str(user)[:64]))
            added += cur.rowcount
    conn.commit()
    return added, bad


def remove(conn, urls):
    with conn.cursor() as cur:
        cur.execute("DELETE FROM site_page WHERE url = ANY(%s)", ([u for u in urls if isinstance(u, str)],))
        n = cur.rowcount
    conn.commit()
    return n


def listing(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT url, domain FROM site_page ORDER BY domain, url")
        return [{"url": r[0], "domain": r[1]} for r in cur.fetchall()]


MAX_PATTERNS, MAX_PATTERN = 50, 200  # as in runner/lib/page-rules.mjs


def clean_pattern(text, domain):
    """A path such as /old/* of the domain, '' when it is none or would leave out every page. The address may stand in front."""
    text = re.sub(r"\Ahttps?://" + re.escape(domain) + r"(?=/)", "", text.strip())
    text = text if text.startswith(("/", "*")) else "/" + text
    text = "/" + text if text.startswith("*") else text
    text = re.sub(r"\*+", "*", text)
    return text if len(text) <= MAX_PATTERN and not _BAD_RE.search(text) and "://" not in text and text.strip("/*") else ""


def set_excluded(conn, domain, text, user):
    """Replace the patterns of a domain by those of a text, separated by lines or spaces. Returns (patterns, the refused ones)."""
    good, bad = [], []
    for word in str(text).split():
        pattern = clean_pattern(word, domain)
        if not pattern or (pattern not in good and len(good) >= MAX_PATTERNS):
            bad.append(word[:200])
        elif pattern not in good:
            good.append(pattern)
    with conn.cursor() as cur:
        cur.execute("DELETE FROM site_exclude WHERE domain = %s AND NOT pattern = ANY(%s)", (domain, good))
        for pattern in good:
            cur.execute("INSERT INTO site_exclude (domain, pattern, created_by) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING", (domain, pattern, str(user)[:64]))
    conn.commit()
    return good, bad


def excluded(conn, domain):
    """What a search for pages leaves out on this domain; entered pages are checked anyway."""
    with conn.cursor() as cur:
        cur.execute("SELECT pattern FROM site_exclude WHERE domain = %s ORDER BY pattern LIMIT %s", (domain, MAX_PATTERNS))
        return [r[0] for r in cur.fetchall()]


FOUND_RUNS = 20  # the latest runs that are looked at for pages they found
MAX_FOUND = 200


def found(conn, domains):
    """Pages that the latest runs found by following links and that a guest can open, without the entered ones and start pages.
    Only suggestions: nothing uses them before the user picks them."""
    with conn.cursor() as cur:
        cur.execute("SELECT url FROM site_page")
        known = {r[0] for r in cur.fetchall()}
        cur.execute(
            "SELECT CASE WHEN suite = 'lighthouse' THEN kpis->'pages' ELSE checks END, suite FROM qa_runs"
            " WHERE suite IN ('lighthouse', 'accessibility') AND NOT hidden ORDER BY created_at DESC LIMIT %s",
            (FOUND_RUNS,),
        )
        rows = cur.fetchall()
    out = {}
    for pages, suite in rows:
        for page in pages if isinstance(pages, list) else []:
            if not isinstance(page, dict):
                continue
            usable = page.get("scores") and not page.get("error") if suite == "lighthouse" else page.get("state") == "ok" and not page.get("role")
            url = clean(page.get("url"), domains) if usable else ""
            if url and url not in known and urlsplit(url).path + urlsplit(url).query != "/":
                out[url] = urlsplit(url).hostname
    return [{"url": url, "domain": out[url]} for url in sorted(out)[:MAX_FOUND]]


def of_domain(conn, domain):
    with conn.cursor() as cur:
        cur.execute("SELECT url FROM site_page WHERE domain = %s ORDER BY url LIMIT %s", (domain, MAX_PAGES))
        return [r[0] for r in cur.fetchall()]


def _pages(kind, params):
    """Entered pages, or the number up to which these checks look for pages themselves."""
    params = params or {}
    entered, most = len(params.get("urls") or ()), int(params.get("max_urls") or 0)
    return max(entered, most if kind in FIND_KINDS and most > 1 and not params.get("roles") else 0)


def needed(kind, params):
    """Seconds a run needs for its list of pages, for every role, or for following links; 0 without either."""
    params = params or {}
    pages, roles = _pages(kind, params), max(1, len(params.get("roles") or ()))
    if params.get("crawl"):
        seconds = 120 + int(params.get("max_urls") or pages) * (CRAWL_PAGE_S + (CRAWL_SHOT_S if params.get("shots") else 0)) * roles
    else:
        seconds = 120 + pages * PAGE_S[kind] * roles if pages and kind in PAGE_S else 0
    return min(MAX_S, seconds)


LOAD_EXTRA_S = 180  # start and upload of a load test


def timeout(kind, params, base):
    """Seconds for a run: the usual time, more for a long list of pages or a long load test."""
    if kind == "loadtest":
        return max(base, int((params or {}).get("duration") or 0) + LOAD_EXTRA_S)
    if (params or {}).get("limit_s"):  # set by the server for a longer run, the runner stops in time to upload
        return max(base, int(params["limit_s"]))
    pages = _pages(kind, params)
    return max(base, min(MAX_S, 120 + pages * PAGE_S[kind])) if pages and kind in PAGE_S else base
