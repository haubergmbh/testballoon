"""Texts from the language packs: locales/<language>/<group>.json of the core, plugins/<name>/locales/<language>.json
of a plugin. A text missing in a language is English; one missing everywhere shows as [[key]]. Stdlib only.
"""

import json
import os


def _core_dir():
    here = os.path.dirname(os.path.abspath(__file__))
    for path in (os.path.join(here, "locales"), os.path.join(os.path.dirname(here), "locales")):  # image, repository
        if os.path.isdir(path):
            return path
    return ""


def _json(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def _read_core(root):
    """({language: {key: text}}, {language: pack.json})"""
    texts, about = {}, {}
    for lang in sorted(os.listdir(root)) if root else ():
        folder = os.path.join(root, lang)
        about[lang], texts[lang] = _json(os.path.join(folder, "pack.json")), {}
        for name in sorted(os.listdir(folder)):
            if name.endswith(".json") and name != "pack.json":
                texts[lang].update(_json(os.path.join(folder, name)))
    return texts, about


class Pack:
    def __init__(self, texts):
        self._texts = texts

    def text(self, lang, key, **values):
        """One text; {name} is replaced by values["name"]. Escape it before it goes into HTML."""
        found = self._texts.get(lang, {}).get(key) or self._texts.get("en", {}).get(key)
        if not found:
            return f"[[{key}]]"
        for name, value in values.items():
            found = found.replace("{" + name + "}", str(value))
        return found

    def all(self, key):
        """{language: text}, such as the label a plugin hands over."""
        return {lang: texts[key] for lang, texts in self._texts.items() if texts.get(key)}


def plugin_pack(folder):
    """The pack of the plugin in this folder, empty when it brings none."""
    root = os.path.join(folder, "locales")
    names = sorted(os.listdir(root)) if os.path.isdir(root) else ()
    return Pack({name[:-5]: _json(os.path.join(root, name)) for name in names if name.endswith(".json")})


_TEXTS, _ABOUT = _read_core(_core_dir())
CORE = Pack(_TEXTS)
LANGS = tuple(_ABOUT)
text = CORE.text


def installed(*wanted):
    """First installed language of these codes or Accept-Language values ("de-AT,en;q=0.9"), else ''."""
    for value in wanted:
        for part in str(value or "")[:200].lower().replace("_", "-").split(","):
            code = part.split(";")[0].strip()
            for found in (code, code.split("-")[0]):
                if found in _ABOUT:
                    return found
    return ""


def pick(*wanted):
    return installed(*wanted) or "en"


def about(lang, field):
    """A field of pack.json: name, english (name of the language in English), locale, date (strftime)."""
    return _ABOUT[pick(lang)][field]
