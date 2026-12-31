"""One request of the website monitoring: reachable, how fast, which certificate, text on the page.

Every resolved address is checked before the connection, which then goes to exactly that address. Redirects are followed
only on the same host. Failures are short reason codes, never the text of an error. Stdlib only.

open_page can keep cookies and submit a form, for the checks of a plugin; a form goes to the monitored host only and is sent once.
"""

import html
import http.client
import socket
import ssl
import threading
import time
from urllib.parse import urlencode, urljoin, urlsplit

import ailib
import runnerq

TOTAL_S = 10
CONNECT_S = 5
MAX_BYTES = 256 * 1024
MAX_REDIRECTS = 5
HEADERS = {"User-Agent": "TestBalloon-Monitor", "Accept": "text/html,*/*;q=0.8", "Accept-Encoding": "identity", "Connection": "close"}
REASONS = ("dns", "blocked", "connect", "timeout", "certificate", "status", "redirect", "text")


class Failed(Exception):
    """The request failed; str() is one of REASONS."""


def _ssl_context():
    return ssl.create_default_context()


def _lookup(host):
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise Failed("dns") from None
    return list(dict.fromkeys(i[4][0] for i in infos))


def _connect(host, public_only, deadline):
    """A TLS socket to a checked address of the host."""
    ips = _lookup(host)
    try:
        for ip in ips:
            ailib.check_address(ip, "https", public_only)
    except ailib.AiError:
        raise Failed("blocked") from None
    sock, reason = None, "connect"
    for ip in ips:
        left = deadline - time.monotonic()
        if left <= 0:
            break
        try:
            sock = socket.create_connection((ip, 443), timeout=min(CONNECT_S, left))
            break
        except TimeoutError:
            reason = "timeout"
        except OSError:
            reason = "connect"
    if sock is None:
        raise Failed(reason)
    try:
        sock.settimeout(max(0.1, deadline - time.monotonic()))
        return _ssl_context().wrap_socket(sock, server_hostname=host)
    except ssl.SSLCertVerificationError:
        reason = "certificate"
    except TimeoutError:
        reason = "timeout"
    except (OSError, ValueError):
        reason = "connect"
    sock.close()
    raise Failed(reason)


def _certificate(sock):
    cert = sock.getpeercert() or {}
    try:
        return tuple(int(ssl.cert_time_to_seconds(cert[k])) for k in ("notBefore", "notAfter"))
    except (KeyError, ValueError):
        return None


def _keep_cookies(jar, headers):
    """The site only ever talks to itself here, so name and value are enough."""
    for line in headers.get_all("Set-Cookie") or []:
        pair, *attributes = line.split(";")
        name, _, value = pair.strip().partition("=")
        if not name or len(pair) > 4096:
            continue
        if any(a.strip().lower() == "max-age=0" for a in attributes) or value in ("", "deleted"):
            jar.pop(name, None)
        elif name in jar or len(jar) < 50:
            jar[name] = value


