"""Load tests in the cloud engine of TestBalloon: address and token, zones, sealed jobs, state and results.

The user connects the engine with a token of their account; without one nothing is ever sent. Credit, terms and domain
proof are checked by the engine and TestBalloon. The engine keeps the results until this dashboard fetches them, so the
dashboard does not have to be reachable from the internet.
"""

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

import configlib
import jobseal
import loadlib
import pagelib
import planlib
import runnerq
import speclib
import steplib

DEFAULT_URL = "https://engine.testballoon.com"
PLACE_STATES = ("ready", "busy", "start", "away")
SOURCE_STATES = ("ready", "preparing", "created", "ordered", "busy")
WAITING_POLL_S = 2
ACCESS_KEY = "engine_access"  # dash_kv, not exported: a copy of the data must not carry the token along
POST_PATHS = ("/api/engine/save", "/api/engine/test", "/api/engine/delete")
ZONES_CACHE_S = 10
ACCOUNT_CACHE_S = 600
ACCOUNT_RETRY_S = 60  # also how old the answer in the settings may be
COLLECT_MAX = 8 * 1024 * 1024
COLLECT_PATHS = ("/live", "/ingest")  # what a load test delivers
# Why there is no ticket, as far as the user can do something about it; everything else is no_ticket.
TICKET_REASONS = {
    "no_credit",
    "no_subscription",
    "ownership_unverified",
    "proof_silent",
    "no_target",
    "engine_token",
    "zone_unavailable",
    "terms_missing",
    "free_used",
    "load_limit",
    "account_unavailable",
}
_TOKEN_RE = re.compile(r"tb[el]_[A-Za-z0-9]{43,64}")  # license key (tbl_) or an older token

_TOPUP_RE = re.compile(r"https://[A-Za-z0-9.-]+(:[0-9]+)?/[!-~]{0,300}")  # where minutes are bought; only named while they are on sale


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


LEVELS = ("de", "eu", "world")  # Germany, the EU outside Germany, everywhere else
PLACE_KEYS = ("provider", "level", "lat", "lon", "country", "names")
_CLOUD_RE = re.compile(r"[a-z][a-z0-9]{1,19}")
_LANG_RE = re.compile(r"[a-z]{2,3}")

_OPENER = urllib.request.build_opener(_NoRedirect)


def _keep_sources(places, before):
    """The engine names no sources for a moment, between letting one in and calling it ready: what was known stays."""
    known = {p["zone"]: p for p in before if p["state"] == "start" and "sources" in p}

    def kept(p):
        if p["state"] != "start" or "sources" in p or p["zone"] not in known:
            return p
        old = known[p["zone"]]
        coming = [s for s in old["sources"] if s != "ready"]  # the first of them are ready now
        return {**p, "sources": ["ready"] * p["ready"] + coming[max(p["ready"] - old["ready"], 0) :]}

    return [kept(p) for p in places]


def _place(row):
    """Cloud and place of a zone, as far as the engine says it in a known form: {"provider", "level", "lat", "lon", "country", "names"}."""
    out = {"provider": row["provider"]} if isinstance(row.get("provider"), str) and _CLOUD_RE.fullmatch(row["provider"]) else {}
    if row.get("level") in LEVELS:
        out["level"] = row["level"]
    lat, lon = row.get("lat"), row.get("lon")
    if type(lat) in (int, float) and type(lon) in (int, float) and abs(lat) <= 90 and abs(lon) <= 180:
        out.update(lat=lat, lon=lon)
    if isinstance(row.get("country"), str) and re.fullmatch(r"[A-Z]{2}", row["country"]):
        out["country"] = row["country"]
    names = row.get("names") if isinstance(row.get("names"), dict) else {}
    names = {k: v[:60] for k, v in names.items() if _LANG_RE.fullmatch(k) and isinstance(v, str) and v.strip() and v.isprintable()}
    return {**out, "names": names} if names else out


