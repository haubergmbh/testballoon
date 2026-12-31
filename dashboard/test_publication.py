#!/usr/bin/env python3
"""The files a reader of the repository expects exist, and every image carries the license. Run: python3 test_publication.py"""

import os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def test_the_files_for_the_public_exist():
    for name in ("LICENSE", "NOTICE", "SECURITY.md", "CONTRIBUTING.md", "PRINCIPLES.md", "ARCHITECTURE.md", "TRADEMARKS.md"):
        assert os.path.getsize(os.path.join(ROOT, name)) > 0, name


def test_every_image_carries_the_license():
    for service in ("dashboard", "ingest", "runner"):
        with open(os.path.join(ROOT, service, "Dockerfile"), encoding="utf-8") as f:
            assert "COPY LICENSE NOTICE " in f.read(), service


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
