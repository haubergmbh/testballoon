"""Runner job queue + local domain proof.

The dashboard owns the queue: it creates jobs, hands them to the runner over the internal API, counts how many
run at once and settles them. The runner never touches the DB. Every function takes an open psycopg2
connection and commits its own writes. The ingest uses token_job() to accept a per-run write token.
"""

import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import uuid as uuidlib

import pagelib

KINDS = ("qa", "a11y", "lighthouse", "basecheck", "loadtest")
OPEN = ("queued", "running")
MAX_CONCURRENCY = 4
DEFAULT_TIMEOUT_S = 15 * 60
HEARTBEAT_S = 5  # also how soon a running job learns that it was stopped
STALE_AFTER_S = 60
CONTACT_LOST_S = 300
URL_MAX = 2048
PARAMS_MAX = 2_000_000  # characters of a job's parameters, long page lists included
VERIFY_CACHE_S = 600
PROOF_SILENT_S = 7 * 86400  # so long a domain without a usable answer stays proven on the lists; a start needs a fresh proof anyway
PROOF_RETRY_S = 60
PROOF_FILE = "tb-uuid.txt"
# Where the proof may be served: the file, or the plugin of the paired Moodle or WordPress.
PROOF_PATHS = (PROOF_FILE, "local/testballoon/proof.php", "?testballoon=proof")
ERROR_CODES = (
    "interrupted",
    "timeout",
    "cancelled",
    "module_failed",
    "private_network",
    "upload_failed",
    "invalid_params",
    "target_unreachable",
    "stalled",
    "no_ticket",
    "engine_unavailable",
    "engine_rejected",
    "not_started",
    "source_lost",
    "no_capacity",
    "account_unavailable",
    "engine_token",
    "zones_mismatch",
    "zone_unavailable",
    "load_limit",
    "load_short",
    "terms_missing",
    "part_missing",
    "no_credit",
    "no_subscription",
    "ownership_unverified",
    "proof_silent",
    "no_target",
)
# Runner kinds → kinds of a ticket for the engine. The basic check counts as a security run.
TICKET_KINDS = {"qa": "qa", "a11y": "accessibility", "lighthouse": "lighthouse", "basecheck": "security", "loadtest": "performance"}

_DOMAIN_RE = re.compile(r"^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$")
_JOB_COLS = "uuid, kind, status, target_url, params, run_uuid, created_by, cancel_requested, error_code, created_at, started_at, finished_at, minutes"
# An engine job counts as queued until its runner started: only then heartbeat_at moves past started_at.
_WAITING = "(status = 'running' AND engine_token IS NOT NULL AND started_at = heartbeat_at)"
# A load test of our engine that ends before it was sent there costs nothing; the own runner never counts minutes.
_FREE = "CASE WHEN kind = 'loadtest' AND (params->'zones' @> '[\"local\"]') IS NOT TRUE THEN 0 END"
# For the same reason such a job has no start of its own yet, or never had one.
_SHOWN_COLS = _JOB_COLS.replace(" status,", f" CASE WHEN {_WAITING} THEN 'queued' ELSE status END,").replace(
    " started_at,", " CASE WHEN engine_jti <> '' AND started_at = heartbeat_at THEN NULL ELSE started_at END,"
)


class JobError(Exception):
    """A queue operation was refused; str() is a short, user-safe reason code."""


