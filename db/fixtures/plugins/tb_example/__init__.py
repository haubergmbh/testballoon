"""Reference plugin for contracts v2, v3 and v17: own table, write route, page, slot, job,
public routes, login provider and a kind of run with its own runner. Test data only, never shipped."""

import json

PLUGIN = {"name": "tb_example", "api": 17}


def _notes(ctx, sql, params=()):
    conn = ctx["connect"]()
    try:
        with conn, conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.fetchall()
    finally:
        conn.close()


class ExampleKind:
    area = ticket = "security"
    timeout_s = 600
    label = {"de": "Beispiel", "en": "Example"}

    def params(self, body):
        if body.get("mode") == "bad":
            import runnerq  # noqa: PLC0415 — a core module

            raise runnerq.JobError("invalid_params")
        return {"mode": "gentle"}


def register(api):
    ctx = api.context
    api.feature("example")
    api.table("tb_example_note", secret="token")
    if api.service != "dashboard":
        return

    def read(h, query):
        if not h._session():
            h._send(401, json.dumps({"error": "not authenticated"}))
            return
        h._send(200, json.dumps({"notes": [r[0] for r in _notes(ctx, "SELECT note FROM tb_example_note ORDER BY id")]}))

    def write(h, body):
        if h._session_read_only():
            h._send(403, json.dumps({"error": "read_only"}))
            return
        note = str(body.get("note") or "").strip()[:200]
        if not note:
            h._send(400, json.dumps({"error": "note required"}))
            return
        _notes(ctx, "INSERT INTO tb_example_note (note, token) VALUES (%s, 'secret-token') RETURNING id", [note])
        h._send(200, json.dumps({"status": "ok"}))

    api.page("/example")
    api.route("GET", "/api/example/notes", read)
    api.route("POST", "/api/example/notes", write)

    def ping(h, query):
        h._send(200, json.dumps({"pong": (query.get("n") or [""])[0]}))

    def echo(h, raw):
        h._send(200, json.dumps({"bytes": len(raw)}))

    api.runner_kind("example_scan", ExampleKind())
    api.job("note", 15, lambda: _notes(ctx, "INSERT INTO tb_example_note (note) VALUES ('from job') RETURNING id"))
    api.public_route("GET", "/api/public/example/ping", ping)
    api.public_route("POST", "/api/public/example/echo", echo)
    api.login_provider(lambda domain, role: f"token-{role}" if domain == "ok.example.com" else None)
