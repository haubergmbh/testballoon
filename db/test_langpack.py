"""Language packs. Run: python3 test_langpack.py"""

import json
import os
import re
import tempfile

import fixedtexts
import langpack


def test_fallback_and_values():
    pack = langpack.Pack({"en": {"a": "Hi {name}", "b": "B"}, "de": {"a": "Hallo {name}", "b": ""}})
    assert pack.text("de", "a", name="{x}") == "Hallo {x}"
    assert [pack.text(x, "b") for x in ("de", "fr")] == ["B", "B"]
    assert pack.text("de", "missing") == "[[missing]]"
    assert pack.all("a") == {"en": "Hi {name}", "de": "Hallo {name}"} and pack.all("b") == {"en": "B"} and pack.all("c") == {}


def test_choice_of_the_language():
    assert langpack.LANGS == ("de", "en")
    assert [langpack.pick(x) for x in ("de", "de-AT,en;q=0.9", "de_du", "fr,de;q=0.5", "xx", "", None, "../de", "DE")] == [
        "de",
        "de",
        "de",
        "de",
        "en",
        "en",
        "en",
        "en",
        "de",
    ]
    assert langpack.pick("xx", "", "de") == "de" and langpack.installed("xx") == ""
    assert langpack.about("de", "english") == "German" and langpack.about("xx", "english") == "English"


def test_plugin_pack():
    with tempfile.TemporaryDirectory() as folder:
        assert langpack.plugin_pack(folder).text("en", "a") == "[[a]]"
        os.mkdir(os.path.join(folder, "locales"))
        with open(os.path.join(folder, "locales", "en.json"), "w", encoding="utf-8") as fh:
            json.dump({"a": "A"}, fh)
        assert langpack.plugin_pack(folder).text("de", "a") == "A"


def test_every_named_text_exists():
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    for name in ("dashboard/server.py", "dashboard/api_login.py", "dashboard/api_sites.py", "dashboard/localauth.py", "db/noticelib.py", "db/noticemail.py"):
        with open(os.path.join(root, name), encoding="utf-8") as fh:
            source = fh.read()
        for key in re.findall(r"""langpack\.text\([^,]+, ["']([\w.]+[\w])["']""", source):
            assert langpack.CORE.all(key), (name, key)


def test_no_fixed_texts():
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    assert not [hit for folder in ("dashboard", "db", "ingest") for hit in fixedtexts.scan(os.path.join(root, folder))]
    code = 'A = {"de": "Ja", "en": "Yes"}\nB = lang == "de"\nC = f"<p>{x} runs are done</p>"\nD = "Läufe"\nE = "<b>TestBalloon</b>"\nF = {"de": 1}'
    assert [line for line, _ in fixedtexts.fixed_texts(code)] == [1, 2, 3, 4]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
