"""Settings of the tests, stored credentials, time zone and registration.

Part of the Handler in server.py; self.app is that module.
"""

import json
import time

import configlib
import loadlib
import monitorlib
import registerlib
import runnerq
import weeklylib


class SettingsRequests:
    def _timezone(self):
        """The time zone chosen in the general settings, '' = that of the profile or the browser."""
        try:
            return self.app._runner_db(self.app._timezone_read)
        except Exception:  # noqa: BLE001 - the page must load without it
            return ""

    def _places(self):
        """Names and places of the load test zones, as the engine named them last."""
        try:
            return self.app._runner_db(loadlib.read_zone_places)
        except Exception:  # noqa: BLE001 - the page must load without it
            return {}

    def _timezone_post(self, body):
        """Choose the time zone (auth and CSRF checked by do_POST); '' = automatic."""
        if self._refuse_read_only():
            return
        name = body.get("timezone")
        if not isinstance(name, str) or name and not self.app.known_timezone(name):
            self._send(400, json.dumps({"error": "invalid_timezone"}))
            return
        try:
            self.app._runner_db(self.app._timezone_write, name)
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "time zone write failed", error=type(exc).__name__)
            self._send(500, json.dumps({"error": "write_failed"}))
            return
        self._send(200, json.dumps({"status": "ok", "timezone": name}))

    def _weekly(self):
        """The weekly test and what it may be set to. available = False: a plugin brings schedules of its own."""
        if not self.app.weekly_available():
            self._send(200, json.dumps({"available": False}))
            return
        db = self.app._runner_db
        self._send(
            200,
            json.dumps(
                {
                    "available": True,
                    "now": int(time.time()),
                    "plan": db(weeklylib.get),
                    "domains": [t["domain"] for t in self.app.CONTROL.targets(self)],
                    "specs": db(weeklylib.specs),
                    "kinds": list(weeklylib.KINDS),
                }
            ),
        )

    def _weekly_post(self, path, body):
        """Save or delete the weekly test (auth and CSRF checked by do_POST)."""
        if self._refuse_read_only():
            return
        if not self.app.weekly_available():
            self._send(404, json.dumps({"error": "not_found"}))
            return
        db = self.app._runner_db
        if path == "/api/weekly/delete":
            db(weeklylib.delete)
        else:
            try:
                row = weeklylib.clean(body, [t["domain"] for t in self.app.CONTROL.targets(self)], db(weeklylib.specs))
            except weeklylib.Invalid as exc:
                self._send(400, json.dumps({"error": "invalid_" + str(exc)}))
                return
            db(weeklylib.save, row, self._session_userid())
        self.app.dlog("runs", "info", "weekly test " + path.rsplit("/", 1)[1] + "d")
        self._send(200, json.dumps({"status": "ok"}))

    def _registration_post(self, path, body):
        """Registration of this dashboard and the consent to anonymous usage data."""
        if self._refuse_read_only():
            return
        if not self.app.DASH_REGISTER_URL or (self.app.managed() and path != "/api/registration/usage"):
            self._send(404, json.dumps({"error": "not_found"}))
            return
        if path == "/api/registration/usage":
            self.app._runner_db(registerlib.set_usage, body.get("on") is True, time.time())
            res = {"status": "ok"}
        elif path == "/api/registration/delete":
            res = self.app._runner_db(registerlib.unregister, self.app.register_call)
        else:
            res = self.app._runner_db(registerlib.register, self.app.register_call, body, self.app.this_system(self.headers.get("Host", "")), time.time())
        self._send(200, json.dumps(res))

    def _config_post(self, path, body, remote=None):
        """The settings + credential endpoints (auth and CSRF checked by do_POST). Read-only sessions only read.

        remote: a second copy a plugin keeps elsewhere. Reads merge it with the local rows (local wins); writes go there
        first and are stored here only on its ok. A read it cannot answer for now is {"error", "offline": True}.
        Its write methods return None for ok, else the (status, body) to answer.
        """
        if path not in self.app.CONFIG_READ_PATHS and self._refuse_read_only():
            return
        by = str(self._session_userid() or "")
        try:
            if path == "/api/sqa-config/read":
                code, out = self._config_read(body, remote, by)
            elif path == "/api/sqa-config/write":
                code, out = self._config_write(body, remote, by)
            elif path == "/api/sqa-cred/list":
                code, out = self._cred_list(remote, by)
            elif path == "/api/sqa-cred/write":
                code, out = self._cred_write(body, remote, by)
            else:
                code, out = self._cred_delete(body, remote, by)
        except configlib.ConfigError as exc:
            code, out = 200, {"status": "rejected", "reason": str(exc)}
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "sqa config failed", path=path, error=type(exc).__name__)
            code, out = 500, {"error": "config_failed"}
        self._send(code, json.dumps(out))

    def _config_read(self, body, remote, by):
        kind = str(body.get("kind") or "")
        target = str(body.get("target_uuid") or "")
        if kind not in configlib.KINDS or not configlib.valid_target(target):
            return 400, {"error": "bad_kind"}
        local = self._speclib(configlib.get_setting, target, kind)
        if remote:
            res = remote.read(by, kind, target)
            if res.get("offline") and local and kind != configlib.PARAMDIM:
                config = {**configlib.shape(local[0], local[1]), "target_domain": ""}
                return 200, {"config": config, "meta": self._page_meta(kind), "offline": True}  # to look at, not to save
            if "error" in res:
                return 502, res
            config = res["config"]
            if local and kind != configlib.PARAMDIM:
                config = {**configlib.shape(local[0], local[1]), "target_domain": config.get("target_domain", "")}
            return 200, {"config": config, "meta": {**res["meta"], **self._page_meta(kind)}}
        if kind == configlib.PARAMDIM:
            dims = (local[0] or {}).get("dimensions") if local else None
            source = "unset" if dims is None else ("override" if dims else "off")
            return 200, {"config": {"dimensions": dims or [], "preset": [], "source": source}, "meta": {}}
        config = {**configlib.shape(local[0] if local else {}, local[1] if local else False), "target_domain": ""}
        return 200, {"config": config, "meta": {**configlib.local_meta(kind), **self._page_meta(kind)}}

    def _page_meta(self, kind):
        """Up to how many pages this edition finds by itself; 1 = none."""
        return {"max_pages": min(configlib.MAX_PAGES, self.app.PLUGINS.limit("crawl_pages"))} if kind in configlib.PAGES_DEFAULT else {}

    def _config_write(self, body, remote, by):
        kind = str(body.get("kind") or "")
        target = str(body.get("target_uuid") or "")
        config = body.get("config")
        if kind not in configlib.KINDS or not configlib.valid_target(target):
            return 400, {"error": "bad_kind"}
        if not isinstance(config, dict):
            return 400, {"error": "config object required"}
        password = ""
        if kind == configlib.PARAMDIM:
            dims = configlib.normalize_dims(config)
            entry = None if dims is None else {"dimensions": dims}
        else:
            entry, errors = configlib.normalize(kind, config, managed=bool(remote))
            if errors:
                return 200, {"status": "invalid", "errors": errors}
            password = str(config.get("password") or "")
            if password and not self.app.DASH_CRED_KEY:
                raise configlib.ConfigError("cred_key_missing")
        refused = remote and remote.write(by, kind, config, target)
        if refused:
            return refused
        if entry is None:
            self._speclib(configlib.delete_setting, target, kind)
        else:
            self._speclib(configlib.put_setting, target, kind, entry, password, self.app.DASH_CRED_KEY, by)
        self.app.dlog("data", "info", "sqa config saved", kind=kind)
        return 200, {"status": "ok"}

    def _cred_list(self, remote, by):
        sets = {c["label"]: c for c in self._speclib(configlib.list_creds)}
        offline = False
        if remote:
            found = remote.creds(by)
            offline = isinstance(found, dict) and bool(found.get("offline"))
            if "error" in found and not offline:
                return 502, found
            sets = {**{c["label"]: c for c in ([] if offline else found)}, **sets}
        # The remote side resolves the accounts of its tests itself, so None: no website is missing there.
        sets = {k: {**c, "domain": c.get("domain") or (None if remote else "")} for k, c in sets.items()}
        return 200, {
            "sets": [sets[k] for k in sorted(sets)],
            "sites": sorted({t["domain"] for t in self.app.CONTROL.targets(self)}),
            "limit": self.app.PLUGINS.limit("accounts"),
            **({"offline": True} if offline else {}),
        }

    def _cred_write(self, body, remote, by):
        label = str(body.get("label") or "")
        username = str(body.get("username") or "")
        password = str(body.get("password") or "")
        target_app = str(body.get("target_app") or "")
        domain = runnerq.normalize_domain(body.get("domain"))
        # The remote side decides the login app types itself; locally the runner's built-in recipes.
        errors = configlib.cred_errors(label, username, target_app, password, login_apps=None if remote else configlib.LOGIN_APPS)
        stored = {c["label"]: c for c in self._speclib(configlib.list_creds)}
        if not domain:
            errors["domain"] = "invalid" if body.get("domain") else "required"
        elif not password and stored.get(label, {}).get("domain", "") not in ("", domain):
            errors["password"] = "required"  # a stored password never moves to another website
        if errors:
            return 200, {"status": "invalid", "errors": errors}
        limit = self.app.PLUGINS.limit("accounts")
        if limit is not None and label not in stored and len(stored) >= limit:
            raise configlib.ConfigError("cred_limit")
        if password and not self.app.DASH_CRED_KEY:
            raise configlib.ConfigError("cred_key_missing")
        refused = remote and remote.cred_write(by, label, username, password, target_app)
        if refused:
            return refused
        self._speclib(configlib.put_cred, label, username, target_app, password, self.app.DASH_CRED_KEY, by, domain)
        self._speclib(monitorlib.cred_changed, label)
        self.app.dlog("data", "info", "sqa cred set saved", label=label)
        return 200, {"status": "ok"}

    def _cred_delete(self, body, remote, by):
        label = str(body.get("label") or "")
        if not configlib.valid_label(label):
            return 400, {"error": "bad_label"}
        refused = remote and remote.cred_delete(by, label)
        if refused:
            return refused
        self._speclib(configlib.delete_cred, label)
        return 200, {"status": "ok"}
