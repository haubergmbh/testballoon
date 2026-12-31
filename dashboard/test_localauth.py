#!/usr/bin/env python3
"""Pure tests for localauth: Argon2id hashing, password rules, lock back-off, identities, pages.

Needs argon2-cffi (pinned like the image). Run: `python3 test_localauth.py` → OK.
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "db"))
import langpack  # noqa: E402
import localauth as la  # noqa: E402


def test_hash_is_argon2id():
    h = la.hash_password("correct horse battery")
    assert h.startswith("$argon2id$"), h
    assert la.verify_password(h, "correct horse battery")
    assert not la.verify_password(h, "correct horse batterY")


def test_hash_is_salted():
    assert la.hash_password("same password!") != la.hash_password("same password!")


def test_malformed_hash_is_mismatch():
    assert not la.verify_password("not-a-hash", "whatever12345")
    assert not la.verify_password("", "whatever12345")


def test_burn_dummy_does_not_raise():
    la.burn_dummy("anything")


def test_password_rules():
    assert la.password_problem("short", "a@b.c") == "too_short"
    assert la.password_problem("x" * (la.MAX_LEN + 1), "a@b.c") == "too_long"
    assert la.password_problem("Admin@Example.com", "admin@example.com") == "equals_email"
    assert la.password_problem("same-password-1", "a@b.c", current="same-password-1") == "unchanged"
    assert la.password_problem("a-good-new-password", "a@b.c", current="old-password-1") is None


def test_lock_backoff():
    assert [la.lock_seconds(n) for n in range(5)] == [0, 0, 0, 0, 0]
    assert la.lock_seconds(5) == 60
    assert la.lock_seconds(6) == 120
    assert la.lock_seconds(8) == 480
    assert la.lock_seconds(9) == 900
    assert la.lock_seconds(50) == 900


def test_identities():
    assert la.session_uid(3, 7) == "local:3:7"
    assert la.pwc_uid(3, 7) == "pwc:3:7"
    assert la.parse_uid("local:3:7", la.LOCAL_PREFIX) == (3, 7)
    assert la.parse_uid("pwc:3:7", la.PWC_PREFIX) == (3, 7)
    # A change-cookie identity never parses as a session identity and vice versa.
    assert la.parse_uid("pwc:3:7", la.LOCAL_PREFIX) is None
    assert la.parse_uid("local:3:7", la.PWC_PREFIX) is None
    for bad in ("local:", "local:3", "local:a:1", "local:1:2:3", "42", None):
        assert la.parse_uid(bad, la.LOCAL_PREFIX) is None, bad


def test_generate_password_meets_rules():
    pw = la.generate_password()
    assert la.password_problem(pw, "a@b.c") is None
    assert pw != la.generate_password()


def test_normalize_email():
    assert la.normalize_email("  Admin@Example.COM ") == "admin@example.com"
    assert la.normalize_email(None) == ""


def test_pages_escape_and_localise():
    page = la.render_login("de", 'tok"en', error="invalid", email='"><script>x</script>')
    assert "<script>x</script>" not in page
    assert "&quot;&gt;&lt;script&gt;" in page
    assert "Anmelden" in page and 'value="tok&quot;en"' in page
    assert "E-Mail oder Kennwort ist falsch." in page
    en = la.render_password("en", "t", error="mismatch")
    assert "Change password" in en and "do not match" in en
    assert 'autocomplete="new-password"' in en
    assert "before you continue" not in en and "before you continue" in la.render_password("en", "t", forced=True)
    # Unknown language falls back to English.
    assert "Sign in" in la.render_login("fr", "t")


def test_login_page_with_another_way():
    assert "oder mit E-Mail" not in la.render_login("de", "t")
    page = la.render_login("de", "t", option={"name": "<b>Firma", "path": "/api/public/x/start"}, message={"de": "Kein <Konto>", "en": "No account"})
    assert 'href="/api/public/x/start">Mit &lt;b&gt;Firma anmelden</a>' in page and "Kein &lt;Konto&gt;" in page
    assert 'name="password"' in page  # the emergency access stays
    assert "No account" in la.render_login("en", "t", message={"de": "Kein Konto", "en": "No account"})


def test_hash_slots_cap_concurrency():
    # With every slot taken, hashing gives up with Busy instead of piling up 64 MiB runs.
    old = la.SLOT_WAIT
    la.SLOT_WAIT = 0.05
    taken = [la._slots.acquire() for _ in range(la.HASH_SLOTS)]
    try:
        try:
            la.hash_password("password-while-busy")
        except la.Busy:
            pass
        else:
            raise AssertionError("expected Busy")
    finally:
        for _ in taken:
            la._slots.release()
        la.SLOT_WAIT = old
    assert la.verify_password(la.hash_password("free-again-pass"), "free-again-pass")


def test_every_error_code_has_text():
    codes = ["invalid", "locked", "csrf", "wrong_current", "too_short", "too_long", "equals_email", "unchanged", "mismatch", "session"]
    for lang in ("en", "de"):
        for c in codes:
            assert lang in langpack.CORE.all("login.err." + c), (lang, c)


def test_the_login_page_follows_the_choice_of_the_dashboard():
    page = la.render_login("en", "x", email="(prefers-contrast:more)@example.com")
    dark = la.in_appearance(page, "dark.high")
    assert "(prefers-color-scheme:dark)" not in dark and "color-scheme:dark}" in dark and "@media not all" not in dark
    assert dark.count("(prefers-contrast:more)") == 1  # only the style changes, not the form
    light = la.in_appearance(page, "light.auto")
    assert "@media not all{" in light and "color-scheme:light}" in light and light.count("(prefers-contrast:more)") == 3
    for look in ("", None, "auto.auto", "pink", '"><script>'):
        assert la.in_appearance(page, look) == page, look


if __name__ == "__main__":
    n = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            n += 1
    print(f"OK ({n} tests)")
    sys.exit(0)
