# Tiny fixture site for the built-in test templates (db/spec_templates). Loopback only.
import http.server
import urllib.parse

PAGES = {
    "/": '<html><head><title>Home</title></head><body><nav><a href="/a">A</a><a href="/b">B</a></nav><main><a href="/a">a</a><a href="/contact">c</a><form action="/search"><input type="search" name="q"></form></main></body></html>',
    "/a": "<html><head><title>A</title></head><body>a</body></html>",
    "/b": "<html><head><title>B</title></head><body>b</body></html>",
    "/contact": '<html><head><title>C</title></head><body><form method="post" action="/thanks"><label>Name <input name="n"></label><label>E-Mail <input name="e"></label><label>Message <textarea name="m"></textarea></label><button>Send</button></form></body></html>',
    "/thanks": "<html><head><title>T</title></head><body>Thank you</body></html>",
    "/search": '<html><head><title>S</title></head><body><main><a href="/a">hit</a></main></body></html>',
    "/login": '<html><head><title>L</title></head><body><form method="post" action="/account"><label>Username <input name="u"></label><label>Password <input type="password" name="p"></label><button>Log in</button></form></body></html>',
    "/account": "<html><head><title>Acc</title></head><body>Log out</body></html>",
}


class H(http.server.BaseHTTPRequestHandler):
    def _s(self):
        p = urllib.parse.urlparse(self.path).path
        b = PAGES.get(p)
        self.send_response(200 if b else 404)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write((b or "nf").encode())

    do_GET = _s

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self._s()

    def log_message(self, *a):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", 8765), H).serve_forever()
