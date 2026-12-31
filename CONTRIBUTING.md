# Contributing

Thank you for helping. What matters to us is in [PRINCIPLES.md](PRINCIPLES.md). Please report security problems privately as described in [SECURITY.md](SECURITY.md), not in an issue.
How we treat each other is in the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bug:** open an issue with the version, what you did, what you expected and what happened.
- **New feature:** open an issue first, so that nobody builds something that does not fit. This repository is the open source core;
  features of the Enterprise edition live in separate plugins (see "Editions and plugins" in [DEVELOPMENT.md](DEVELOPMENT.md)).

## Start it on your computer

```bash
dev/start.sh
```

This builds all parts from the code and starts them with sample results. You only need Docker. Other ways, including faster ones for the interface, are in
[DEVELOPMENT.md](DEVELOPMENT.md#start-it-on-your-computer).

## How to submit a change

1. Open an issue, or say in an existing one that you are working on it. Small corrections can go straight to a pull request.
2. Fork the repository, make the change on a branch and run the tests.
3. Open a pull request: what changes, why, and how you tested it. Screenshots help if the interface changes.
4. All checks have to be green. A maintainer looks at it, asks questions or merges it. That can take a while; we cannot promise a time.

## AI tools

You may use them; we do too. What counts is that you have read your change, can explain it and have tested it yourself. Say in the pull request
that AI was involved. We close pull requests that were clearly submitted unread.

## Sign your commits (DCO)

There is no contributor agreement to sign. Instead we use the [Developer Certificate of Origin 1.1](https://developercertificate.org/):
by adding this line to each commit, you confirm that you wrote the change or have the right to submit it under the license of this project.

```
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds the line. Use a name and an address you want to be public. Contributions are licensed under
[Apache-2.0](LICENSE), like the rest of the project.

## Rules for a change

- One topic per pull request, with a test that fails without the change.
- If users notice the change, add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).
- Code, comments and commit messages in English. Texts of the interface in English and German (new ones in `locales/<language>/<group>.json`, plain text without HTML).
- Database changes only as a new file in `db/migrations/`, never edit a released one.
- Never commit passwords, keys or data of real people. Use `example.com` and made-up values in tests.
- New dependencies need a license that fits Apache-2.0 (MIT, BSD, ISC, Apache-2.0 and similar) and an exact version.

## Code style

Two tools settle the style, so nobody has to discuss it. Run both before a commit:

```bash
pip install ruff==0.17.8 && ruff check . && ruff format .
npx prettier@3.10.3 --write "**/*.{js,jsx,mjs,css}"
```

Lines may have up to 160 characters. The settings are in `ruff.toml` and `.prettierrc.json`.

## Run the tests

Each file runs on its own, for example:

```bash
python3 -m venv .venv && . .venv/bin/activate && pip install argon2-cffi cryptography
(cd dashboard && python3 test_server.py)
(cd dashboard/frontend && npm ci && npm test && npm run build)
(cd runner && npm ci --ignore-scripts && npm test)
```

`.github/workflows/ci.yml` shows the full list, including the tests that need PostgreSQL and a browser.