def _hash(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _row(rec):
    d = dict(zip([c.strip() for c in _JOB_COLS.split(",")], rec))
    for k in ("created_at", "started_at", "finished_at"):
        d[k] = int(d[k].timestamp()) if d.get(k) else None
    if isinstance(d.get("params"), str):
        d["params"] = json.loads(d["params"])
    return d


# --- domain proof -------------------------------------------------------------------------------------------


def normalize_domain(domain):
    """Lower-case host name, or '' when it is not a plain public DNS name (no IPs, ports, paths)."""
    d = str(domain or "").strip().lower().rstrip(".")
    if not _DOMAIN_RE.match(d):
        return ""
    if re.fullmatch(r"\d+|0x[0-9a-f]*", d.rpartition(".")[2]):
        return ""  # "127.1" and "0x7f.0.0.1" are addresses for the resolver
    try:
        ipaddress.ip_address(d)
        return ""
    except ValueError:
        return d


def domain_of(url):
    """The host of an https URL, '' when the URL is not https or has userinfo/port tricks."""
    from urllib.parse import urlsplit

    u = str(url or "").strip()
    if len(u) > URL_MAX:
        return ""
    try:
        parts = urlsplit(u)
    except ValueError:
        return ""
    if parts.scheme != "https" or parts.username or parts.password or parts.port not in (None, 443):
        return ""
    return normalize_domain(parts.hostname or "")


def _proof_key(conn):
    """The dashboard's own HMAC key for domain proofs, generated once and kept in dash_kv."""
    with conn.cursor() as cur:
        cur.execute("INSERT INTO dash_kv (k, v) VALUES ('proof_key', %s) ON CONFLICT (k) DO NOTHING", (secrets.token_hex(32),))
        cur.execute("SELECT v FROM dash_kv WHERE k = 'proof_key'")
        key = cur.fetchone()[0]
    conn.commit()
    return key


def set_account_proof_key(conn, key):
    """Keep the key of the account that comes with a license: all dashboards of the account
    then ask for the same value. It stays when the license ends, a proven domain must not get lost."""
    if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{64}", key):
        return
    with conn.cursor() as cur:
        cur.execute("INSERT INTO dash_kv (k, v) VALUES ('account_proof_key', %s) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v", (key,))
    conn.commit()


def proof_tokens(conn, domain):
    """Every value that proves the domain here: the one of the account first, then the one of this dashboard."""
    d = normalize_domain(domain)
    if not d:
        raise JobError("invalid_domain")
    own = _proof_key(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT v FROM dash_kv WHERE k = 'account_proof_key'")
        rec = cur.fetchone()
    conn.commit()
    return [hmac.new(key.encode(), d.encode(), hashlib.sha256).hexdigest()[:40] for key in ([rec[0]] if rec else []) + [own]]


def proof_token(conn, domain):
    """The value the user places at https://<domain>/tb-uuid.txt (40 hex chars)."""
    return proof_tokens(conn, domain)[0]


def proof_matches(body, tokens):
    """True when one line of the body is one of the values: several dashboards or accounts may share the file."""
    lines = [line.strip().encode() for line in str(body or "").splitlines()]
    return any([hmac.compare_digest(line, token.encode()) for line in lines for token in tokens if token])


def _within_limit(conn, domain, limit):
    if limit is None:
        return
    with conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM dash_target WHERE domain <> %s AND verified_at IS NOT NULL", (domain,))
        if cur.fetchone()[0] >= limit:
            raise JobError("domain_limit")


def add_target(conn, domain, limit=None):
    """Remember a domain that has no proof yet; its normalized name."""
    d = normalize_domain(domain)
    if not d:
        raise JobError("invalid_domain")
    _within_limit(conn, d, limit)
    with conn.cursor() as cur:
        cur.execute("INSERT INTO dash_target (domain) VALUES (%s) ON CONFLICT DO NOTHING", (d,))
    conn.commit()
    return d


def check_proof(conn, domain, fetch, now, limit=None, keep=True):
    """Fetch the proof and record the result. fetch(url) -> (status, body) and must not follow redirects.

    limit: with this many other proven domains the domain is refused before anything is asked or stored.
    keep: an unknown domain is remembered also without a proof. False where a mere start asks.
    Without a usable answer (outage, update) the result is False too, but an earlier proof is not taken back, so the domain
    comes back by itself. An answer without the proof takes it back at once.
    """
    d = normalize_domain(domain)
    if not d:
        raise JobError("invalid_domain")
    _within_limit(conn, d, limit)
    expected = proof_tokens(conn, d)
    ok = silent = False
    for path in PROOF_PATHS:
        try:
            status, body = fetch(f"https://{d}/{path}")
            ok = status == 200 and proof_matches(body, expected)
            silent = silent or status == 0 or status == 429 or status >= 500
        except Exception:  # noqa: BLE001 — fail closed on any transport error.
            silent = True
        if ok:
            break
    with conn.cursor() as cur:
        if ok or keep:
            cur.execute("INSERT INTO dash_target (domain) VALUES (%s) ON CONFLICT DO NOTHING", (d,))
        cur.execute(
            "UPDATE dash_target SET verified_at = CASE WHEN %s THEN to_timestamp(%s) WHEN %s AND verified_at > to_timestamp(%s) THEN verified_at END,"
            " checked_at = to_timestamp(%s) WHERE domain = %s",
            (ok, now, silent, now - PROOF_SILENT_S, now, d),
        )
    conn.commit()
    return ok


def domain_verified(conn, domain, fetch, now, limit=None):
    """True when the domain proved ownership within VERIFY_CACHE_S, else re-checks (fail-closed)."""
    d = normalize_domain(domain)
    if not d:
        return False
    with conn.cursor() as cur:
        cur.execute("SELECT extract(epoch FROM verified_at) FROM dash_target WHERE domain = %s", (d,))
        rec = cur.fetchone()
    if rec and rec[0] is not None and now - float(rec[0]) < VERIFY_CACHE_S:
        return True
    return check_proof(conn, d, fetch, now, limit, keep=False)


def proven_targets(conn, fetch, now):
    """The domains with a valid proof, looked for again when it is older than VERIFY_CACHE_S. A domain that gave no usable
    answer is asked once a minute only, so that an outage does not hold up every page."""
    out = []
    for t in list_targets(conn):
        seen, asked = t["verified_at"], t["checked_at"] or 0
        if not seen or (now - seen >= VERIFY_CACHE_S and asked > seen and now - asked < PROOF_RETRY_S):
            continue
        if domain_verified(conn, t["domain"], fetch, now):
            out.append(t["domain"])
    return out


def proof_kept(conn, domain):
    """True when the domain was proven and gave no usable answer since."""
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM dash_target WHERE domain = %s AND verified_at < checked_at", (normalize_domain(domain),))
        return cur.fetchone() is not None


def remove_target(conn, domain):
    """Forget a domain and its proof; runs and settings stay. True when it was there."""
    with conn.cursor() as cur:
        cur.execute("DELETE FROM dash_target WHERE domain = %s", (normalize_domain(domain),))
        hit = cur.rowcount
    conn.commit()
    return bool(hit)


def with_tokens(conn, targets):
    """The targets plus their proof content. It is no secret: the user publishes it at the domain."""
    return [{**t, "token": proof_token(conn, t["domain"])} for t in targets]


def list_targets(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT domain, extract(epoch FROM verified_at), extract(epoch FROM checked_at), verified_at < checked_at FROM dash_target ORDER BY domain")
        return [
            {"domain": r[0], "verified_at": int(r[1]) if r[1] else None, "checked_at": int(r[2]) if r[2] else None, **({"silent": True} if r[3] else {})}
            for r in cur.fetchall()
        ]


# --- jobs ---------------------------------------------------------------------------------------------------


def create(conn, kind, target_url, params, created_by, verified, cloud=False, more_kinds=()):
    """Queue a job. `verified(domain)` is the domain-proof gate (called here so no path can skip it).

    cloud: it goes to an engine, the runner of this dashboard must not take it.
    more_kinds: kinds of plugins that are allowed now.
    """
    if kind not in KINDS and kind not in more_kinds:
        raise JobError("invalid_kind")
    domain = domain_of(target_url)
    if not domain:
        raise JobError("invalid_url")
    if not isinstance(params, dict) or len(json.dumps(params)) > PARAMS_MAX:
        raise JobError("invalid_params")
    if not verified(domain):
        raise JobError("proof_silent" if proof_kept(conn, domain) else "ownership_unverified")
    job_uuid, run_uuid = str(uuidlib.uuid4()), str(uuidlib.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO runner_job (uuid, kind, target_url, params, run_uuid, created_by, engine_jti) VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s)",
            (job_uuid, kind, str(target_url).strip(), json.dumps(params), run_uuid, str(created_by)[:64], "" if cloud else None),
        )
    conn.commit()
    return {"uuid": job_uuid, "run_uuid": run_uuid}


def list_jobs(conn, limit=50):
    with conn.cursor() as cur:
        cur.execute(f"SELECT {_SHOWN_COLS} FROM runner_job ORDER BY created_at DESC, id DESC LIMIT %s", (max(1, min(int(limit), 200)),))
        return [_row(r) for r in cur.fetchall()]


def stats(conn):
    """Open jobs now and settled jobs of the last 24 hours (runner page)."""
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT count(*) FILTER (WHERE status = 'running' AND {_WAITING} IS NOT TRUE), "
            f"count(*) FILTER (WHERE status = 'queued' OR {_WAITING}), "
            "count(*) FILTER (WHERE status = 'done' AND finished_at > now() - interval '24 hours'), "
            "count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '24 hours') "
            "FROM runner_job"
        )
        return dict(zip(("running", "queued", "done_24h", "failed_24h"), cur.fetchone()))


def contact_state(age_s):
    """Traffic light for the time since the runner's last sign of life (None = never)."""
    if age_s is None or age_s > CONTACT_LOST_S:
        return "down"
    return "ok" if age_s <= STALE_AFTER_S else "warn"


def by_run(conn, run_uuid):
    """The job that writes this run, or None."""
    with conn.cursor() as cur:
        cur.execute(f"SELECT {_SHOWN_COLS} FROM runner_job WHERE run_uuid = %s", (str(run_uuid),))
        rec = cur.fetchone()
    return _row(rec) if rec else None


def cancel(conn, job_uuid):
    """Queued → cancelled at once; running → flagged, the runner stops it at the next heartbeat, within HEARTBEAT_S."""
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET status = 'cancelled', error_code = 'cancelled', finished_at = now(), "
            f"minutes = {_FREE} WHERE uuid = %s AND status = 'queued'",
            (job_uuid,),
        )
        if cur.rowcount:
            conn.commit()
            return "cancelled"
        cur.execute("UPDATE runner_job SET cancel_requested = true WHERE uuid = %s AND status = 'running'", (job_uuid,))
        hit = cur.rowcount
    conn.commit()
    return "cancelling" if hit else None


