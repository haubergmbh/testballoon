#!/usr/bin/env python3
"""The self-hosting package (selfhost/): complete, pinned images, one door. Run: python3 test_selfhost_package.py

The full run with containers is selfhost/test_install.sh, started by hand before a release.
"""

import os
import re
import subprocess
import tempfile

DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "selfhost")


def read(name):
    with open(os.path.join(DIR, name), encoding="utf-8") as f:
        return f.read()


def test_script_parses_and_its_file_list_is_complete():
    subprocess.run(["bash", "-n", os.path.join(DIR, "testballoon.sh")], check=True)
    listed = set(re.search(r"^PACKAGE=\((.*?)\)$", read("testballoon.sh"), re.M | re.S).group(1).split())
    found = {os.path.relpath(os.path.join(d, f), DIR) for d, _, files in os.walk(DIR) for f in files}
    assert listed == {f for f in found if not f.startswith("test_")}, listed ^ found


def test_every_image_is_pinned():
    lines = read("versions.env").splitlines()
    assert re.fullmatch(r"TESTBALLOON_VERSION=\d+\.\d+\.\d+", lines[0])
    pins = {}
    for line in lines[1:]:
        key, ref = line.split("=", 1)
        assert re.fullmatch(r"[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}", ref), line
        pins[key] = ref
    used = re.findall(r"^    image: \$\{([A-Z_]+):\?\}$", read("compose.yml"), re.M)
    assert sorted(pins) == sorted(used) and len(used) == read("compose.yml").count("image:")
    assert f":v{lines[0].split('=')[1]}@" in pins["DASHBOARD_IMAGE"]


def test_only_the_web_server_is_published():
    assert "ports:" not in read("compose.yml") and "docker.sock:" not in read("compose.yml")
    for name in ("compose.https.yml", "compose.proxy.yml"):
        assert re.findall(r"^  (\w+):$", read(name).split("\nvolumes:")[0], re.M) == ["web"], name
    assert '"127.0.0.1:${HTTP_PORT:?}:8081"' in read("compose.proxy.yml")
    for name in ("web/https.Caddyfile", "web/proxy.Caddyfile"):
        assert set(re.findall(r"(\w+:\d+)", read(name))) == {"dashboard:8090"}, name


FAKE_DOCKER = """#!/usr/bin/env bash
# Stands in for docker: the registry wants a login first and knows one key.
case "$1" in
  pull)
    [[ $3 == broken/* ]] && { echo "no such host" >&2; exit 1; }
    [[ $3 != registry.testballoon.com/* || -f $HOME/in ]] || { echo "failed to authorize: 401 Unauthorized" >&2; exit 1; }
    echo "$3" >>"$HOME/pulled" ;;
  login)
    echo "$*" >>"$HOME/logins"
    [ "$(cat)" = tbl_good ] && touch "$HOME/in" ;;
esac
"""


def fetch(registry, answer):
    """Run the script's fetch() with a fake docker; (exit code, output, pulled images, login calls)."""
    with tempfile.TemporaryDirectory() as home:
        with open(os.path.join(home, "docker"), "w", encoding="utf-8") as f:
            f.write(FAKE_DOCKER)
        os.chmod(f.name, 0o755)
        functions = read("testballoon.sh").rsplit('\nmain "$@"', 1)[0]
        names = re.search(r"^IMAGES=\((.*)\)$", functions, re.M).group(1).split()
        with open(os.path.join(home, "v.env"), "w", encoding="utf-8") as f:
            f.writelines(f"{n}={registry if n == 'DASHBOARD_IMAGE' else 'hub'}/{n.lower()}:1\n" for n in names)
        res = subprocess.run(
            ["bash", "-c", functions + '\nfetch "$HOME/v.env" || exit 3'],
            input=answer,
            text=True,
            capture_output=True,
            env={"HOME": home, "PATH": home + ":" + os.environ["PATH"]},
            check=False,
        )
        lines = [open(p, encoding="utf-8").read().splitlines() if os.path.exists(p := os.path.join(home, n)) else [] for n in ("pulled", "logins")]
        return res.returncode, res.stdout + res.stderr, *lines


def test_enterprise_images_ask_for_the_license_key():
    code, out, pulled, logins = fetch("registry.testballoon.com/enterprise", "tbl_good\n")
    assert code == 0 and len(pulled) == 5, out
    assert logins == ["login registry.testballoon.com -u license --password-stdin"]
    assert "tbl_good" not in out
    code, out, pulled, logins = fetch("registry.testballoon.com/enterprise", "tbl_old\n")
    assert code == 3 and "did not accept the key" in out and len(logins) == 1, out


def test_other_images_never_ask():
    assert fetch("ghcr.io/x", "")[::3] == (0, [])
    code, out, _, logins = fetch("broken", "")
    assert code == 3 and "no such host" in out and not logins, out


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok -", name)
