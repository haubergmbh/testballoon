<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="dashboard/frontend/brand/logo-slogan-dark.svg">
    <img src="dashboard/frontend/brand/logo-slogan.svg" alt="TestBalloon. Funny frontend. Serious backend." width="420">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/haubergmbh/testballoon/actions/workflows/ci.yml"><img src="https://github.com/haubergmbh/testballoon/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/haubergmbh/testballoon/releases/latest"><img src="https://img.shields.io/github/v/release/haubergmbh/testballoon" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <a href="https://www.testballoon.com/en-us/">Website</a> ·
  <a href="https://docs.testballoon.com/">Documentation</a> ·
  <a href="#install">Install</a> ·
  <a href="#take-part">Take part</a>
</p>

TestBalloon tests your websites and shows the results in one dashboard. It runs entirely on your own server, and all your data stays there.

![Overview with one card per kind of test and the latest runs](docs/images/overview.png)

- **Function:** your own Playwright tests, with screenshots, comparisons and a trace of each run
- **Accessibility:** checks with axe
- **SEO and loading time:** checks with Lighthouse
- **Security:** a basic check of the certificate, headers and cookies
- **Monitoring:** availability, certificates and the versions of a paired Moodle or WordPress
- **Load:** small load tests with up to 100 users from your own server
- **Weekly test:** runs automatically once a week, for every area except load
- **Download:** all results in one JSON file, for use in other programs

Each result says in plain words what was tested, what was found and what to do next:

![Result of an accessibility test: two severe barriers, act now](docs/images/accessibility-result.png)

*The screenshots show made-up results.*

**This is a vibe coding project, and it is looking for people to carry it on.** [How you can help](#take-part)

## Install

You need a Linux server (x86-64, no ARM yet) with Docker, 4 GB of memory and 20 GB of free disk space.

1. Download `testballoon-os-<version>.tar.gz` from the [latest release](https://github.com/haubergmbh/testballoon/releases/latest).
2. Unpack it and run the installer:

```bash
tar -xzf testballoon-os-<version>.tar.gz
cd testballoon
./testballoon.sh install
```

[The full guide](selfhost/README.md) ([Deutsch](selfhost/README.de.md)) covers HTTPS, updates, backups and settings.
You can also [build all three images yourself](DEVELOPMENT.md#build-the-images-yourself), without an account.

## Where it comes from

We described what we needed, and AI tools wrote most of the code. Nobody has read every line, and there has been no independent security audit.
We say so openly, because you should know it before you use TestBalloon. From here on, we want a community to carry it on.

This repository is the complete open source edition: one domain, one administrator, one run at a time, one weekly
test. Hauber GmbH maintains some extensions, such as several domains, any number of schedules and reports, and offers them as the Enterprise edition.
Enterprise is coming in 2027. [Sign up](https://app.testballoon.com/login/signup.php) to request beta access.

## What we stand for

- **Your data stays with you.** TestBalloon runs on your server and needs no account with us.
- **Tested.** Every change runs through automated tests, also with a real database and in a real browser. Installation,
  update and rollback are tested before each release.
- **Security in mind.** Every change is scanned for secrets, its npm packages are checked for known vulnerabilities, and each release comes with a
  software bill of materials (SBOM).
- **Simple over clever.** Small changes that are easy to test.

More in [PRINCIPLES.md](PRINCIPLES.md).

## How it is built

Python for the server, React for the interface, Node.js with Playwright for the tests, PostgreSQL for the data: five containers, started with Docker
Compose. Plugins can add new features. [ARCHITECTURE.md](ARCHITECTURE.md) shows the parts, the folders and where to start for each kind of change.

## Take part

We would be happy if you joined in. You do not have to be a developer, and AI tools are welcome as long as you understand and test what you submit.

Good first steps:

1. **Try it out** and tell us in an [issue](https://github.com/haubergmbh/testballoon/issues) where you got stuck. That helps the most right now.
2. **Improve a text or add a language.** All texts are in `locales/`, no programming needed.
3. **Add a template for a Playwright test** that others can use too, in `db/spec_templates/`.
4. **Read a part of the code** and report what is wrong, unclear or unsafe.
5. **Fix a bug or build something new.** Please open an issue first, then a small pull request with a test.

`dev/start.sh` builds TestBalloon from the code and starts it on your computer with sample results. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to submit
a change, [DEVELOPMENT.md](DEVELOPMENT.md) the details, [CHANGELOG.md](CHANGELOG.md) what is new. Our [code of conduct](CODE_OF_CONDUCT.md) applies everywhere here. If you help reliably over time,
you can become a maintainer. A course for developers is in preparation.

Questions? [SUPPORT.md](SUPPORT.md) shows where to ask.

Found a security problem? Please report it privately, see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). The name and logo are covered by the [trademark policy](TRADEMARKS.md).
