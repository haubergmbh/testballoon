"""What belongs to a website: entered pages, paired systems, monitoring and notices.

Part of the Handler in server.py; self.app is that module.
"""

import json
import time

import monitorlib
import pagelib
import runnerq
import versionlib


class SiteRequests:
    def _notice(self, fn, *args):
        try:
            code, answer = fn(*args)
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("system", "error", "notices failed", error=type(exc).__name__)
            code, answer = 500, {"error": "notice_failed"}
        self._send(code, json.dumps(answer))

    def _pages_answer(self, work):
        try:
            code, answer = work()
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "page list failed", error=type(exc).__name__)
            code, answer = 500, {"error": "pages_failed"}
        self._send(code, json.dumps(answer))

    def _pages_post(self, path, body):
        """Add or remove pages for the tests (auth and CSRF checked by do_POST)."""
        if self._refuse_read_only():
            return

        def work():
            domains = {t["domain"] for t in self.app.CONTROL.targets(self)}
            if path == "/api/pages/remove":
                urls = body.get("urls")
                urls = urls if isinstance(urls, list) else []
                return 200, {"status": "ok", "removed": self._speclib(pagelib.remove, urls, domains, self._session_userid() or "")}
            if path == "/api/pages/exclude":
                if body.get("domain") not in domains:
                    return 400, {"error": "bad request"}
                kept, refused = self._speclib(pagelib.set_excluded, body["domain"], body.get("text") or "", self._session_userid() or "")
                return 200, {"status": "ok", "exclude": kept, "refused": refused[:20]}
            if path == "/api/pages/active":
                urls = body.get("urls")
                if not isinstance(urls, list) or not isinstance(body.get("active"), bool):
                    return 400, {"error": "bad request"}
                return 200, {"status": "ok", "changed": self._speclib(pagelib.set_active, urls, body["active"], domains, self._session_userid() or "")}
            domain = body.get("domain") or ""
            if domain and domain not in domains:
                return 400, {"error": "bad request"}
            added, refused = self._speclib(pagelib.add, body.get("text") or "", domains, self._session_userid() or "", domain)
            return 200, {"status": "ok", "added": added, "refused": refused[:20]}

        self._pages_answer(work)

    def _pairing_answer(self, work):
        try:
            code, answer = work()
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("system", "error", "pairing request failed", error=type(exc).__name__)
            code, answer = 500, {"error": "pairing_failed"}
        self._send(code, json.dumps(answer))

    def _pairing_read(self, path):
        """The paired Moodles for the settings, or with their versions for the monitoring."""
        if path == versionlib.READ_PATH:
            now = int(time.time())
            self._pairing_answer(lambda: (200, {"now": now, "sites": self.app.VERSIONS.sites(now)}))
            return
        self._pairing_answer(
            lambda: (
                200,
                {
                    "pairings": self.app.PAIRINGS.listing(),
                    "choices": self.app.PAIRINGS.choices(),
                    "domains": sorted({t["domain"] for t in self.app.CONTROL.targets(self)}),
                    "add": not self.app.managed(),
                    "url": self.app.DASH_PUBLIC_URL.rstrip("/"),
                },
            )
        )

    def _pairing_post(self, path, body):
        """Create or remove a pairing code, change a setting of the website (auth and CSRF checked by do_POST)."""
        if self._refuse_read_only():
            return

        def work():
            if path == "/api/pairing/settings":
                reason = self.app.PAIRINGS.change(str(body.get("domain") or ""), body.get("name"), body.get("value"))
                return 200, {"status": "rejected", "reason": reason} if reason else {"status": "ok"}
            if path == "/api/pairing/remove":
                removed, left = self.app.PAIRINGS.remove(str(body.get("domain") or ""))
                if removed and not left:
                    for agree in self.app.PLUGINS.pairing_consents:
                        agree(self, False)
                return (200, {"status": "ok"}) if removed else (404, {"error": "not_found"})
            target = next((t for t in self.app.CONTROL.targets(self) if t["domain"] == body.get("domain")), None)
            if not target and not self.app.managed():  # the website proves it as soon as it is paired
                try:
                    target = {"domain": self.app._runner_db(runnerq.add_target, body.get("domain"), self.app.PLUGINS.limit("domains")), "target_uuid": ""}
                except runnerq.JobError as exc:
                    return 200, {"status": "rejected", "reason": str(exc)}
            if not target:
                return 400, {"error": "invalid_domain"}
            for agree in self.app.PLUGINS.pairing_consents:
                reason = agree(self, True)
                if reason:
                    return 200, {"status": "rejected", "reason": reason}
            return 200, {
                "status": "ok",
                "domain": target["domain"],
                "code": self.app.PAIRINGS.create(
                    target["domain"], target["target_uuid"], self.app.CONTROL.domain_proof(self, target["domain"]), self._session_userid() or ""
                ),
            }

        self._pairing_answer(work)

    def _monitor_answer(self, work):
        """Answer with what work() returns, or with its user-safe reason."""
        try:
            self._send(200, json.dumps(work()))
        except (monitorlib.MonitorError, runnerq.JobError) as exc:
            self._send(400, json.dumps({"error": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "monitoring request failed", error=type(exc).__name__)
            self._send(500, json.dumps({"error": "monitor_failed"}))

    def _monitor_read(self, path, one):
        if path == "/api/monitor/history":
            self._monitor_answer(lambda: self.app._runner_db(monitorlib.history, one("uuid"), one("range", "day")))
            return
        limits = self.app.monitor_limits()
        # The domains are only needed to add a check; a plugin may have to ask elsewhere, so the poll leaves them out.
        self._monitor_answer(
            lambda: {
                "checks": self.app._runner_db(monitorlib.overview, limits, self.app.monitor_kinds()),
                "now": int(time.time()),
                "max": limits["monitor_checks"],
                "intervals": [i for i in monitorlib.INTERVALS if i >= monitorlib.shortest(limits)],
                **({"domains": [t["domain"] for t in self.app.CONTROL.targets(self)]} if one("domains") else {}),
            }
        )

    def _monitor_post(self, path, body):
        """Change the checks of the website monitoring. Only domains of this dashboard, proven at that moment."""
        if self._refuse_read_only():
            return
        uuid = str(body.get("uuid") or "")

        def work():
            if path == "/api/monitor/delete":
                self.app._runner_db(monitorlib.delete, uuid)
            elif path == "/api/monitor/pause":
                if body.get("paused") is not True:
                    self.app.monitor_prove(self, self.app._runner_db(monitorlib.domain_of_check, uuid))
                self.app._runner_db(monitorlib.pause, uuid, body.get("paused") is True)
            elif uuid:
                self.app._runner_db(monitorlib.change, uuid, body, self.app.monitor_limits(), self.app.monitor_kinds())
            else:
                domain = runnerq.normalize_domain(body.get("domain"))
                if not domain or domain not in [t["domain"] for t in self.app.CONTROL.targets(self)]:
                    raise runnerq.JobError("ownership_unverified")
                return {
                    "status": "ok",
                    "uuid": self.app._runner_db(
                        monitorlib.add,
                        domain,
                        body,
                        self.app.monitor_limits(),
                        self._session_userid() or "",
                        lambda d: self.app.monitor_prove(self, d),
                        self.app.monitor_kinds(),
                    ),
                }
            return {"status": "ok", "uuid": uuid}

        self._monitor_answer(work)