def _request(url, public_only, deadline, max_bytes, jar=None, form=None, page=""):
    """(status, location, body, charset, certificate, seconds until the answer began) of one request without redirects.

    form = fields to POST, coming from the address `page`; jar = cookies, updated by the answer.
    """
    parts = urlsplit(url)
    host = parts.hostname
    start = time.monotonic()
    sock = _connect(host, public_only, deadline)
    late = threading.Event()

    def stop():
        # A server that sends a byte now and then never runs into the socket timeout.
        late.set()
        try:
            socket.socket.shutdown(sock, socket.SHUT_RDWR)
        except OSError:
            pass

    timer = threading.Timer(max(0.1, deadline - time.monotonic()), stop)
    timer.daemon = True
    conn = http.client.HTTPSConnection(host, 443)
    conn.sock = sock
    conn.auto_open = 0  # never reconnect by name
    try:
        timer.start()
        cert = _certificate(sock)
        headers = {**HEADERS, **({"Cookie": "; ".join(f"{k}={v}" for k, v in jar.items())} if jar else {})}
        if form is not None:
            headers.update({"Content-Type": "application/x-www-form-urlencoded", "Origin": f"https://{host}", "Referer": page})
        conn.request(
            "GET" if form is None else "POST",
            (parts.path or "/") + ("?" + parts.query if parts.query else ""),
            body=None if form is None else urlencode(form),
            headers=headers,
        )
        resp = conn.getresponse()
        if jar is not None:
            _keep_cookies(jar, resp.headers)
        seconds = time.monotonic() - start
        body = b""
        while max_bytes and len(body) < max_bytes and (chunk := resp.read1(min(65536, max_bytes - len(body)))):
            body += chunk
        if late.is_set():
            raise Failed("timeout")
        return resp.status, resp.getheader("Location") or "", body, resp.headers.get_content_charset() or "utf-8", cert, seconds
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise Failed("timeout" if late.is_set() or isinstance(exc, TimeoutError) else "connect") from None
    finally:
        timer.cancel()
        conn.close()
        sock.close()


def _text(body, charset):
    try:
        return body.decode(charset, "replace")
    except LookupError:
        return body.decode("utf-8", "replace")


def same_site(url, domain):
    return runnerq.domain_of(url) == domain and url.isascii() and not any(c <= " " for c in url)


def join(url, target):
    try:
        return urljoin(url, target).split("#")[0]
    except ValueError:
        raise Failed("redirect") from None


def open_page(out, domain, url, public_only, max_bytes, jar=None, form=None, page=""):
    """Request url and follow its redirects. (address, text) of the page at the end; out gets status, cert and time.

    form = fields to POST, filled in on the address `page`; jar = {} keeps the cookies.
    """
    deadline = time.monotonic() + TOTAL_S
    for _ in range(MAX_REDIRECTS + 1):
        status, location, body, charset, cert, took = _request(url, public_only, deadline, max_bytes, jar, form, page)
        out.update(status=status, cert=cert or out["cert"], ms=round((out["ms"] or 0) + took * 1000))
        if status not in (301, 302, 303, 307, 308) or not location:
            break
        url = join(url, location)
        # 307 and 308 repeat the POST: a form is sent once and to its own address only.
        if not same_site(url, domain) or form is not None and status in (307, 308):
            raise Failed("redirect")
        form = None
    else:
        raise Failed("redirect")
    if not 200 <= status < 300:
        raise Failed("status")
    return url, _text(body, charset)


def measure(work):
    """Result of a check: {"ok", "ms", "status", "reason", "cert"}. work(out) raises Failed; ms = until the answers began,
    cert = (from, until) in Unix seconds or None."""
    out = {"ok": False, "ms": None, "status": None, "reason": "", "cert": None}
    try:
        work(out)
        out["ok"] = True
    except Failed as exc:
        out["reason"] = str(exc)
    return out


def need_text(text, contains):
    if contains and contains not in text and contains not in html.unescape(text):
        raise Failed("text")


def probe(domain, path, contains="", public_only=True):
    """Open one page."""

    def work(out):
        url = f"https://{domain}{path}"
        if not same_site(url, domain):  # an imported path could otherwise change the host
            raise Failed("blocked")
        need_text(open_page(out, domain, url, public_only, MAX_BYTES if contains else 0)[1], contains)

    return measure(work)


def check_proof(domain, token, public_only=True):
    """True = the domain serves the proof, False = it answers without it, None = no usable answer.

    token: the accepted values, separated by a space."""
    unknown = False
    for path in runnerq.PROOF_PATHS:
        try:
            status, _, body, _, _, _ = _request(f"https://{domain}/{path}", public_only, time.monotonic() + TOTAL_S, 1024)
        except Failed:
            unknown = True
            continue
        if status == 200 and runnerq.proof_matches(body.decode("utf-8", "replace"), token.split()):
            return True
        unknown = unknown or status >= 500
    return None if unknown else False
