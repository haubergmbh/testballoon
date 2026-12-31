"""Finds texts fixed in Python code instead of the language pack. Usage: python3 fixedtexts.py <file or folder> …

Checked: objects with a text per language, comparisons with "de", words between HTML tags, and letters only German has.
Log messages and command line output stay English and are not checked.
"""

import ast
import os
import re
import sys

HTML_TEXT = re.compile(r">\s*[^<>{}]*[A-Za-zÄÖÜäöüß]{3,}[^<>{}]*</")
GERMAN = re.compile(r"[ÄÖÜäöüß]")
SAME = re.compile(r"\bTestBalloon\b")  # a name


def _docstrings(tree):
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef)) and node.body and isinstance(node.body[0], ast.Expr):
            yield node.body[0].value


def _strings(node):
    """The node is made of fixed strings: "x", ("x", "y"), f"x"."""
    return isinstance(node, (ast.JoinedStr, ast.Tuple, ast.List)) or isinstance(node, ast.Constant) and isinstance(node.value, str)


def fixed_texts(source):
    """[(line, what)]"""
    tree = ast.parse(source)
    skip = {id(node) for node in _docstrings(tree)}
    skip |= {id(part) for node in ast.walk(tree) if isinstance(node, ast.JoinedStr) for part in node.values}  # read as one text
    found = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            found += [
                (key.lineno, "text per language")
                for key, value in zip(node.keys, node.values)
                if isinstance(key, ast.Constant) and key.value == "de" and _strings(value)
            ]
        elif isinstance(node, ast.Compare):
            if any(isinstance(x, ast.Constant) and x.value == "de" for x in (node.left, *node.comparators)):
                found.append((node.lineno, "compared with 'de'"))
        elif isinstance(node, (ast.Constant, ast.JoinedStr)) and id(node) not in skip:
            parts = node.values if isinstance(node, ast.JoinedStr) else [node]
            whole = "".join(part.value if isinstance(part, ast.Constant) else " " for part in parts) if parts != [node] or isinstance(node.value, str) else ""
            text = re.sub(r"(?s)<style>.*?</style>", "", SAME.sub("", whole))
            if GERMAN.search(text) or HTML_TEXT.search(text):
                found.append((node.lineno, whole.strip()[:80]))
    return sorted(found)


def scan(path):
    files = [path] if os.path.isfile(path) else [os.path.join(folder, name) for folder, _, names in os.walk(path) for name in names]
    for name in sorted(files):
        if (
            name.endswith(".py")
            and not os.path.samefile(name, __file__)
            and not os.path.basename(name).startswith("test_")
            and f"{os.sep}smoke{os.sep}" not in name
            and f"{os.sep}fixtures{os.sep}" not in name
        ):
            with open(name, encoding="utf-8") as fh:
                for line, what in fixed_texts(fh.read()):
                    yield name, line, what


if __name__ == "__main__":
    hits = [hit for path in sys.argv[1:] for hit in scan(path)]
    for name, line, what in hits:
        print(f"{name}:{line}: {what}")
    if hits:
        sys.exit(f"{len(hits)} fixed texts: move them into the language pack.")
