"""Load tests from several zones: start values, recorded flows, live values, one result for all zones.

Each source sends its own numbers with the write token of the run. They are only ever added up here, so the order in
which sources report does not matter and a repeated report changes nothing.
"""

import collections
import json
import math
import re
from urllib.parse import urlsplit

# Zones with a name of our own, for an older engine and earlier runs. The engine names all it offers, with cloud and place.
HETZNER_ZONES = ("nbg1", "fsn1", "hel1", "ash", "sin")  # ash and sin only in earlier runs
SCALEWAY_ZONES = ("spar", "sams", "swaw")
BUNNY_ZONES = ("bfra", "bmad", "bsto", "blax", "bsao", "bjnb", "btyo", "bsyd")  # our names of the Bunny locations
AWS_ZONES = ("afra", "apar", "amil", "aspa", "asto", "alon", "azrh", "aiad", "aqro", "asin", "ahkg", "asao", "acpt", "abom", "atyo", "asyd")
CLOUDS = {"hetzner": HETZNER_ZONES, "scaleway": SCALEWAY_ZONES, "bunny": BUNNY_ZONES, "aws": AWS_ZONES}
ZONES = HETZNER_ZONES + SCALEWAY_ZONES + BUNNY_ZONES + AWS_ZONES
_ZONE_RE = re.compile(r"[a-z0-9]{2,12}")
ZONES_MAX = 3  # of one load test
ZONE_PLACES_MAX = 200
SOURCES_MAX = 3  # per zone; how many the engine really offers it says itself
USERS_PER_SOURCE = 500
USERS_MIN = 3  # of one load test, all sources together
DURATION_MIN_S = 60
DURATION_MAX_S = 7200  # the same in the engine
BOUNDS = {"threads": (USERS_MIN, USERS_PER_SOURCE * ZONES_MAX * SOURCES_MAX), "rampup": (0, DURATION_MAX_S), "duration": (DURATION_MIN_S, DURATION_MAX_S)}
LIMIT = {"users": USERS_PER_SOURCE, "minutes": DURATION_MAX_S // 60}  # of one load test in our engine; the support raises it per account
DEFAULTS = {"threads": 10, "rampup": 10, "duration": 300}  # without stored settings, as in settingsdefaults.js
ZONE_PLACES_KEY = "zone_places"  # dash_kv: {zone: place} as the engine named them last
RUNNER_PLACE_KEY = "runner_place"  # dash_kv: belongs to this installation, never exported
# Preview on the dashboard's own runner, also in the open source edition. The runner checks the upper limits too.
LOCAL_ZONE = "local"
PREVIEW_BOUNDS = {"threads": (USERS_MIN, 100), "duration": (DURATION_MIN_S, 600)}
PREVIEW_RAMPUP_S = 10
LOAD_PER_SOURCE = 25_000  # users × steps one container carries without slowing down itself
MAX_ERROR_PCT = 5  # share of failed requests up to which a load test still passes
STEPS_MAX_BYTES = 1024 * 1024  # what the engine and the runner accept with room to spare
STEPS_MAX = 100  # requests of a plan with values of their own
THINK_MAX_MS = 5000
SAMPLES_MAX = 1000
LIVE_ROWS_MAX = 3 * 3600  # one source needs a row every 2 s for at most two hours
LIVE_POINTS = 900  # rows per source when a whole run is read
LIVE_FRESH_S = 120  # the newest values always come one by one
CODES = ("2xx", "3xx", "4xx", "5xx", "none", "blocked")  # blocked: 403 and 429, they count as 4xx too
_HIST_BASE = 1.05  # same rule as runner/lib/load-stats.mjs

_STATIC_EXT = {
    "css",
    "js",
    "mjs",
    "map",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "svg",
    "webp",
    "ico",
    "bmp",
    "avif",
    "woff",
    "woff2",
    "ttf",
    "otf",
    "eot",
    "mp4",
    "webm",
    "mp3",
    "wav",
    "pdf",
}
_STATIC_TYPE = re.compile(r"^(image|font|audio|video)/|^text/css|/javascript|/font-", re.I)
_DROP_HEADERS = {
    "host",
    "content-length",
    "cookie",
    "authorization",
    "proxy-authorization",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
    "accept-encoding",
    "user-agent",
    "te",
    "trailer",
    "expect",
}
_HEADER_NAME = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$")
_METHODS = ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")


class LoadError(Exception):
    """The start values or the recording cannot be used; str() is a user-safe code."""

    def __init__(self, code, next_free=None):
        super().__init__(code)
        self.next_free = next_free  # free_used: when the next small load test costs no minutes again


# --- start ---------------------------------------------------------------------------------------------------


def is_zone(value):
    """Whether this can be a zone of the engine; the dashboard's own runner is none."""
    return isinstance(value, str) and value != LOCAL_ZONE and bool(_ZONE_RE.fullmatch(value))


def in_order(zones):
    """The same zones always in the same order: the known ones first."""
    return sorted(zones, key=lambda z: (ZONES.index(z) if z in ZONES else len(ZONES), z))


def cloud_of(zone):
    """The cloud of a known zone, else None."""
    return next((cloud for cloud, own in CLOUDS.items() if zone in own), None)


def start_params(raw):
    """Checked start values: {threads, rampup, duration, zones, path, plan} and sources, when a zone has more than one."""
    if not isinstance(raw, dict):
        raise LoadError("bad_load")
    out = {}
    for key, (low, high) in BOUNDS.items():
        value = raw.get(key)
        if type(value) is not int or not low <= value <= high:
            raise LoadError("bad_load")
        out[key] = value
    zones = raw.get("zones")
    if not isinstance(zones, list) or not zones or any(not is_zone(z) for z in zones) or len(set(zones)) != len(zones):
        raise LoadError("bad_zone")
    if len(zones) > ZONES_MAX:
        raise LoadError("many_zones")
    chosen = raw.get("sources") or {}
    if not isinstance(chosen, dict) or any(z not in zones or type(n) is not int or not 1 <= n <= SOURCES_MAX for z, n in chosen.items()):
        raise LoadError("bad_sources")
    several = {z: chosen[z] for z in in_order(chosen) if chosen[z] > 1}
    path = str(raw.get("path") or "/").strip()
    if not path.startswith("/") or path.startswith("//") or len(path) > 1000 or re.search(r"[\s\x00-\x1f\\#]", path):
        raise LoadError("bad_load")
    plan = str(raw.get("plan") or "")
    if plan and not re.fullmatch(r"[A-Za-z0-9-]{8,64}", plan):
        raise LoadError("bad_load")
    out.update(zones=in_order(zones), path="" if plan else path, plan=plan, **({"sources": several} if several else {}))
    if out["threads"] < len(sources(out)):
        raise LoadError("few_users")
    if out["threads"] > USERS_PER_SOURCE * len(sources(out)):
        raise LoadError("many_users")
    return out


def sources(params):
    """The sources of a run, each a server with its own address: nbg1, nbg1-2, … They report under these names."""
    count = params.get("sources") or {}
    return [z if i == 1 else f"{z}-{i}" for z in params["zones"] for i in range(1, count.get(z, 1) + 1)]


def sources_by_cloud(params, clouds=None):
    """{"hetzner": n, "aws": n}: each cloud has a limit of its own. clouds: {zone: cloud} as the engine says it."""
    return dict(collections.Counter((clouds or {}).get(z) or cloud_of(z) for z in map(_zone_of, sources(params))))


def _zone_of(source):
    return source.partition("-")[0]


def preview_params(raw, target_url):
    """Start values of the small load test on the own runner: one place, fixed limits, the path of the address."""
    raw = raw if isinstance(raw, dict) else {}
    out = {}
    for key, (low, high) in PREVIEW_BOUNDS.items():
        value = raw.get(key)
        if type(value) is not int or not low <= value <= high:
            raise LoadError("bad_load")
        out[key] = value
    url = urlsplit(target_url)
    path = (url.path or "/") + (f"?{url.query}" if url.query else "")
    if len(path) > 1000 or re.search(r"[\s\x00-\x1f\\]", path):
        raise LoadError("bad_load")
    return {**out, "rampup": min(PREVIEW_RAMPUP_S, out["duration"] // 2), "zones": [LOCAL_ZONE], "zone": LOCAL_ZONE, "path": path, "plan": ""}


def limit(said):
    """{"users", "minutes"} one load test in our engine may have, as TestBalloon says it; LIMIT when it does not."""
    said = said if isinstance(said, dict) else {}
    return {k: said[k] for k in LIMIT} if all(type(said.get(k)) is int and said[k] > 0 for k in LIMIT) else dict(LIMIT)


def rates(said):
    """[{"users", "minutes", "least"}]: up to so many users of each source a minute of the test uses these minutes of the account
    and the test takes at least so many minutes, the smallest step first. TestBalloon says it; [] = it does not."""
    rows = said if isinstance(said, list) else []
    if not all(isinstance(r, dict) and all(type(r.get(k)) is int and r[k] > 0 for k in ("users", "minutes")) for r in rows):
        return []
    return sorted(
        ({"users": r["users"], "minutes": r["minutes"], "least": r["least"] if type(r.get("least")) is int and r["least"] > 0 else 1} for r in rows),
        key=lambda r: r["users"],
    )


def check_least(params, steps):
    """Many users for only a short time are not wanted. steps: rates(); the engine checks it again with its ticket."""
    least = next((s["least"] for s in steps if users_each(params) <= s["users"]), 1)
    if params["duration"] < least * 60:
        raise LoadError("load_short")


def users_each(params):
    """Users of the source with the most."""
    return math.ceil(params["threads"] / len(sources(params)))


def minutes(params):
    """Minutes one source may need: the test itself plus start and upload."""
    return math.ceil(params["duration"] / 60) + 2


def check_size(params, work):
    """work: {"steps"} or {"plan"} of the job. Above the limit the generator itself would slow down and the times be wrong."""
    steps = len(work["steps"]) if "steps" in work else work["plan"]["jmx"].count('testclass="HTTPSamplerProxy"')
    if users_each(params) * steps > LOAD_PER_SOURCE:
        raise LoadError("load_too_large")


def _header(headers, name):
    for h in headers or []:
        if isinstance(h, dict) and str(h.get("name", "")).lower() == name:
            return str(h.get("value") or "")
    return ""


def _ms(iso):
    from datetime import datetime

    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return None


def steps_from_har(text, host):
    """A recording as the steps the runner repeats: only the target host, no images or scripts, no login headers.

    Think time from the recording, at most 5 s."""
    try:
        entries = json.loads(text)["log"]["entries"]
    except (ValueError, KeyError, TypeError):
        raise LoadError("recording_invalid") from None
    steps, before = [], None
    for e in entries if isinstance(entries, list) else []:
        req = e.get("request") if isinstance(e, dict) else None
        if not isinstance(req, dict):
            continue
        try:
            url = urlsplit(str(req.get("url") or ""))
        except ValueError:
            continue
        method = str(req.get("method") or "GET").upper()
        if url.scheme not in ("http", "https") or (url.hostname or "").lower() != host or method not in _METHODS:
            continue
        kind = _header((e.get("response") or {}).get("headers"), "content-type")
        ext = url.path.rsplit("/", 1)[-1].rpartition(".")[2].lower() if "." in url.path.rsplit("/", 1)[-1] else ""
        if _STATIC_TYPE.search(kind) or (not kind and ext in _STATIC_EXT):
            continue
        at = _ms(e.get("startedDateTime"))
        step = {"m": method, "p": (url.path or "/") + (f"?{url.query}" if url.query else "")}
        headers = {
            str(h["name"]).lower(): str(h.get("value") or "")
            for h in req.get("headers") or []
            if isinstance(h, dict)
            and _HEADER_NAME.match(str(h.get("name") or ""))
            and str(h["name"]).lower() not in _DROP_HEADERS
            and not re.search(r"[\x00-\x08\x0a-\x1f\x7f]", str(h.get("value") or ""))
        }
        if headers:
            step["h"] = headers
        body = (req.get("postData") or {}).get("text") if isinstance(req.get("postData"), dict) else ""
        if body:
            step["b"] = str(body)
        if at is not None and before is not None:
            wait = int(min(THINK_MAX_MS, max(0, at - before)))
            if wait:
                step["w"] = wait
        before = at if at is not None else before
        steps.append(step)
    if not steps:
        raise LoadError("recording_other_site")
    if len(json.dumps(steps).encode()) > STEPS_MAX_BYTES:
        raise LoadError("recording_too_large")
    return steps


# --- live values ---------------------------------------------------------------------------------------------


def _int(value, high=2**31 - 1, default=0):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return default
    return max(0, min(int(value), high))


def _codes(raw):
    raw = raw if isinstance(raw, dict) else {}
    return {c: _int(raw.get(c)) for c in CODES if _int(raw.get(c))}


def save_live(conn, run_uuid, zone, samples, params):
    """Store live values of one source; returns how many were taken. Sent twice, they count once."""
    if zone not in sources(params) or not isinstance(samples, list) or len(samples) > SAMPLES_MAX:
        raise LoadError("bad_live")
    rows = [
        (
            run_uuid,
            zone,
            _int(s.get("t")),
            _int(s.get("span_ms")),
            _int(s.get("users")),
            _int(s.get("requests")),
            _int(s.get("errors")),
            _int(s.get("avg_ms"), default=None),
            _int(s.get("p95_ms"), default=None),
            _int(s.get("connect_ms"), default=None),
            _int(s.get("bytes"), 2**62),
            json.dumps(_codes(s.get("codes"))),
        )
        for s in samples
        if isinstance(s, dict)
    ]
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM load_live WHERE run_uuid = %s AND zone = %s", (run_uuid, zone))
        rows = rows[: max(0, LIVE_ROWS_MAX - cur.fetchone()[0])]
        for row in rows:
            cur.execute(
                "INSERT INTO load_live (run_uuid, zone, t, span_ms, users, requests, errors, avg_ms, p95_ms, "
                "connect_ms, bytes, codes) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb) "
                "ON CONFLICT DO NOTHING",
                row,
            )
    conn.commit()
    return len(rows)


def read_live(conn, run_uuid, after=-1):
    """Live values of all sources later than second `after`, oldest first. Nine sources over two hours are 32,000 rows,
    so a long run that is read from its start comes thinned out."""
    cols = ("zone", "t", "span_ms", "users", "requests", "errors", "avg_ms", "p95_ms", "connect_ms", "codes")
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT {', '.join(cols)} FROM load_live WHERE run_uuid = %s AND t > %s ORDER BY t, zone",  # noqa: S608
            (str(run_uuid), int(after)),
        )
        return thin([dict(zip(cols, r)) for r in cur.fetchall()])


def measured(conn, run_uuid, params):
    """[seconds, of seconds] a load test ran until its last live value; None = it has none."""
    with conn.cursor() as cur:
        cur.execute("SELECT max(t) FROM load_live WHERE run_uuid = %s", (str(run_uuid),))
        last = cur.fetchone()[0]
    return [min(last, params["duration"]), params["duration"]] if last else None


def thin(rows):
    """Merge neighbouring live values of each source to about LIVE_POINTS; what they count stays the same in total."""
    last = rows[-1]["t"] if rows else 0
    step = 2 * math.ceil((last - rows[0]["t"]) / (2 * LIVE_POINTS)) if rows else 0
    if step <= 2:
        return rows
    fresh = last - LIVE_FRESH_S
    fresh -= fresh % step
    slots, out = {}, []
    for r in rows:
        if r["t"] >= fresh:
            out.append(r)
            continue
        slots.setdefault((r["t"] // step * step, r["zone"]), []).append(r)
    merged = []
    for (t, zone), part in slots.items():
        requests = sum(r["requests"] for r in part)
        connects = [r["connect_ms"] for r in part if r["connect_ms"] is not None]
        slowest = [r["p95_ms"] for r in part if r["p95_ms"] is not None]
        codes = {}
        for r in part:
            for c, n in (r["codes"] or {}).items():
                codes[c] = codes.get(c, 0) + n
        merged.append(
            {
                "zone": zone,
                "t": t,
                "span_ms": sum(r["span_ms"] for r in part),
                "users": part[-1]["users"],
                "requests": requests,
                "errors": sum(r["errors"] for r in part),
                "avg_ms": round(sum((r["avg_ms"] or 0) * r["requests"] for r in part) / requests) if requests else None,
                "p95_ms": max(slowest) if slowest else None,
                "connect_ms": min(connects) if connects else None,
                "codes": codes,
            }
        )
    return merged + out


def read_place(conn, domain):
    """{"lat", "lon"} the user set for this site, or None."""
    with conn.cursor() as cur:
        cur.execute("SELECT lat, lon FROM load_place WHERE domain = %s", (domain,))
        row = cur.fetchone()
    return {"lat": round(row[0], 2), "lon": round(row[1], 2)} if row else None


def is_place(place):
    """{"lat", "lon"} within the globe?"""
    return isinstance(place, dict) and all(
        isinstance(place.get(k), (int, float)) and not isinstance(place.get(k), bool) and abs(place[k]) <= high for k, high in (("lat", 90), ("lon", 180))
    )


def read_found_place(conn, run_uuid):
    """{"lat", "lon"} found from the address of the site when this run started, or None."""
    with conn.cursor() as cur:
        cur.execute("SELECT found_place FROM runner_job WHERE run_uuid = %s", (str(run_uuid),))
        row = cur.fetchone()
    return row[0] if row else None


def save_found_place(conn, job_uuid, place):
    """Keep the found place with its run; anything that is no place is ignored, the live view then estimates."""
    if not is_place(place):
        return
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET found_place = %s WHERE uuid = %s AND found_place IS NULL",
            (json.dumps({"lat": round(place["lat"], 2), "lon": round(place["lon"], 2)}), job_uuid),
        )
    conn.commit()


def save_place(conn, domain, place):
    """Set where a site is; None goes back to the estimate."""
    if place is not None and not is_place(place):
        raise LoadError("bad_place")
    with conn.cursor() as cur:
        if place is None:
            cur.execute("DELETE FROM load_place WHERE domain = %s", (domain,))
        else:
            cur.execute(
                "INSERT INTO load_place (domain, lat, lon) VALUES (%s, %s, %s) ON CONFLICT (domain) DO UPDATE "
                "SET lat = EXCLUDED.lat, lon = EXCLUDED.lon, updated_at = now()",
                (domain, place["lat"], place["lon"]),
            )
    conn.commit()


def read_zone_places(conn):
    """{zone: {"provider", "level", "lat", "lon", "names"}} of every zone the engine ever named: earlier runs still need them."""
    with conn.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = %s", (ZONE_PLACES_KEY,))
        row = cur.fetchone()
    return json.loads(row[0]) if row else {}


def save_zone_places(conn, places):
    """Keep what the engine says now; a zone it does not name any more stays."""
    known = read_zone_places(conn)
    merged = {**known, **places}
    if merged == known or len(merged) > ZONE_PLACES_MAX:
        return
    with conn.cursor() as cur:
        cur.execute("INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (ZONE_PLACES_KEY, json.dumps(merged)))
    conn.commit()


def read_runner_place(conn):
    """{"lat", "lon"} the user set for the dashboard's own runner, or None."""
    with conn.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = %s", (RUNNER_PLACE_KEY,))
        row = cur.fetchone()
    return json.loads(row[0]) if row else None


def save_runner_place(conn, place):
    """Set where the own runner is, once for the whole dashboard; None forgets it."""
    if place is not None and not is_place(place):
        raise LoadError("bad_place")
    with conn.cursor() as cur:
        if place is None:
            cur.execute("DELETE FROM dash_kv WHERE k = %s", (RUNNER_PLACE_KEY,))
        else:
            cur.execute(
                "INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
                (RUNNER_PLACE_KEY, json.dumps({"lat": round(place["lat"], 2), "lon": round(place["lon"], 2)})),
            )
    conn.commit()


# --- result --------------------------------------------------------------------------------------------------


def _numbers(raw):
    hist = {}
    for bucket, n in (raw.get("hist") if isinstance(raw.get("hist"), dict) else {}).items():
        if re.fullmatch(r"\d{1,3}", str(bucket)) and _int(n):
            hist[str(int(bucket))] = _int(n)
    samples = _int(raw.get("samples"))
    return {
        "samples": samples,
        "errors": min(samples, _int(raw.get("errors"))),
        "sum_ms": _int(raw.get("sum_ms"), 2**62),
        "min_ms": _int(raw.get("min_ms"), default=None),
        "max_ms": _int(raw.get("max_ms"), default=None),
        "hist": hist,
    }


def clean_part(raw, params):
    """The numbers of one source, checked; the runner is not trusted."""
    if not isinstance(raw, dict) or raw.get("zone") not in sources(params):
        raise LoadError("bad_part")
    seconds = raw.get("seconds")
    seconds = float(seconds) if isinstance(seconds, (int, float)) and 0 < seconds < 86400 else 0.0
    steps = raw.get("steps") if isinstance(raw.get("steps"), list) else []
    return {
        "zone": raw["zone"],
        "threads": _int(raw.get("threads")),
        **_numbers(raw),
        "steps": [{"name": str(s.get("name") or "")[:200], **_numbers(s)} for s in steps[:STEPS_MAX] if isinstance(s, dict)],
        "connect_ms": _int(raw.get("connect_ms"), default=None),
        "bytes": _int(raw.get("bytes"), 2**62),
        "seconds": seconds,
        "codes": _codes(raw.get("codes")),
        **({"stopped": True} if raw.get("stopped") is True else {}),
        **({"by_user": True} if raw.get("by_user") is True else {}),
    }


def percentile(hist, share, highest=None):
    left = math.ceil(sum(hist.values()) * share)
    if left <= 0:
        return None
    for bucket in sorted(hist, key=int):
        left -= hist[bucket]
        if left <= 0:
            value = round(_HIST_BASE ** int(bucket))
            return min(value, highest) if highest is not None else value
    return None


def _values(parts):
    samples, errors = sum(p["samples"] for p in parts), sum(p["errors"] for p in parts)
    hist, codes = {}, {}
    for p in parts:
        for b, n in p["hist"].items():
            hist[b] = hist.get(b, 0) + n
        for c, n in p["codes"].items():
            codes[c] = codes.get(c, 0) + n
    lows = [p["min_ms"] for p in parts if p["min_ms"] is not None]
    highs = [p["max_ms"] for p in parts if p["max_ms"] is not None]
    high = max(highs) if highs else None
    out = {
        "samples": samples,
        "errors": errors,
        "error_pct": round(100 * errors / samples, 2) if samples else 0.0,
        "rps": round(sum(p["samples"] / p["seconds"] for p in parts if p["seconds"]), 1),
        "codes": codes,
    }
    if samples:
        out.update(avg_ms=round(sum(p["sum_ms"] for p in parts) / samples), p95_ms=percentile(hist, 0.95, high))
    if lows:
        out.update(min_ms=min(lows), max_ms=high)
    return out


def _steps(parts):
    """Values of each request of an uploaded plan over all sources. Requests of the same name stay apart by their order."""
    found = {}
    for p in parts:
        seen = {}
        for s in p.get("steps") or []:  # older parts have none
            seen[s["name"]] = seen.get(s["name"], 0) + 1
            found.setdefault((s["name"], seen[s["name"]]), []).append({**s, "codes": {}, "seconds": p["seconds"]})
    out = []
    for (name, _), own in found.items():
        v = _values(own)
        out.append({"name": name, **{k: v.get(k) for k in ("samples", "errors", "error_pct", "avg_ms", "p95_ms", "max_ms")}})
    return out


def merge(parts, params):
    """(passed, kpis) of the whole run. A source without a result makes the run fail, never pass unnoticed. So does one that
    ended early because too many requests failed. One that its user stopped is judged by its requests until then."""
    by_user = any(p.get("by_user") for p in parts) and not any(p.get("stopped") and not p.get("by_user") for p in parts)
    stopped = [p["seconds"] for p in parts if p.get("stopped")]
    silent = {_zone_of(s) for s in set(sources(params)) - {p["zone"] for p in parts}}
    missing = [z for z in params["zones"] if z in silent]
    total = _values(parts)
    zones = []
    for zone in params["zones"]:
        own = [p for p in parts if _zone_of(p["zone"]) == zone]
        if own:
            zones.append(
                {
                    "zone": zone,
                    "threads": sum(p["threads"] for p in own),
                    "connect_ms": min((p["connect_ms"] for p in own if p["connect_ms"] is not None), default=None),
                    **_values(own),
                }
            )
    count = params.get("sources") or {}
    passed = not missing and (by_user or not stopped) and total["samples"] > 0 and total["error_pct"] <= MAX_ERROR_PCT
    kpis = {
        **total,
        "max_error_pct": MAX_ERROR_PCT,
        "zones": zones,
        "missing_zones": missing,
        "params": {k: params.get(k) for k in ("threads", "rampup", "duration", "path", "plan")}
        | {"zone": ", ".join(z + (f" ({count[z]})" if z in count else "") for z in params["zones"])},
    }
    if stopped:
        kpis["stopped_s"] = round(min(stopped))
    if by_user:
        kpis["stopped_by_user"] = True
    steps, pages = _steps(parts), params.get("pages") or {}
    if paths := params.get("paths"):  # several pages without a plan
        kpis["params"]["path"] = ", ".join(paths)
        kpis["by_page"] = True
        pages = {p: p for p in paths}
    for s in steps:
        if s["name"] in pages:
            s["path"] = pages[s["name"]]
    if steps:
        kpis["steps"] = steps
    return passed, kpis


def add_part(cur, run_uuid, raw, params):
    """Keep the result of one source and return merge() over all that reported so far. The caller commits."""
    part = clean_part(raw, params)
    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", ("load:" + run_uuid,))
    cur.execute(
        "INSERT INTO load_zone (run_uuid, zone, part) VALUES (%s, %s, %s::jsonb) ON CONFLICT (run_uuid, zone) DO UPDATE SET part = EXCLUDED.part",
        (run_uuid, part["zone"], json.dumps(part)),
    )
    cur.execute("SELECT part FROM load_zone WHERE run_uuid = %s", (run_uuid,))
    return merge([r[0] if isinstance(r[0], dict) else json.loads(r[0]) for r in cur.fetchall()], params)
