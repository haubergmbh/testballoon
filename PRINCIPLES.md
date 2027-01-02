# Principles

## Where this project comes from

TestBalloon is a vibe coding project. We described what we needed, and AI tools wrote most of the code. Nobody has read every line, and we
would rather say so than let you find out. What we rely on instead are automated checks for every change and rules that are simple enough to test.

From here on, we want a community to carry on the open source edition. Hauber GmbH maintains some extensions
and offers them as the Enterprise edition. Those are plugins on top of this code and live outside this repository.

## What matters to us

- **Your data stays with you.** TestBalloon runs on your server and works without an account with us. The overview
  fetches our news, one setting turns that off.
- **Simple over clever.** A small change that is easy to test beats a big one that can do more.
- **Results have to be clear.** Every run should show what was tested and what was found.
- **Open source stays useful on its own.** It is a complete tool, not a demo of the Enterprise edition.

## How we test

Every pull request runs the same checks, and nothing is merged while one of them is red:

- unit tests of server, interface and runner, on two versions of Python and, for the interface, of Node.js
- tests against a real PostgreSQL database, including the upgrade from an older schema and an export with import
- tests of the interface in a real browser
- a build of the interface, and of the runner image if something in it changed

Before a release is published, its images are installed on an empty system, updated and rolled back.

## How we handle security

- Every pull request is scanned for passwords and keys, and the npm packages are checked for known vulnerabilities.
- Base images are pinned by digest, dependencies of the images by version. Each release comes with a software bill of materials (SBOM).
- The installation opens only the ports you choose. The containers of TestBalloon run without extra
  privileges. Only the runner starts with more, to set its network filter, and gives them up before it runs a test.
- Rights, login and the deletion of data have their own tests.
- Found a vulnerability? Please report it privately, see [SECURITY.md](SECURITY.md).

Automated checks do not find everything. There has been no independent security audit. Please keep that in mind when you decide where to
run TestBalloon, and keep it up to date.

## What we expect from contributions

[CONTRIBUTING.md](CONTRIBUTING.md) describes it step by step. In short: talk first, keep changes small, add a test to each, and stand
behind what you submit, whoever or whatever wrote it.

Maintainers review and merge the changes. Anyone who helps reliably over time can become one.