def _places(said):
    """State of each zone of a waiting load test, as far as the engine says it in a known form."""
    rows = said if isinstance(said, dict) else {}

    def sources(row):
        said = row.get("sources")
        known = [s for s in said if s in SOURCE_STATES][: loadlib.SOURCES_MAX] if isinstance(said, list) else []
        return {"sources": known} if known else {}

    return [
        {"zone": z, **{k: rows[z][k] for k in ("need", "ready", "state")}, **sources(rows[z])}
        for z in loadlib.in_order(filter(loadlib.is_zone, rows))
        if isinstance(rows[z], dict) and rows[z].get("state") in PLACE_STATES and all(type(rows[z].get(k)) is int for k in ("need", "ready"))
    ]


def _offer(said):
    """The smaller load test the engine asks about: {"sources": {zone: n}, "threads", "minutes", "seconds_left"}, None = no question."""
    said = said if isinstance(said, dict) else {}
    given = said.get("sources") if isinstance(said.get("sources"), dict) else {}
    sources = {z: given[z] for z in loadlib.in_order(filter(loadlib.is_zone, given)) if type(given[z]) is int and given[z] > 0}
    if not sources or len(sources) != len(given) or any(type(said.get(k)) is not int or said[k] < 0 for k in ("threads", "minutes", "seconds_left")):
        return None
    return {"sources": sources, **{k: said[k] for k in ("threads", "minutes", "seconds_left")}}


def _account_down(status, out):
    """The engine itself answered, but could not look up the account. A proxy sends no such body."""
    return status == 503 and out.get("error") == "unavailable"


def clean_url(raw):
    """A plain https origin without a trailing slash, '' for anything else."""
    url = str(raw or "").strip().rstrip("/")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return ""
    host = parts.hostname or ""
    if parts.scheme != "https" or not re.fullmatch(r"[a-z0-9.-]{1,253}", host) or len(url) > 300:
        return ""
    return url if url == f"https://{host}" + (f":{port}" if port else "") else ""


class Connection:
    """The stored address and token. The opened token stays in memory; it never leaves through a route."""

    def __init__(self, ctx):
        self._ctx = ctx
        self._lock = threading.Lock()
        self._loaded = False
        self._access = None
        self._unreadable = False

    def _db(self, sql, params=()):
        conn = self._ctx["connect"]()
        try:
            with conn, conn.cursor() as cur:
                cur.execute(sql, params)
                return cur.fetchone() if cur.description else None
        finally:
            conn.close()

    def access(self):
        """{"url", "token"} or None. Called on every request of the start dialog, so the database is read once."""
        with self._lock:
            if not self._loaded:
                row = self._db("SELECT v FROM dash_kv WHERE k = %s", (ACCESS_KEY,))
                self._access, self._unreadable = None, False
                if row:
                    try:
                        kept = json.loads(row[0])
                        self._access = {"url": kept["url"], "token": self._ctx["unseal"](kept["token"])}
                    except Exception:  # noqa: BLE001 — another DASH_CRED_KEY after a restore
                        self._unreadable = True
                self._loaded = True
            return self._access

    def state(self):
        access = self.access()
        return {"url": access["url"] if access else DEFAULT_URL, "connected": bool(access), "unreadable": self._unreadable}

    def save(self, url, token):
        """'' when stored, else a reason. A new address needs the token again, so it never goes to an address by mistake."""
        url, access = clean_url(url), self.access()
        if not url:
            return "bad_url"
        if not token and access and access["url"] == url:
            token = access["token"]
        if not _TOKEN_RE.fullmatch(token):
            return "bad_token" if token else "token_needed"
        try:
            sealed = self._ctx["seal"](token)
        except Exception:  # noqa: BLE001 — no DASH_CRED_KEY
            return "no_key"
        self._db(
            "INSERT INTO dash_kv (k, v) VALUES (%s, %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (ACCESS_KEY, json.dumps({"url": url, "token": sealed}))
        )
        self._loaded = False
        self._ctx["dlog"]("runs", "info", "engine connection saved")
        return ""

    def delete(self):
        self._db("DELETE FROM dash_kv WHERE k = %s", (ACCESS_KEY,))
        self._loaded = False
        self._ctx["dlog"]("runs", "info", "engine connection removed")