def effective_concurrency(limit):
    """How many jobs may run at once: the limit of the edition (None = no limit), at most MAX_CONCURRENCY."""
    return MAX_CONCURRENCY if limit is None else max(1, min(limit, MAX_CONCURRENCY))


def claim(conn, limit, timeout_s=DEFAULT_TIMEOUT_S, kinds=KINDS):
    """Hand the oldest queued job of these kinds to the runner, if fewer than `limit` of them run. Returns (job, write_token) or None.

    Serialised by a transaction-level advisory lock so two claims can never exceed the limit.
    """
    token = secrets.token_urlsafe(32)
    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(hashtext('runner_job_claim'))")
        # Jobs at our engine (engine_jti set) are neither for this runner nor do they use up its places.
        cur.execute("SELECT count(*) FROM runner_job WHERE status = 'running' AND engine_jti IS NULL AND kind = ANY(%s)", (list(kinds),))
        if cur.fetchone()[0] >= limit:
            conn.commit()
            return None
        cur.execute(
            "SELECT id, kind, params FROM runner_job WHERE status = 'queued' AND engine_jti IS NULL AND kind = ANY(%s) ORDER BY created_at, id LIMIT 1",
            (list(kinds),),
        )
        rec = cur.fetchone()
        if not rec:
            conn.commit()
            return None
        timeout_s = pagelib.timeout(rec[1], rec[2], timeout_s)
        cur.execute(
            "UPDATE runner_job SET status = 'running', started_at = now(), heartbeat_at = now(), "
            "deadline = now() + make_interval(secs => %s), token_hash = %s WHERE id = %s "
            f"RETURNING {_JOB_COLS}",
            (int(timeout_s), _hash(token), rec[0]),
        )
        job = _row(cur.fetchone())
    conn.commit()
    job["timeout_s"] = int(timeout_s)
    return job, token


