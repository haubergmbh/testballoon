"""Start, cancel and delete runs, the saved tests and ignored findings.

Part of the Handler in server.py; self.app is that module.
"""

import json
import time

import accesslib
import configlib
import ignorelib
import langpack
import loadlib
import monitorlib
import planlib
import rundelete
import runnerq
import speclib
import spectemplates


class RunRequests:
    def _ignore(self, fn, *args):
        """Answer with the result of an ignorelib function: {status: ok, result} or {status: failed, reason}."""
        try:
            self._send(200, json.dumps({"status": "ok", "result": self._speclib(fn, *args)}))
        except ignorelib.IgnoreError as exc:
            self._send(200, json.dumps({"status": "failed", "reason": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "ignored findings failed", error=type(exc).__name__)
            self._send(500, json.dumps({"error": "ignore_failed"}))

    def _run_delete(self, body):
        if self._refuse_read_only():
            return
        if body.get("confirm") is not True:
            self._run_deletion(rundelete.preview, body.get("runs"), plugins=self.app.PLUGINS.run_data)
            return
        suites = {runner: kind for kind, runner in self.app.LOCAL_RUN_KINDS.items()} | {"loadtest": "load"}
        res = self._run_deletion(rundelete.delete, body.get("runs"), self._local_email() or "managed", suites=suites, plugins=self.app.PLUGINS.run_data)
        if res:
            self.app.dlog("runs", "info", "runs deleted", count=res["deleted"], by=self._session_userid())

    def _run_deletion(self, fn, *args, **kwargs):
        """Answer with the result of a rundelete function: {status: ok, result} or {status: failed, reason}."""
        try:
            res = self._speclib(fn, *args, **kwargs)
        except rundelete.DeleteError as exc:
            self._send(200, json.dumps({"status": "failed", "reason": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "deleting runs failed", error=type(exc).__name__)
            self._send(500, json.dumps({"error": "delete_failed"}))
        else:
            self._send(200, json.dumps({"status": "ok", "result": res}))
            return res
        return None

    def _speclib(self, fn, *args, **kwargs):
        """Run one speclib function on a fresh connection (it commits its own writes)."""
        return self.app._speclib(fn, *args, **kwargs)

    def _runner_post(self, path, body):
        """Local runner jobs + domain proofs (auth + CSRF checked by do_POST)."""
        if not self.app.runner_enabled():
            self._send(404, json.dumps({"error": "runner_unavailable"}))
            return
        if path not in self.app.RUNNER_READ_PATHS and self._refuse_read_only():
            return
        try:
            if path == "/api/runner/jobs":
                # The list never carries params: they hold the test and login data.
                labels = {name: obj.label for name, obj in self.app.PLUGINS.runner_kinds(licensed=False).items()}
                jobs = [
                    {k: v for k, v in j.items() if k != "params"} | ({"label": labels[j["kind"]]} if j["kind"] in labels else {})
                    for j in self.app._runner_db(runnerq.list_jobs)
                ]
                self._send(
                    200,
                    json.dumps(
                        {
                            "jobs": jobs,
                            "runner": self.app.runner_status(time.time()),
                            "concurrency": runnerq.effective_concurrency(self.app.PLUGINS.limit("parallel_runs")),
                        }
                    ),
                )
                return
            if path == "/api/target/list":
                if body.get("fresh") is True:  # a start dialog: old proofs are looked for again, so an outage shows before the start
                    self.app.proven_domains()
                self._send(
                    200,
                    json.dumps(
                        {
                            "targets": self.app._runner_db(lambda c: runnerq.with_tokens(c, runnerq.list_targets(c))),
                            "file": runnerq.PROOF_FILE,
                            "limit": self.app.PLUGINS.limit("domains"),
                        }
                    ),
                )
                return
            if path in ("/api/target/token", "/api/target/verify", "/api/target/remove"):
                domain = runnerq.normalize_domain(body.get("domain"))
                if not domain:
                    self._send(400, json.dumps({"error": "invalid_domain"}))
                    return
                if path == "/api/target/remove":
                    ok = self.app._runner_db(runnerq.remove_target, domain)
                    self.app._runner_db(monitorlib.forget_domain, domain)  # its monitoring rests until the domain is proven again
                    self.app.dlog("runs", "info", "domain removed", domain=domain, ok=ok)
                    self._send(200 if ok else 404, json.dumps({"status": "ok"} if ok else {"error": "not_found"}))
                    return
                if path == "/api/target/token":
                    self._send(200, json.dumps({"domain": domain, "file": runnerq.PROOF_FILE, "token": self.app._runner_db(runnerq.proof_token, domain)}))
                    return
                ok = self.app._runner_db(runnerq.check_proof, domain, self.app.proof_fetch, time.time(), self.app.PLUGINS.limit("domains"))
                if ok:
                    self.app._runner_db(lambda c: monitorlib.proved(c, domain, " ".join(runnerq.proof_tokens(c, domain))))
                self.app.dlog("runs", "info", "domain proof checked", domain=domain, ok=ok)
                silent = not ok and self.app._runner_db(runnerq.proof_kept, domain)
                self._send(200, json.dumps({"domain": domain, "verified": ok, **({"silent": True} if silent else {})}))
                return
            if path == "/api/runner/cancel":
                res = self.app._runner_db(runnerq.cancel, str(body.get("uuid") or ""))
                self._send(200 if res else 404, json.dumps({"status": res} if res else {"error": "not_found"}))
                return
            self._send(200, json.dumps(self.app.CONTROL.runner_start(self, body)))
        except runnerq.JobError as exc:
            self._send(400, json.dumps({"error": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("runs", "error", "runner op failed", detail=str(exc)[:200])
            self._send(500, json.dumps({"error": "db error"}))

    def _local_run_post(self, path, body):
        """The run endpoints of the sections, answered by the local runner. A run's id is its run_uuid."""
        try:
            if path == "/api/run/list":
                kinds = self.app.section_kinds()
                can = lambda kind: self._access().can(accesslib.area_of(kind))  # noqa: E731
                jobs = self.app._runner_db(runnerq.list_jobs)
                lines = self.app.waiting_lines() if any(j["status"] == "queued" for j in jobs) else {}
                # Which test runs is told only to those who may see its section.
                lines = {uuid: {"place": x["place"], "behind": kinds.get(x["behind"], "") if can(x["behind"]) else ""} for uuid, x in lines.items()}
                runs = [
                    {
                        "task_uuid": j["run_uuid"],
                        "kind": kinds[j["kind"]],
                        "status": self.app.LOCAL_RUN_STATES[j["status"]],
                        "created": j["created_at"],
                        "error_code": j["error_code"],
                        "cancelling": bool(j["cancel_requested"]),
                        "waiting_for": self.app.waits_for(j),
                        "offer": bool(self.app.open_offer(j)),
                        "minutes": j["minutes"],
                        "line": lines.get(j["uuid"]),
                        **self.app.what_runs(j),
                    }
                    for j in jobs
                    if j["kind"] in kinds and can(j["kind"])
                ]
                self._send(200, json.dumps({"runs": runs}))
                return
            if path in ("/api/run/status", "/api/run/cancel"):
                job = self.app._runner_db(runnerq.by_run, str(body.get("task_uuid") or ""))
                if not job:
                    self._send(404, json.dumps({"error": "not_found"}))
                elif path == "/api/run/status":
                    self._send(
                        200,
                        json.dumps(
                            {
                                "task_status": self.app.LOCAL_RUN_STATES[job["status"]],
                                "terminal": job["status"] not in runnerq.OPEN,
                                "ok": job["status"] == "done",
                                "error_code": job["error_code"],
                                "minutes": job["minutes"],
                            }
                        ),
                    )
                elif res := self.app._runner_db(runnerq.cancel, job["uuid"]):  # a running one stops a few seconds later
                    self._send(200, json.dumps({"status": res, "task_uuid": job["run_uuid"]}))
                else:
                    self._send(200, json.dumps({"status": "rejected", "reason": "not_cancellable"}))
                return
            if path == "/api/run-set/start":
                self._send(200, json.dumps(self.app.local_run_set(str(body.get("target_url") or ""), self._session_userid())))
                return
            kind = str(body.get("kind") or "")
            if kind not in self.app.run_kinds() and kind != "performance":
                raise runnerq.JobError("invalid_kind")
            if kind == "performance" and isinstance(body.get("load"), dict) and body["load"].get("zones"):
                if body.get("confirm") is not True:
                    raise runnerq.JobError("confirm_missing")
                engine, target = self.app.cloud_engine(), str(body.get("target_url") or "").strip()
                if not engine:
                    raise runnerq.JobError("zone_unavailable")
                run_uuid = engine.start_load(self._session_userid(), body["load"], runnerq.domain_of(target if "://" in target else "https://" + target))
                self._send(200, json.dumps({"status": "queued", "task_uuid": run_uuid, "kind": kind}))
                return
            res = self.app.CONTROL.runner_start(
                self,
                {
                    "kind": self.app.run_kinds().get(kind, "loadtest"),
                    "target_url": body.get("target_url"),
                    "spec_uuid": body.get("spec_uuid"),
                    "load": body.get("load"),
                    "suite": body.get("suite"),
                    "shots": body.get("shots"),
                    "pages": body.get("pages"),
                    "cred": body.get("cred"),
                    **{k: body[k] for k in ("mode", "confirm") if k in body},
                },
            )
            self._send(200, json.dumps({"status": "queued", "task_uuid": res["run_uuid"], "kind": kind}))
        except (runnerq.JobError, loadlib.LoadError) as exc:
            self._send(200, json.dumps({"status": "rejected", "reason": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("runs", "error", "local run op failed", detail=str(exc)[:200])
            self._send(500, json.dumps({"error": "db error"}))

    def _spec_post(self, path, body):
        """The test library endpoints (auth + CSRF already checked by do_POST)."""
        userid = self._session_userid()
        if path not in self.app.SPEC_READ_PATHS and self._refuse_read_only():
            return
        try:
            if path == "/api/spec/list":
                specs = self._speclib(speclib.list_specs, archived=bool(body.get("archived")), load=body.get("kind") == speclib.LOAD_KIND)
                self._send(200, json.dumps({"specs": specs}))
                return
            if path == "/api/spec/templates":
                self._send(200, json.dumps({"templates": spectemplates.list_templates(langpack.pick(body.get("lang")))}))
                return
            if path == "/api/spec/import":
                spec_uuid = self._speclib(speclib.save, str(body.get("name") or ""), str(body.get("spec") or ""), "imported", userid)
                self.app.dlog("data", "info", "spec imported", spec_uuid=spec_uuid)
                self._send(200, json.dumps({"status": "ok", "spec_uuid": spec_uuid}))
                return
            if path == "/api/spec/plan":
                out = self._speclib(planlib.save, self.app.DASH_CRED_KEY, str(body.get("name") or ""), body.get("jmx"), body.get("files") or [], userid)
                self.app.dlog("data", "info", "load plan uploaded", spec_uuid=out["spec_uuid"])
                self._send(200, json.dumps({"status": "ok", **out}))
                return
            spec = str(body.get("spec_uuid") or "")
            if not spec:
                self._send(400, json.dumps({"error": "spec_uuid required"}))
                return
            if path == "/api/spec/run":
                self._send(200, json.dumps(self.app.CONTROL.spec_start(self, spec)))
                return
            if path == "/api/spec/export":
                rec = self._speclib(speclib.get_spec, spec)
                if not rec or rec["kind"] == speclib.JMX_KIND:  # sealed; the user has the file
                    self._send(404, json.dumps({"error": "sqaspec_notfound"}))
                    return
                self._send(200, json.dumps({"name": rec["name"], "kind": rec["kind"], "target": rec["target"], "spec": rec["spec"]}))
                return
            if path == "/api/spec/duplicate":
                new = self._speclib(speclib.duplicate, spec, userid, langpack.pick(body.get("lang")))
                ok = new is not None
                self._send(200 if ok else 404, json.dumps({"status": "ok", "spec_uuid": new} if ok else {"error": "sqaspec_notfound"}))
                return
            if path == "/api/spec/update":
                ids = body.get("identities")
                ok = self._speclib(
                    speclib.update,
                    spec,
                    name=body.get("name") if isinstance(body.get("name"), str) else None,
                    description=body.get("description") if isinstance(body.get("description"), str) else None,
                    ids=ids if isinstance(ids, list) else None,
                    screenshots=body.get("screenshots") if isinstance(body.get("screenshots"), bool) else None,
                )
            else:
                fn = {"/api/spec/delete": speclib.archive, "/api/spec/restore": speclib.restore, "/api/spec/purge": speclib.purge}[path]
                ok = self._speclib(fn, spec)
                if ok:
                    self.app.dlog("data", "info", "spec " + path.rsplit("/", 1)[1], spec_uuid=spec)
            self._send(200 if ok else 404, json.dumps({"status": "ok"} if ok else {"error": "sqaspec_notfound"}))
        except planlib.PlanError as exc:
            self._send(200, json.dumps({"status": "rejected", "reason": exc.code, "names": exc.names}))
        except configlib.ConfigError as exc:
            self._send(200, json.dumps({"status": "rejected", "reason": str(exc)}))
        except speclib.SpecError as exc:
            self._send(400, json.dumps({"error": "customspec_invalid", "reason": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "spec op failed", detail=str(exc)[:200])
            self._send(500, json.dumps({"error": "db error"}))
