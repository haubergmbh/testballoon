"""Built-in test templates: fixed in the image, copied into the library to be adapted.

Read-only files next to this module (or SPEC_TEMPLATES_DIR). A template is only offered when it passes the same
validator as an uploaded spec.
"""

import json
import os

import langpack
import speclib

TEMPLATE_DIR = os.environ.get("SPEC_TEMPLATES_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "spec_templates")
_cache = None


def _load():
    global _cache
    if _cache is None:
        out = []
        try:
            with open(os.path.join(TEMPLATE_DIR, "index.json"), encoding="utf-8") as fh:
                index = json.load(fh)
        except (OSError, ValueError):
            index = []
        for entry in index if isinstance(index, list) else []:
            tid, fname = str(entry.get("id") or ""), os.path.basename(str(entry.get("file") or ""))
            if not tid or not fname:
                continue
            try:
                with open(os.path.join(TEMPLATE_DIR, fname), encoding="utf-8") as fh:
                    spec = fh.read()
            except OSError:
                continue
            if speclib.validate(spec):
                continue
            out.append({"id": tid, "spec": spec})
        _cache = out
    return _cache


def list_templates(lang="en"):
    """[{id, name, description, spec}] texts template.<id>.* of the language pack."""
    return [
        {
            "id": t["id"],
            "name": langpack.text(lang, f"template.{t['id']}.name"),
            "description": langpack.text(lang, f"template.{t['id']}.description"),
            "spec": t["spec"],
        }
        for t in _load()
    ]


def get(template_id, lang="en"):
    for t in list_templates(lang):
        if t["id"] == template_id:
            return t
    return None
