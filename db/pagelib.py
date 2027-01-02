"""The pages the user entered for the tests of all sections: one list, no limit of the edition."""

import re
from urllib.parse import urlsplit

LIST_PATH = "/api/pages"
POST_PATHS = ("/api/pages/add", "/api/pages/remove", "/api/pages/active", "/api/pages/exclude")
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


def _store(cur, url, user, found):
    """Put a page on the list, or switch it on again. True when that changed anything."""
    cur.execute(
        "INSERT INTO site_page (domain, url, created_by, found) VALUES (%s, %s, %s, %s)"
        " ON CONFLICT (url) DO UPDATE SET active = true, removed = false WHERE NOT site_page.active",
        (urlsplit(url).hostname, url, str(user)[:64], found),
    )
    return cur.rowcount > 0


def add(conn, text, domains, user, domain=""):
    """Store the addresses of a text, one per line or separated by spaces. Returns (new ones, the refused lines).
    domain: the website in view; then a path such as /shop is enough, and pages of other websites are refused."""
    domains = {domain} if domain else domains
    good, bad = {}, []
    for word in str(text).split():
        url = clean(f"https://{domain}{word}" if domain and word.startswith("/") and not word.startswith("//") else word, domains)
        if url:
            good[url] = True
        else:
            bad.append(word[:200])
    with conn.cursor() as cur:
        added = sum(_store(cur, url, user, False) for url in good)
    conn.commit()
    return added, bad


def set_active(conn, urls, active, domains, user):
    """Switch pages on or off. A page a test found joins the list when it is switched on. Returns how many changed."""
    good = {u for u in (clean(url, domains) for url in urls[:MAX_PAGES]) if u}
    with conn.cursor() as cur:
        if active:
            n = sum(_store(cur, url, user, True) for url in sorted(good))
        else:
            cur.execute("UPDATE site_page SET active = false WHERE active AND url = ANY(%s)", (sorted(good),))
            n = cur.rowcount
    conn.commit()
    return n


def remove(conn, urls, domains, user):
    """Take pages off the list, also those only a test found. They stay away until the user enters them again. Returns how many went."""
    good = {u for u in (clean(url, domains) for url in urls[:MAX_PAGES]) if u and not u.endswith(f"//{urlsplit(u).hostname}/")}
    with conn.cursor() as cur:
        cur.execute("DELETE FROM site_page WHERE url = ANY(%s) AND NOT url = ANY(%s)", ([u for u in urls if isinstance(u, str)], sorted(good)))
        n = cur.rowcount  # of a website that is gone
        for url in sorted(good):
            cur.execute(
                "INSERT INTO site_page (domain, url, created_by, found, active, removed) VALUES (%s, %s, %s, true, false, true)"
                " ON CONFLICT (url) DO UPDATE SET active = false, removed = true WHERE NOT site_page.removed",
                (urlsplit(url).hostname, url, str(user)[:64]),
            )
            n += cur.rowcount
    conn.commit()
    return n


def listing(conn, active=True):
    """The pages the tests check, or those that are switched off. found: a test found the page, nobody typed it in."""
    with conn.cursor() as cur:
        cur.execute("SELECT url, domain, found FROM site_page WHERE active = %s AND NOT removed ORDER BY domain, url", (active,))
        return [{"url": r[0], "domain": r[1], **({"found": True} if r[2] else {})} for r in cur.fetchall()]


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
MAX_FOUND = 1000


def _reached(pages, suite):
    """(address, title, only after sign-in) of each page a run could open."""
    for page in pages if isinstance(pages, list) else []:
        if not isinstance(page, dict):
            continue
        if suite == "scope":
            states = page.get("states") if isinstance(page.get("states"), dict) else {}
            if "open" in states.values():
                yield page.get("url"), str(page.get("title") or "")[:200], states.get("guest") != "open"
        elif page.get("scores") and not page.get("error") if suite == "lighthouse" else page.get("state") == "ok" and not page.get("role"):
            yield page.get("url"), "", False


def found(conn, domains):
    """(pages, titles): what the latest runs reached by following links, without the stored pages and start pages, and the known titles of all.
    Only suggestions: nothing uses them before the user switches them on. login: a guest did not see the page."""
    with conn.cursor() as cur:
        cur.execute("SELECT url FROM site_page")
        known = {r[0] for r in cur.fetchall()}
        cur.execute(
            "SELECT CASE WHEN suite = 'lighthouse' THEN kpis->'pages' WHEN suite = 'scope' THEN kpis->'roles'->'pages' ELSE checks END, suite FROM qa_runs"
            " WHERE (suite IN ('lighthouse', 'accessibility') OR suite = 'scope' AND kpis->'roles' IS NOT NULL) AND NOT hidden"
            " ORDER BY created_at DESC LIMIT %s",
            (FOUND_RUNS,),
        )
        rows = cur.fetchall()
    out, titles = {}, {}
    for pages, suite in rows:
        for address, title, login in _reached(pages, suite):
            url = clean(address, domains)
            if not url:
                continue
            if title:
                titles.setdefault(url, title)
            if url not in known and urlsplit(url).path + urlsplit(url).query != "/":
                out[url] = out.get(url, True) and login
    return [{"url": url, "domain": urlsplit(url).hostname, **({"login": True} if out[url] else {})} for url in sorted(out)[:MAX_FOUND]], titles


def of_domain(conn, domain):
    with conn.cursor() as cur:
        cur.execute("SELECT url FROM site_page WHERE domain = %s AND active ORDER BY url LIMIT %s", (domain, MAX_PAGES))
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