def waiting_line(conn, limit, kinds=KINDS):
    """{uuid: {"place", "behind"}} of the jobs that wait because `limit` jobs of these kinds run already.

    place: 1 = next; behind: kind of the job that runs longest. Same order and places as claim().
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT uuid, kind, status FROM runner_job WHERE status IN ('queued', 'running') AND engine_jti IS NULL "
            "AND kind = ANY(%s) ORDER BY coalesce(started_at, created_at), created_at, id",
            (list(kinds),),
        )
        rows = cur.fetchall()
    running = [r for r in rows if r[2] == "running"]
    waiting = [r for r in rows if r[2] == "queued"][max(0, limit - len(running)) :]
    return {str(r[0]): {"place": i, "behind": running[0][1]} for i, r in enumerate(waiting, 1)} if running else {}


def heartbeat(conn, job_uuid):
    """Keep a running job alive. Returns {'cancel': bool} or None when the job is no longer running."""
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET heartbeat_at = now() WHERE uuid = %s AND status = 'running' RETURNING cancel_requested, deadline < now()", (job_uuid,)
        )
        rec = cur.fetchone()
    conn.commit()
    if not rec:
        return None
    return {"cancel": bool(rec[0] or rec[1])}


def finish(conn, job_uuid, ok, error_code="", minutes=None):
    """Settle a running job (done/failed/cancelled) and revoke its write token. minutes: what a load test was charged, if known."""
    minutes = minutes if type(minutes) is int and 0 <= minutes < 2**31 else None
    code = error_code if error_code in ERROR_CODES else ("" if ok else "module_failed")
    status = "done" if ok else ("cancelled" if code == "cancelled" else "failed")
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET status = %s, error_code = %s, finished_at = now(), token_hash = NULL, "
            "engine_token = NULL, minutes = CASE WHEN kind = 'loadtest' THEN "
            "CASE WHEN params->>'free' = 'true' AND %s::int IS NOT NULL THEN 0 ELSE %s::int END END "
            "WHERE uuid = %s AND status IN ('queued', 'running')",
            (status, "" if ok else code, minutes, minutes, job_uuid),
        )
        hit = cur.rowcount
    conn.commit()
    return bool(hit)


def fail_interrupted(conn):
    """At dashboard start: jobs still running were interrupted. No automatic restart."""
    with conn.cursor() as cur:
        # Engine jobs keep running at the engine; the poller settles them.
        cur.execute(
            "UPDATE runner_job SET status = 'failed', error_code = 'interrupted', finished_at = now(), "
            "token_hash = NULL WHERE engine_token IS NULL AND (status = 'running' OR status = 'queued' AND engine_jti = '')"
        )
        n = cur.rowcount
    conn.commit()
    return n


def reap_stale(conn):
    """Fail running jobs whose heartbeat stopped (3 intervals) or that ran far past their deadline."""
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET status = 'failed', error_code = CASE WHEN deadline < now() - interval '2 minutes' "
            "THEN 'timeout' ELSE 'stalled' END, finished_at = now(), token_hash = NULL WHERE status = 'running' AND "
            "(heartbeat_at < now() - make_interval(secs => %s) OR deadline < now() - interval '2 minutes')",
            (STALE_AFTER_S,),
        )
        n = cur.rowcount
    conn.commit()
    return n


def start_engine(conn, job_uuid, jti, timeout_s=DEFAULT_TIMEOUT_S):
    """Queued job → running at the engine. Returns its per-run write token, or None if it was not queued."""
    token = secrets.token_urlsafe(32)
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET status = 'running', started_at = now(), heartbeat_at = now(), "
            "deadline = now() + make_interval(secs => %s), token_hash = %s, engine_jti = %s "
            "WHERE uuid = %s AND status = 'queued'",
            (int(timeout_s), _hash(token), str(jti), job_uuid),
        )
        hit = cur.rowcount
    conn.commit()
    return token if hit else None


def engine_waiting(conn, job_uuid):
    """The engine still queues this job: its time limit counts from the real start. Also its sign of life."""
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET deadline = now() + (deadline - started_at), started_at = now(), "
            "heartbeat_at = now() WHERE uuid = %s AND status = 'running' AND engine_token IS NOT NULL",
            (job_uuid,),
        )
    conn.commit()


def renew_write_token(conn, job_uuid):
    """A fresh write token for the results the dashboard fetched from the engine; the old one ends. None = not running."""
    token = secrets.token_urlsafe(32)
    with conn.cursor() as cur:
        cur.execute("UPDATE runner_job SET token_hash = %s WHERE uuid = %s AND status = 'running'", (_hash(token), job_uuid))
        hit = cur.rowcount
    conn.commit()
    return token if hit else None


def set_engine_token(conn, job_uuid, engine_token):
    with conn.cursor() as cur:
        cur.execute("UPDATE runner_job SET engine_token = %s WHERE uuid = %s AND status = 'running'", (str(engine_token), job_uuid))
    conn.commit()


def engine_jobs(conn):
    """Running engine jobs to poll: [{'uuid', 'jti', 'token', 'cancel'}]."""
    with conn.cursor() as cur:
        cur.execute("SELECT uuid, engine_jti, engine_token, cancel_requested FROM runner_job WHERE status = 'running' AND engine_token IS NOT NULL ORDER BY id")
        return [{"uuid": r[0], "jti": r[1], "token": r[2], "cancel": bool(r[3])} for r in cur.fetchall()]


def reduce_load(conn, job_uuid, sources, threads):
    """A load test goes on with fewer sources; what was asked for stays under "asked" to start the same test again."""
    several = {z: n for z, n in sources.items() if n > 1}
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE runner_job SET params = (params - 'sources') || jsonb_build_object('asked', jsonb_build_object("
            "'zones', params->'zones', 'sources', COALESCE(params->'sources', '{}'::jsonb), 'threads', params->'threads')) || %s::jsonb "
            "WHERE uuid = %s AND status = 'running'",
            (json.dumps({"zones": list(sources), "threads": threads, **({"sources": several} if several else {})}), job_uuid),
        )
    conn.commit()


def engine_job(conn, job_uuid):
    with conn.cursor() as cur:
        cur.execute("SELECT engine_jti, engine_token FROM runner_job WHERE uuid = %s AND status = 'running' AND engine_token IS NOT NULL", (job_uuid,))
        r = cur.fetchone()
    return {"jti": r[0], "token": r[1]} if r else None


def token_job(conn, token):
    """The running job a per-run write token belongs to: {'uuid','run_uuid','kind','origin','params'} or None (ingest auth)."""
    t = str(token or "")
    if len(t) < 20 or len(t) > 200:
        return None
    with conn.cursor() as cur:
        cur.execute(
            "SELECT j.uuid, j.run_uuid, j.kind, s.origin, j.params FROM runner_job j "
            "LEFT JOIN run_start s ON s.run_uuid = j.run_uuid "
            "WHERE j.token_hash = %s AND j.status = 'running'",
            (_hash(t),),
        )
        rec = cur.fetchone()
    if not rec:
        return None
    return {
        "uuid": rec[0],
        "run_uuid": rec[1],
        "kind": rec[2],
        "origin": rec[3] or "manual",
        "params": rec[4] if isinstance(rec[4], dict) else json.loads(rec[4] or "{}"),
    }
