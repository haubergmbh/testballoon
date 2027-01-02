"""Requests to the AI provider of the user, and comparisons of runs.

Part of the Handler in server.py; self.app is that module.
"""

import json
import secrets
import types

import ailib
import aiprompts
import comparelib
import configlib
import ignorelib
import langpack
from resultqueries import RUN_COLS


class AiRequests:
    def _ai_ready(self):
        """An AI provider is set up and this session may use it (its use costs the user money)."""
        if self._session_read_only():
            return False
        try:
            return bool(self._speclib(ailib.ready))
        except Exception:  # noqa: BLE001 - the page must load without it
            return False

    def _ai_state(self):
        """Whether the stored AI provider answered at its last use."""
        try:
            entry, key = self._speclib(ailib.load, self.app.DASH_CRED_KEY, self.app.managed())
        except ailib.AiError:
            return {"works": False, "failed": False}
        except configlib.ConfigError:  # a key that cannot be read any more
            return {"works": False, "failed": True}
        return self.app.CHECKS.state("ai", [entry, key])

    def _ai_use(self, entry, key, call):
        """call() asks the provider; remembers whether it answered."""
        try:
            res = call()
        except ailib.AiError as exc:
            if str(exc) != "ai_declined":  # the provider did answer
                self.app.CHECKS.note("ai", [entry, key], False)
            raise
        self.app.CHECKS.note("ai", [entry, key], True)
        return res

    def _ai_post(self, path, body):
        """AI provider: save, test, remove, evaluate a run (auth and CSRF checked by do_POST)."""
        if self._refuse_read_only():
            return
        public_only = self.app.managed()
        by = str(self._session_userid() or "")
        locked, failed = False, ""
        try:
            if path == "/api/ai/delete":
                self._speclib(ailib.delete)
                self._send(200, json.dumps({"status": "ok"}))
                return
            if path == "/api/ai/connection":
                errors = self._speclib(ailib.save, body, self.app.DASH_CRED_KEY, public_only, by)
                self._send(200, json.dumps({"status": "invalid", "errors": errors} if errors else {"status": "ok"}))
                return
            if path == "/api/ai/prompts":
                self._speclib(aiprompts.save_prompt, str(body.get("area") or ""), body.get("text"), by)
                self._send(200, json.dumps({"status": "ok"}))
                return
            locked = self.app.AI_LOCK.acquire(blocking=False)
            if not locked:
                raise ailib.AiError("ai_busy")
            run = str(body.get("run") or "")
            ailib.begin("" if path == "/api/ai/test" else "run:" + run)
            if path == "/api/ai/test":
                entry, key, _, errors = self._speclib(ailib.resolve, body, self.app.DASH_CRED_KEY, public_only)
                if errors:
                    self._send(200, json.dumps({"status": "invalid", "errors": errors}))
                    return
                answer = {"status": "ok", "ms": self._ai_use(entry, key, lambda: ailib.test_connection(entry, key, public_only))}
            else:
                answer = self._ai_evaluate(run, langpack.pick(body.get("lang")), public_only)
            self._ai_unlock()  # before the answer: the next request may follow at once
            locked = False
            self._send(200, json.dumps(answer))
        except (ailib.AiError, configlib.ConfigError) as exc:
            failed = str(exc)
            self.app.dlog("ai", "warn", "ai request failed", path=path, reason=failed)
            self._send(200, json.dumps({"status": "failed", "reason": str(exc)}))
        except Exception as exc:  # noqa: BLE001
            failed = "ai_failed"
            self.app.dlog("ai", "error", "ai request failed", path=path, error=type(exc).__name__)
            self._send(500, json.dumps({"error": "ai_failed"}))
        finally:
            if locked:
                self._ai_unlock(failed)

    def _ai_evaluate(self, run_uuid, lang, public_only):
        entry, key = self._speclib(ailib.load, self.app.DASH_CRED_KEY, public_only)
        run = self._run_by_uuid(run_uuid)
        findings = self._findings(run_uuid)
        if not run or "error" in run or not isinstance(findings, list):
            raise ailib.AiError("ai_no_run")
        ailib.step("prompt")
        extra = self._ai_instructions(run.get("suite"), lang)
        short = "ai_chat" in self.app.PLUGINS.public()["features"]  # there the reader can ask for the details
        res = self._ai_use(entry, key, lambda: ailib.evaluate(entry, key, run, findings, public_only, lang, self._ai_secrets(), extra, short))
        stored = self._speclib(aiprompts.add_eval, run_uuid, "evaluate", res, "dash-" + secrets.token_hex(16))
        self.app.dlog("ai", "info", "run evaluated", run=run_uuid, tokens_in=res["tokens_in"], tokens_out=res["tokens_out"])
        return {"status": "ok", "verdict": res["verdict"], "eval": stored}

    def _ai_unlock(self, failed=""):
        ailib.end(failed)
        self.app.AI_LOCK.release()

    def _ai_instructions(self, suite, lang):
        return self._speclib(aiprompts.instructions, suite, self.app.PLUGINS.ai_template, lang)

    def _ai_secrets(self):
        """Test passwords, longest first: they must not reach the provider, even when a failed step quotes one."""
        stored = self._speclib(configlib.export_secrets, self.app.DASH_CRED_KEY) if self.app.DASH_CRED_KEY else []
        return sorted({x["password"] for x in stored if len(x.get("password") or "") >= 4}, key=len, reverse=True)  # plans carry none

    def _ai_guard(self, what, work, job):
        """Answer one AI request for an Enterprise plugin: only the user, one at a time, errors as a reason.

        work(entry, key, public_only) returns the fields of the reply; job is its name for GET /api/ai/progress.
        """
        if self._refuse_read_only():
            return
        public_only = self.app.managed()
        locked, failed = self.app.AI_LOCK.acquire(blocking=False), ""
        try:
            if not locked:
                raise ailib.AiError("ai_busy")
            ailib.begin(job)
            entry, key = self._speclib(ailib.load, self.app.DASH_CRED_KEY, public_only)
            code, answer = 200, {"status": "ok", **work(entry, key, public_only)}
        except (ailib.AiError, configlib.ConfigError) as exc:
            failed = str(exc)
            self.app.dlog("ai", "warn", what + " failed", reason=failed)
            code, answer = 200, {"status": "failed", "reason": str(exc)}
        except Exception as exc:  # noqa: BLE001
            failed = "ai_failed"
            self.app.dlog("ai", "error", what + " failed", error=type(exc).__name__)
            code, answer = 500, {"error": "ai_failed"}
        finally:
            if locked:
                self._ai_unlock(failed)
        self._send(code, json.dumps(answer, default=str))  # after the lock: the next request may follow at once

    def _ai_answer(self, what, answer, job=""):
        """Let a plugin ask the user's AI provider. answer(ai) returns the reply; the key stays in the core.

        job: what it is about, e.g. "finding:12"; the page asks GET /api/ai/progress for it.
        ai: complete(system, messages, quick=False) → {summary_md, model, tokens_in, tokens_out}, instructions(suite, lang), secrets (words
        to scrub), run(uuid), findings(uuid), store(run_uuid, mode, fields, finding_id) → id.
        """

        def work(entry, key, public_only):
            def complete(system, messages, quick=False):
                text, tokens_in, tokens_out = self._ai_use(
                    entry, key, lambda: ailib.complete(entry, key, system, messages, public_only, ailib.EVAL_TIMEOUT, quick)
                )
                self.app.dlog("ai", "info", what + " answered", tokens_in=tokens_in, tokens_out=tokens_out)
                return {"summary_md": text, "model": entry["model"], "tokens_in": tokens_in, "tokens_out": tokens_out}

            def run(run_uuid):
                found = self._run_by_uuid(run_uuid)
                if not found or "error" in found:
                    raise ailib.AiError("ai_no_run")
                return found

            def findings(run_uuid):
                found = self._findings(run_uuid)
                if not isinstance(found, list):
                    raise ailib.AiError("ai_no_run")
                return found

            def store(run_uuid, mode, fields, finding_id=None):
                return self._speclib(aiprompts.add_eval, run_uuid, mode, fields, "dash-" + secrets.token_hex(16), finding_id)

            def instructions(suite, lang):
                ailib.step("prompt")  # a plugin asks for them when it writes the question
                return self._ai_instructions(suite, lang)

            return answer(
                types.SimpleNamespace(complete=complete, run=run, findings=findings, store=store, secrets=self._ai_secrets(), instructions=instructions)
            )

        self._ai_guard(what, work, job)

    def _ai_compare(self, compare_uuid, evaluate):
        """Evaluate a saved comparison for the Enterprise plugin and store the answer.

        evaluate(entry, key, compare, runs, findings, public_only, secrets) returns the sqa_ai_eval fields; runs and findings
        are in the order of the comparison, compare["instructions"] are the user's own ones by language. The optional
        field context (the question sent) makes follow-up questions possible.
        """

        def work(entry, key, public_only):
            compare = self._speclib(comparelib.get_compare, compare_uuid)
            if not compare or compare["hidden"]:
                raise ailib.AiError("ai_no_compare")
            runs = [self._run_by_uuid(u) for u in compare["run_uuids"]]
            findings = [self._findings(u) for u in compare["run_uuids"]]
            if not all(r and "error" not in r and not r.get("hidden") for r in runs) or not all(isinstance(f, list) for f in findings):
                raise ailib.AiError("ai_runs_missing")
            ailib.step("prompt")
            compare["instructions"] = {x: self._ai_instructions(compare["section"], x) for x in langpack.LANGS}
            res = self._ai_use(entry, key, lambda: evaluate(entry, key, compare, runs, findings, public_only, self._ai_secrets()))
            stored = self._speclib(comparelib.add_eval, compare_uuid, "dash-" + secrets.token_hex(16), res)
            self.app.dlog("ai", "info", "comparison evaluated", compare=compare_uuid, tokens_in=res["tokens_in"], tokens_out=res["tokens_out"])
            return {"verdict": res["verdict"], "eval": stored}

        self._ai_guard("comparison evaluation", work, "compare:" + compare_uuid)

    def _compare_read(self, path, section, compare_uuid, include_hidden):
        """Saved comparisons of a section, or one of them, each with the summaries of its runs."""
        try:
            if path == "/api/compare/list":
                if section not in comparelib.SECTIONS:
                    self._send(400, json.dumps({"error": "bad_section"}))
                    return
                items = self._speclib(comparelib.list_compares, section, include_hidden)
            else:
                one = self._speclib(comparelib.get_compare, compare_uuid or "")
                if not one:
                    self._send(404, json.dumps({"error": "not_found"}))
                    return
                items = [one]
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "comparisons read failed", error=type(exc).__name__)
            self._send(500, json.dumps({"error": "compare_failed"}))
            return
        uuids = sorted({u for c in items for u in c["run_uuids"]})
        rows = (
            self._select(f"SELECT DISTINCT ON (run_uuid) {RUN_COLS} FROM qa_runs WHERE run_uuid = ANY(%s) ORDER BY run_uuid, created_at DESC", [uuids])
            if uuids
            else []
        )
        if not isinstance(rows, list):
            self._send(500, json.dumps({"error": "compare_failed"}))
            return
        rows = [ignorelib.adjust_run(r) for r in rows]
        for c in items:
            c["created_at"], c["updated_at"] = c["created_at"].isoformat(), c["updated_at"].isoformat()
            for e in c["evals"] if isinstance(c["evals"], list) else []:
                e["created_at"] = e["created_at"].isoformat()
        data = {"runs": {r["run_uuid"]: r for r in rows}}
        data.update({"compares": items} if path == "/api/compare/list" else {"compare": items[0]})
        self._send(200, json.dumps(data))

    def _compare_save(self, body):
        """Create, rename or re-base a saved comparison (auth and CSRF checked by do_POST)."""
        if self._refuse_read_only():
            return
        try:
            saved = self._speclib(
                comparelib.save,
                str(body.get("section") or ""),
                body.get("name"),
                body.get("runs"),
                str(body.get("uuid") or ""),
                str(self._session_userid() or ""),
            )
        except comparelib.CompareError as exc:
            self._send(200, json.dumps({"status": "failed", "reason": str(exc)}))
            return
        except Exception as exc:  # noqa: BLE001
            self.app.dlog("data", "error", "comparison save failed", error=type(exc).__name__)
            self._send(500, json.dumps({"error": "compare_failed"}))
            return
        self._send(200, json.dumps({"status": "ok", "uuid": saved}))
