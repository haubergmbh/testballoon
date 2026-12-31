"""The user's own AI instructions, for the whole website and per section, and the stored AI answers.

Every AI answer is an sqa_ai_eval row: of a run ('evaluate') or, only with the Enterprise chat plugin, of one finding
('finding'), a task list ('tasks') or a comparison ('compare'). The provider call, the redaction and the address checks stay
in ailib. Every function takes an open connection and commits its own writes.
"""

import json

import ailib
import configlib
import rundelete

PROMPTS = configlib.AI_PROMPTS
MAX_INSTRUCTIONS = 4000
SITE = "site"  # about the website itself: goes along in every section, never has a template
# Suites and sections → the settings area whose instructions apply.
AREAS = {
    "smoke": "qa",
    "e2e": "qa",
    "custom": "qa",
    "scope": "qa",
    "qa": "qa",
    "load": "performance",
    "security": "security",
    "basecheck": "security",
    "accessibility": "accessibility",
    "lighthouse": "lighthouse",
}


def _stored(conn):
    with conn, conn.cursor() as cur:
        cur.execute("SELECT config FROM sqa_setting WHERE target = '' AND kind = %s", (PROMPTS,))
        rec = cur.fetchone()
    cfg = rec[0] if rec else {}
    return cfg if isinstance(cfg, dict) else {}


def prompts(conn, templates, lang):
    """{area: {text, default, custom}}, with SITE. templates(area, lang) is '' in the open source edition."""
    cfg = _stored(conn)
    out = {}
    for area in (SITE, *configlib.RUN_KINDS):
        default, own = "" if area == SITE else templates(area, lang), cfg.get(area)
        custom = isinstance(own, str)
        out[area] = {"text": own if custom else default, "default": default, "custom": custom}
    return out


def save_prompt(conn, area, text, by=""):
    """Store the instructions of one area or SITE; None goes back to the default. Raises AiError for bad input."""
    if area not in (SITE, *configlib.RUN_KINDS) or not (text is None or isinstance(text, str)):
        raise ailib.AiError("ai_bad_prompt")
    text = text.replace("\x00", "").strip() if text is not None else None
    if text and len(text) > MAX_INSTRUCTIONS:
        raise ailib.AiError("ai_prompt_too_long")
    with conn, conn.cursor() as cur:
        cur.execute(
            "INSERT INTO sqa_setting (target, kind, config, secret, updated_by) VALUES ('', %s, '{}'::jsonb, '', %s) ON CONFLICT (target, kind) DO NOTHING",
            (PROMPTS, by),
        )
        change, value = ("config - %s", area) if text is None else ("config || %s::jsonb", json.dumps({area: text}))
        cur.execute(f"UPDATE sqa_setting SET config = {change}, updated_by = %s, updated_at = now() WHERE target = '' AND kind = %s", (value, by, PROMPTS))


def instructions(conn, suite, templates, lang):
    """What goes along with a question about a run of this suite: the text about the website, then the one of the section."""
    texts = prompts(conn, templates, lang)
    area, site = AREAS.get(str(suite or "")), texts[SITE]["text"]
    return "\n\n".join(t for t in ("About the website:\n" + site if site else "", texts[area]["text"] if area else "") if t)


def add_eval(conn, run_uuid, mode, res, task_uuid, finding_id=None):
    """Store the evaluation of a run or the tip for a finding; returns its id. Older ones stay."""
    with conn, conn.cursor() as cur:
        if rundelete.is_deleted(cur, run_uuid):  # while the provider was answering
            raise ailib.AiError("ai_no_run")
        cur.execute(
            "INSERT INTO sqa_ai_eval (run_uuid, finding_id, task_uuid, mode, verdict, summary_md, model, "
            "tokens_in, tokens_out, origin, context) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'manual', %s) "
            "RETURNING id",
            (run_uuid, finding_id, task_uuid, mode, res.get("verdict"), res["summary_md"], res["model"], res["tokens_in"], res["tokens_out"], res["context"]),
        )
        return cur.fetchone()[0]