class Engine:
    """The connection to the engine, set up in the settings. A plugin may bring an engine of its own and replaces what differs there."""

    no_ticket = "engine_unavailable"  # why nothing starts when nobody answers
    zone = "nbg1"  # where runs without a choice of zones go
    job_public = ""  # its ticket brings the key along

    def __init__(self, ctx, env=None):
        env = os.environ if env is None else env
        self._ctx = ctx
        self.connection = self._connection()
        # Our own ingest inside the Docker network, for the results we fetch.
        self.own_ingest = env.get("INGEST_URL", "http://ingest:8080").rstrip("/")
        self._waits = {}  # job uuid → (zones without a free server, state of each zone, open question), of the last poll
        self._begins = {}  # job uuid → when its load begins, as soon as all its sources are ready
        self._places = {}  # what of it is stored
        self._zones = {
            "at": 0.0,
            "zones": [],
            "kinds": (),
            "max_sources": 0,
            "max_sources_zone": 1,
            "max_zones": loadlib.ZONES_MAX,
            "max_users": loadlib.USERS_PER_SOURCE,
            "providers": {},
        }
        self._account = {
            "at": 0.0,
            "next": 0.0,
            "zones": None,
            "minutes": None,
            "topup": None,
            "limit": None,
            "rates": None,
            "result": "",
        }  # last answer; zones this account may use, None = all
        self._collected = {}  # job uuid -> number of the last item; after a restart all come again, the ingest replaces them

    def _db(self, fn, *args):
        conn = self._ctx["connect"]()
        try:
            return fn(conn, *args)
        finally:
            conn.close()

    def _connection(self):
        return Connection(self._ctx)

    def _cloud(self):
        """Address and token, None while not connected."""
        access = self.connection.access() if self.connection else None
        return access if access and access["url"].startswith("https://") and access["token"] else None

    def connected(self):
        return bool(self._cloud())

    def _base(self):
        cloud = self._cloud()
        return cloud["url"] if cloud else ""

    def _delivery(self, _write_token):
        """(address, token) for the results; empty: the engine keeps them until we fetch them."""
        return "", ""

    def call(self, method, path, body=None, token="", timeout=15, limit=65536):
        """(status, dict) of the engine; (0, {}) on transport errors. No redirects."""
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        req = urllib.request.Request(self._base() + path, method=method, headers=headers, data=json.dumps(body).encode() if body is not None else None)
        try:
            with _OPENER.open(req, timeout=timeout) as resp:
                out = json.loads(resp.read(limit) or b"{}")
                return (resp.status, out) if isinstance(out, dict) else (0, {})
        except urllib.error.HTTPError as exc:
            try:
                out = json.loads(exc.read(4096) or b"{}")
            except ValueError:
                out = {}
            return exc.code, out if isinstance(out, dict) else {}
        except (OSError, ValueError):
            return 0, {}

    def ask_account(self):
        """ok | not_connected | unreachable | account_down | refused | not_supported (an engine that takes no outside dashboards).

        Keeps what comes along: the key of the domain proofs, the zones this account may use and the minutes left."""
        cloud = self._cloud()
        if not cloud:
            return "not_connected"
        status, out = self.call("GET", "/v1/account", token=cloud["token"], timeout=10)
        if status != 200 or out.get("status") != "ok":
            if _account_down(status, out):
                return "account_down"
            return {401: "refused", 403: "refused", 404: "not_supported"}.get(status, "unreachable")
        if out.get("proof_key"):
            self._db(runnerq.set_account_proof_key, out["proof_key"])
        allowed = out.get("zones")
        self._account["zones"] = [z for z in allowed if loadlib.is_zone(z)] if isinstance(allowed, list) else None
        left = out.get("minutes")
        self._account["minutes"] = left if type(left) is int and left >= 0 else None
        self._account["limit"] = out.get("load_limit")
        self._account["rates"] = out.get("load_rates")
        topup = out.get("topup")
        self._account["topup"] = topup if isinstance(topup, str) and _TOPUP_RE.fullmatch(topup) else None
        return "ok"

    def _check_account(self, now):
        """Asks the engine again once the last answer is too old."""
        if now >= self._account["next"]:
            result = self.ask_account()
            self._account.update(result=result, at=now, next=now + (ACCOUNT_CACHE_S if result == "ok" else ACCOUNT_RETRY_S))

    def _allowed(self, now):
        """The zones this account may use, None = all. Only for the dialog: the engine checks it again at every start."""
        self._check_account(now)
        return self._account["zones"]

    def state(self):
        """What the settings show: never the token. result: how the engine answered, "zones" only while this account may not
        use all of them."""
        if not self.connected():
            return self.connection.state()
        self._recheck_account()
        zones = self._account["zones"]
        return {
            **self.connection.state(),
            "result": self._account["result"],
            **({} if zones is None else {"zones": zones}),
            **self._minutes(),
            **({"topup": self._account["topup"]} if self._account["result"] == "ok" and self._account["topup"] else {}),
        }

    def _recheck_account(self):
        """An answer that is at most a minute old."""
        now = time.time()
        if now - self._account["at"] >= ACCOUNT_RETRY_S:
            self._account["next"] = 0.0
        self._check_account(now)

    def _minutes(self):
        """The load test minutes left; nothing while the last answer failed or an older engine does not say."""
        left = self._account["minutes"] if self._account["result"] == "ok" else None
        return {} if left is None else {"minutes": left}

    def change(self, path, body):
        """(HTTP status, answer) for one of POST_PATHS."""
        if path == "/api/engine/delete":
            self.connection.delete()
            self._reset()
            return 200, self.state()
        if path == "/api/engine/save":
            url, token = body.get("url"), body.get("token", "")
            reason = self.connection.save(url, token.strip()) if isinstance(url, str) and isinstance(token, str) else "bad_url"
            if reason:
                return 400, {"error": reason}
        self._reset()
        return 200, {"result": "not_connected", **self.state()}

    def _reset(self):
        """The connection changed or is checked again: nothing of before counts any more."""
        self._zones["at"] = 0.0
        self._account = {"at": 0.0, "next": 0.0, "zones": None, "minutes": None, "topup": None, "limit": None, "rates": None, "result": ""}

    def zones(self, now=None):
        """[{"zone", "ready", "on_demand", "plans", "max_sources", "sources_now"}] that can run load tests, now or once a server is
        up; [] while the engine is away. sources_now: more sources wait for a new server, an older engine does not say.

        Short cache: the start dialog and the live view ask often.
        """
        now = time.time() if now is None else now
        if not self.connected():
            return []
        if not 0 <= now - self._zones["at"] < ZONES_CACHE_S:
            status, out = self.call("GET", "/v1/zones", token=(self._cloud() or {}).get("token", ""), timeout=5)  # names and places only with the key
            rows = out.get("zones") if status == 200 and isinstance(out.get("zones"), list) else []
            allowed = self._allowed(now)

            def most(key, default, said=out):  # an engine that does not say takes one source per zone
                n = said.get(key)
                return n if type(n) is int and n >= 1 else default

            per_zone = most("max_sources_zone", 1) if allowed is None else 1  # several only with an account that may
            kinds = out.get("kinds")
            self._zones.update(
                at=now,
                kinds=tuple(kinds) if status == 200 and isinstance(kinds, list) else (),
                max_sources=most("max_sources", loadlib.ZONES_MAX),
                max_sources_zone=per_zone,
                max_zones=min(loadlib.ZONES_MAX, most("max_zones", loadlib.ZONES_MAX)),
                max_users=self._most_users(out),
                providers=self._providers(out),
                zones=[
                    {
                        "zone": z["zone"],
                        "ready": bool(z.get("ready")),
                        "on_demand": bool(z.get("on_demand")),
                        "plans": bool(z.get("plans")),
                        "max_sources": min(per_zone, most("max_sources", per_zone, z)),
                        **({"sources_now": z["sources_now"]} if type(z.get("sources_now")) is int else {}),
                        **_place(z),
                    }
                    for z in rows
                    if isinstance(z, dict) and z.get("load") and loadlib.is_zone(z.get("zone")) and (allowed is None or z["zone"] in allowed)
                ],
            )
            self._keep_places()
        return self._zones["zones"]

    def _keep_places(self):
        """Names and places stay known while the engine is away and after a zone is gone."""
        places = {z["zone"]: {k: z[k] for k in PLACE_KEYS if k in z} for z in self._zones["zones"]}
        places = {z: place for z, place in places.items() if place.get("names")}
        if places and places != self._places:
            try:
                self._db(loadlib.save_zone_places, places)
                self._places = places
            except Exception:  # noqa: BLE001 - only names; the zones themselves are there
                pass

    @staticmethod
    def _most_users(said):
        """Users of one load test: an older engine takes 500 from all sources together."""
        each = said.get("users_per_source")
        return (
            min(loadlib.BOUNDS["threads"][1], each * loadlib.ZONES_MAX * loadlib.SOURCES_MAX) if type(each) is int and each >= 1 else loadlib.USERS_PER_SOURCE
        )

    @staticmethod
    def _providers(said):
        """{cloud: sources a load test can have there}, as far as the engine limits the clouds one by one."""
        rows = said.get("providers")
        return {p: n for p, n in rows.items() if type(n) is int and _CLOUD_RE.fullmatch(p)} if isinstance(rows, dict) else {}

    def takes(self, kind):
        """Whether the engine runs this kind; an older one does not say and takes only the kinds of the core."""
        if kind in runnerq.KINDS:
            return True
        self.zones()
        return kind in self._zones["kinds"]

    def start_choice(self):
        """What the start dialog offers: the zones, how many sources, and the small tests without minutes or the minutes left."""
        zones, cost, limit = self.zones(), self._cost(), self._limit()
        return {
            "zones": zones,
            **{k: self._zones[k] for k in ("max_sources", "max_sources_zone", "max_zones", "providers")},
            "max_users": min(self._zones["max_users"], limit["users"]),
            "max_minutes": limit["minutes"],
            "rates": self._rates(),
            **cost,
        }

    def _limit(self):
        """What one load test may have at most. The engine and TestBalloon check it again."""
        return loadlib.limit(self._account["limit"])

    def _rates(self):
        """What a minute of a load test uses and how long it takes at least, by the users of each source (loadlib.rates)."""
        return loadlib.rates(self._account["rates"])

    def _cost(self):
        """The minutes left, or a plugin's {"free": {users, minutes, …}}: tests up to this size cost nothing."""
        if not self.connected():
            return {}
        self._recheck_account()
        return self._minutes()

    def _own_ticket(self, kind, domain, ask):
        """The engine asks the TestBalloon account the token belongs to."""
        cloud = self._cloud()
        if not cloud:
            return {"reason": "engine_token"}
        status, out = self.call("POST", "/v1/tickets", {"kind": runnerq.TICKET_KINDS[kind], "domain": domain, **ask}, cloud["token"])
        if status == 200 and out.get("status") == "ok" and out.get("jti") and out.get("job_public"):
            self._account["at"] = 0.0  # its minutes are reserved now
            return out
        if status in (401, 403):
            if out.get("error") == "terms_missing":
                return {"reason": "terms_missing"}
            self._account["next"] = 0.0  # the settings must not go on saying connected
            return {"reason": "engine_token"}
        if _account_down(status, out):
            return {"reason": "account_unavailable"}
        return {"reason": str(out.get("error") or "")} if status in (400, 402, 409) else None

    def start_load(self, userid, load, domain, ticket=None, extra=None):
        """Start a load test from all chosen sources at once; its run_uuid. Raises LoadError/JobError with a safe code.

        ticket: how a plugin gets the ticket, it then checks the domain itself. extra: more parameters it keeps with the run.
        """
        params = loadlib.start_params(load)
        zones = self.zones()
        if not {z["zone"] for z in zones if z["ready"] or z["on_demand"]}.issuperset(params["zones"]):
            raise loadlib.LoadError("zone_unavailable")
        used = len(loadlib.sources(params))
        most = {z["zone"]: z["max_sources"] for z in zones}
        there = loadlib.sources_by_cloud(params, {z["zone"]: z.get("provider") for z in zones})
        if (
            used > self._zones["max_sources"]
            or any(n > most[z] for z, n in (params.get("sources") or {}).items())
            or any(there.get(p, 0) > n for p, n in self._zones["providers"].items())
        ):
            raise loadlib.LoadError("many_sources")
        if params["threads"] > self._zones["max_users"]:
            raise loadlib.LoadError("many_users")
        limit = self._limit()
        if params["threads"] > limit["users"] or params["duration"] > limit["minutes"] * 60:
            raise loadlib.LoadError("load_limit")
        if not (extra or {}).get("free"):  # a small test without minutes has limits of its own
            loadlib.check_least(params, self._rates())
        params["ask"] = True  # someone is there to answer when a part of the servers does not start
        params.update(extra or {})
        new = {z["zone"]: {k: z[k] for k in PLACE_KEYS if k in z} for z in zones if z["zone"] in params["zones"]}
        new = {z: place for z, place in new.items() if place}
        if new:
            params["places"] = new  # names and places go with the run, the zone may be gone one day
        if params["plan"]:
            rec = self._db(speclib.get_spec, params["plan"])
            if not rec or rec["kind"] not in speclib.LOAD_KINDS:
                raise loadlib.LoadError("recording_notfound")
            if rec["kind"] == speclib.JMX_KIND and not {z["zone"] for z in zones if z["plans"]}.issuperset(params["zones"]):
                raise loadlib.LoadError("plan_unavailable")
            params["name"] = rec["name"]
            work = self._plan(rec, domain)
            loadlib.check_size(params, work)  # refused here, before any credit is reserved
            if "plan" in work:
                params["pages"] = planlib.pages(work["plan"], domain)
        proven = self._ctx["domain_verified"] if ticket is None else (lambda d: True)
        res = self._db(runnerq.create, "loadtest", f"https://{domain}/", params, userid, proven, True)
        state = self.dispatch(res["uuid"], ticket)
        if state != "running":
            raise loadlib.LoadError(state)
        self._ctx["mark_spec_run"](params["plan"], res["run_uuid"])
        self._ctx["dlog"]("runs", "info", "load test started", job=res["uuid"], sources=used, threads=params["threads"])
        return res["run_uuid"]

    def _plan(self, rec, domain):
        """What the job carries for a saved load test: the steps of a recording or an uploaded JMeter plan."""
        if rec["kind"] != speclib.JMX_KIND:
            return {"steps": loadlib.steps_from_har(rec["spec"], domain)}
        try:
            return {"plan": self._ctx["load_plan"](rec, domain)}
        except (planlib.PlanError, configlib.ConfigError, ValueError):
            raise loadlib.LoadError("plan_invalid") from None

    def dispatch(self, job_uuid, ticket=None, identities=None):
        """Ticket, sealed job, engine. Returns "running" or a safe code; the job is settled as failed when a step refuses.

        ticket: fn(kind, domain, ask) -> {status, ticket, jti, …} or {reason}, None without an answer. identities: logins that go along.
        """
        conn = self._ctx["connect"]()
        try:
            return self._dispatch(conn, job_uuid, ticket or self._own_ticket, identities)
        finally:
            conn.close()

    def _dispatch(self, conn, job_uuid, ticket, identities):
        dlog = self._ctx["dlog"]

        def failed(code):
            runnerq.finish(conn, job_uuid, False, code, 0)
            return code

        with conn.cursor() as cur:
            cur.execute("SELECT kind, target_url, params, run_uuid FROM runner_job WHERE uuid = %s AND status = 'queued'", (job_uuid,))
            rec = cur.fetchone()
        if not rec:
            return "not_queued"
        kind, target_url, params, run_uuid = rec
        params = params if isinstance(params, dict) else {}
        domain = runnerq.domain_of(target_url)
        ask, per_source, needed = {}, 0, 0
        if kind == "loadtest":  # credit for every source: a load test takes as long as the user chose
            per_source = loadlib.minutes(params)
            ask = {"minutes": per_source, "zones": len(loadlib.sources(params))}
            if self._rates():  # TestBalloon reserves by the users; one that does not count them does not know the field
                ask["users"] = loadlib.users_each(params)
            if params.get("name"):  # the list of used minutes shows it
                ask["name"] = str(params["name"])[:255]
        else:  # a long list of pages needs more than the usual time
            needed = pagelib.needed(kind, params)
            ask = {"minutes": math.ceil(needed / 60), "zones": 1} if needed else {}
        res = ticket(kind, domain, ask)
        if not res:
            dlog("runs", "warn", "engine job without ticket", job=job_uuid, reason="no answer")
            return failed(self.no_ticket)
        if res.get("status") != "ok" or not res.get("ticket"):
            reason = str(res.get("reason") or "")
            dlog("runs", "warn", "engine job without ticket", job=job_uuid, reason=reason[:64])
            return failed(reason if reason in TICKET_REASONS else "no_ticket")
        timeout_s = per_source * 60 or min(max(needed, self._ctx["kind_timeout_s"](kind)), int(res.get("max_minutes") or 1) * 60)
        write_token = runnerq.start_engine(conn, job_uuid, res["jti"], timeout_s)
        if not write_token:
            return "not_queued"
        if kind == "loadtest" and params.get("plan"):  # the recording or plan is read now and never kept with the job
            try:
                rec = speclib.get_spec(conn, params["plan"])
                params = {k: v for k, v in params.items() if k not in ("path", "plan", "pages", "name")} | self._plan(rec, domain)
            except (loadlib.LoadError, TypeError, KeyError):
                return failed("invalid_params")
        if kind in ("qa", "a11y", "lighthouse"):  # the runner stops in time to upload what it has
            params = {**params, "limit_s": max(60, timeout_s)}
        ingest_url, job_token = self._delivery(write_token)
        job = {
            "kind": kind,
            "target_url": target_url,
            "params": params,
            "run_uuid": run_uuid,
            "zone": self.zone,
            "ingest_url": ingest_url,
            "write_token": job_token,
        }
        identity = {"identities": identities} if identities else self._ctx["job_identity"](conn, kind, params, target_url)
        if identity:
            job["identity"] = identity
        try:
            sealed = jobseal.seal(job, jobseal.load_public(self.job_public or res["job_public"]), res["jti"])
        except (TypeError, ValueError):
            return failed("engine_rejected")
        status, out = self.call("POST", "/v1/runs", {"ticket": res["ticket"], "job": sealed})
        if status != 202 or not out.get("run_token"):
            dlog("runs", "warn", "engine refused job", job=job_uuid, status=status, error=str(out.get("error", ""))[:32])
            if out.get("error") in ("zone_unavailable", "load_limit", "load_short"):
                return failed(out["error"])
            return failed("engine_unavailable" if status in (0, 502, 503) else "engine_rejected")
        runnerq.set_engine_token(conn, job_uuid, out["run_token"])
        dlog("runs", "info", "engine job started", job=job_uuid, jti=res["jti"])
        return "running"

    def ingest_post(self, path, token, body):
        """HTTP status of our own ingest, 0 when it does not answer."""
        req = urllib.request.Request(
            self.own_ingest + path,
            data=json.dumps(body).encode(),
            method="POST",
            headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
        )
        try:
            with _OPENER.open(req, timeout=60) as resp:
                return resp.status
        except urllib.error.HTTPError as exc:
            return exc.code
        except OSError:
            return 0

    def _collect(self, job):
        """Fetch the results the engine keeps for a run and hand them to our ingest. True once nothing is left."""
        seen = self._collected.get(job["uuid"], 0)
        status, out = self.call("GET", f"/v1/runs/{job['jti']}/results?after={seen}", token=job["token"], timeout=60, limit=COLLECT_MAX)
        items = out.get("items")
        if status != 200 or not isinstance(items, list):
            return False
        token = self._db(runnerq.renew_write_token, job["uuid"]) if items else ""
        if token is None:  # settled in the meantime
            return True
        for item in items:
            if (
                not isinstance(item, dict)
                or type(item.get("n")) is not int
                or item["n"] <= seen
                or item.get("path") not in COLLECT_PATHS
                or not isinstance(item.get("body"), dict)
            ):
                return False
            if self.ingest_post(item["path"], token, item["body"]) not in (201, 400, 403):  # refused for good is not tried again
                return False
            seen = self._collected[job["uuid"]] = item["n"]
        return not out.get("more")

    def waits_for(self, job_uuid):
        """Zones in which a waiting run finds no free server; [] = it waits for something else or does not wait."""
        return self._waits.get(job_uuid, ([], [], None))[0]

    def places_of(self, job_uuid):
        """[{"zone", "need", "ready", "state"}] of a waiting load test: how many of its servers are ready and why others are not."""
        return self._waits.get(job_uuid, ([], [], None))[1]

    def offer_of(self, job_uuid):
        """The question of a load test whose servers did not all start: go on with this smaller one? None = no question."""
        return self._waits.get(job_uuid, ([], [], None))[2]

    def starts_in(self, job_uuid):
        """Seconds until the load of a test begins whose sources are all ready; None = not known or begun."""
        left = self._begins.get(job_uuid, 0) - time.time()
        return math.ceil(left) if left > 0 else None

    def go_on(self, job_uuid, sources):
        """The user takes the offer they saw, so the price is the one they agreed to. Raises LoadError."""
        offer, job = self.offer_of(job_uuid), self._db(runnerq.engine_job, job_uuid)
        if not offer or not job:
            raise loadlib.LoadError("not_asked")
        if sources != offer["sources"]:
            raise loadlib.LoadError("offer_changed")
        status, out = self.call("POST", f"/v1/runs/{job['jti']}/continue", {"sources": sources}, job["token"])
        if status != 200:
            raise loadlib.LoadError(out["error"] if out.get("error") in ("not_asked", "offer_changed") else "engine_unavailable")
        self._db(runnerq.reduce_load, job_uuid, offer["sources"], offer["threads"])
        self._waits.pop(job_uuid, None)
        self._ctx["dlog"]("runs", "info", "load test goes on with fewer sources", job=job_uuid, sources=sum(sources.values()))

    def poll_pause(self):
        """Seconds until the next poll: shorter until the load of a test begins."""
        return WAITING_POLL_S if self._waits or any(at > time.time() for at in self._begins.values()) else runnerq.HEARTBEAT_S

    def poll(self):
        """Mirror the run states of the engine; forward cancel requests. The core calls it every few seconds."""
        if not self.connected():
            return
        for job in self._db(runnerq.engine_jobs):
            if job["cancel"]:
                self.call("POST", f"/v1/runs/{job['jti']}/cancel", {}, job["token"])
            status, out = self.call("GET", f"/v1/runs/{job['jti']}", token=job["token"])
            if status != 200:
                continue
            if out.get("place"):
                self._db(loadlib.save_found_place, job["uuid"], out["place"])
            state = out.get("status")
            collected = self._collect(job)
            self._begins.pop(job["uuid"], None)
            if state == "running" and type(out.get("starts_in")) is int and 0 < out["starts_in"] <= 60:
                self._begins[job["uuid"]] = time.time() + out["starts_in"]
            waits = out.get("waiting_for")
            before = self._waits.pop(job["uuid"], ([], [], None))[1]
            if state == "queued":
                places = _keep_sources(_places(out.get("places")), before)
                self._waits[job["uuid"]] = (
                    loadlib.in_order(filter(loadlib.is_zone, waits)) if isinstance(waits, list) else [],
                    places,
                    _offer(out.get("offer")),
                )
                if places != before:
                    self._db(steplib.save_waits, job["uuid"], places)
                self._db(runnerq.engine_waiting, job["uuid"])
            elif state == "running" or (state == "done" and not collected):  # done, but the result is still to come
                self._db(runnerq.heartbeat, job["uuid"])
            elif state in ("done", "failed", "cancelled"):
                code = str(out.get("error_code") or "")
                if state == "cancelled":  # only the user stops a test; what TestBalloon ended never began
                    code = "cancelled" if job["cancel"] else "not_started"
                self._db(runnerq.finish, job["uuid"], state == "done", code, out.get("minutes"))
                self._collected.pop(job["uuid"], None)
                self._ctx["dlog"]("runs", "info", "engine job finished", job=job["uuid"], status=state, error_code=code[:32])
