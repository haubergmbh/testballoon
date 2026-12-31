# Architecture

What TestBalloon consists of, how the parts work together and what it is built with. How to work on it is in [DEVELOPMENT.md](DEVELOPMENT.md).

## The parts

Docker Compose starts five containers on one server. Only the web server can be reached from outside.

```mermaid
flowchart LR
  user([Browser]) -->|HTTPS| web[web<br>Caddy]
  web --> dashboard[dashboard<br>Python + React]
  runner[runner<br>Node.js + Chromium] -->|fetches jobs| dashboard
  runner -->|delivers results| ingest[ingest<br>Python]
  runner -->|tests| site([Your website])
  dashboard --> db[(PostgreSQL)]
  ingest --> db
  ingest --> files[(Screenshots<br>and traces)]
  dashboard -->|reads| files
```

| Part | Folder | Task |
|---|---|---|
| web | `selfhost/web` | HTTPS and certificates; passes requests on to the dashboard, never to runner or ingest |
| dashboard | `dashboard/` | interface, sign-in, settings, saved tests, queue of jobs, website monitoring, notices by e-mail |
| runner | `runner/` | takes one job after the other and runs it in a process of its own; has no access to the database and holds no keys |
| ingest | `ingest/` | checks the results and stores them |
| PostgreSQL | `db/migrations/` | everything except images and traces |

## Folders

```text
.github/                    checks of every pull request, release, templates for issues and pull requests
dashboard/                  the dashboard
  server.py                 web server: settings, start, and which address calls what
  api_login.py              sign-in pages and their cookies
  api_runs.py               start, cancel and delete runs, saved tests, ignored findings
  api_results.py            results, screenshots and traces of runs
  api_settings.py           settings of the tests, stored credentials, time zone, registration
  api_sites.py              pages, paired systems, monitoring, notices
  api_ai.py                 requests to the AI provider, comparisons
  resultqueries.py          queries for results
  localauth.py              sign-in of the administrator
  accesslib.py              who may do what
  frontend/                 interface (React)
    src/App.jsx             start of the interface, navigation between the areas
    src/routes.js           address of each page
    src/components/         one file per page, dialog or tile
    src/gallery/            groups screenshots of the same page
    src/*.js                logic without display, most of it with a test
    scripts/                steps of the build: collect texts and licenses
    brand/                  our logo and icons, the logo also for the built-in Playwright Trace Viewer
    test/                   unit tests
  smoke/                    tests of the interface in a browser, with a simulated server
  test_*.py                 tests of the server
db/                         Python modules for dashboard and ingest
  migrations/               database schema, one numbered SQL file per change
  spec_templates/           templates for Playwright tests
  fixtures/                 test data and the example plugin
  dashplugins.py            loads plugins, describes their contract
  runnerq.py                queue of the jobs
  weeklylib.py              the weekly test
  resultexport.py           all results in one JSON file
  monitor*.py, notice*.py   website monitoring and notices
  test_*.py                 tests; those with _pg need a PostgreSQL database
dev/                        start everything from the code with one command, sample results
docs/images/                pictures of the README
ingest/                     app.py takes the results in, with tests
locales/                    all texts: one folder per language, one file per topic
runner/                     the runner
  src/                      fetches jobs, starts a process for each, delivers the results
  modules/                  one file per kind of test
  suites/                   built-in Playwright tests
  lib/                      shared helpers
  test/                     unit tests
selfhost/                   installation package: script, Compose files, web server, guide
```

Dashboard and ingest are built from the main folder, because both need `db/`.

### Where to start

| You want to | Look here |
|---|---|
| change or add a text | `locales/en/` and `locales/de/` |
| add a language | copy `locales/en/` to a folder with its code and translate it, `pack.json` holds the name |
| change a page | `dashboard/frontend/src/components/`, texts in `locales/` |
| add an address of the server | `do_GET` or `do_POST` in `dashboard/server.py`, the work in a `dashboard/api_*.py`, with a test in `dashboard/test_*_http.py` |
| change the database | new file in `db/migrations/`, never an existing one |
| change a kind of test | `runner/modules/`, with a test in `runner/test/` |
| add a template for a Playwright test | `db/spec_templates/` and its `index.json` |
| change the installation | `selfhost/`, tested by `selfhost/test_install.sh` |
| add a function without touching the core | a plugin, see [Extensions](#extensions) |

## The way of a test run

1. You start a run. The dashboard checks that the domain is yours (a file with a code on the website) and puts a job into the queue.
2. The runner fetches the job, starts a new process for it and sends its progress to the dashboard.
3. The process tests the website and writes result, screenshots and traces into an empty folder.
4. The runner hands them to the ingest, with a key that is valid for this run only.
5. The dashboard shows the result from the database.

## Languages and tools

| Area | Built with |
|---|---|
| Server (dashboard, ingest) | Python 3.15 with the HTTP server of the standard library, no web framework |
| Interface | JavaScript (JSX) with React 19, Bootstrap 5.3 and Apache ECharts, built with Vite |
| Runner | JavaScript on Node.js, Playwright with Chromium |
| Database | PostgreSQL 18; the schema grows by numbered SQL files |
| Installation | Bash script and Docker Compose |
| Checks | GitHub Actions, gitleaks, `npm audit`, tests with plain Python, `node --test` and Playwright |

## What does the testing

| Area | Tool |
|---|---|
| Function | Playwright tests, your own or from the built-in templates |
| Accessibility | axe-core |
| SEO and loading time | Lighthouse |
| Security | our own check of certificate, redirect to HTTPS, headers and cookies |
| Load | our own load generator in the runner |
| Monitoring | our own requests from the dashboard |

## Libraries and licenses

These are the direct dependencies. The exact versions are in the `package.json` files and Dockerfiles, everything below them in the bill of
materials of each release and in `THIRD-PARTY-NOTICES.txt` of the dashboard.

| Library | Used for | License |
|---|---|---|
| React, React DOM | interface | MIT |
| Bootstrap, Bootstrap Icons | layout, symbols we have not drawn ourselves | MIT |
| Apache ECharts, echarts-for-react | charts | Apache-2.0, MIT |
| React Flow | graph of the pages of a website | MIT |
| pixelmatch | comparison of screenshots | ISC |
| Vite and its React plugin | build of the interface | MIT |
| Playwright with its Trace Viewer | browser tests, replay of a run | Apache-2.0 |
| axe-core | accessibility | MPL-2.0 |
| Lighthouse | SEO and loading time | Apache-2.0 |
| sharp with libvips | images | Apache-2.0, LGPL |
| psycopg2 | access to PostgreSQL | LGPL |
| cryptography | encryption of stored passwords | Apache-2.0 or BSD |
| argon2-cffi | password hashes | MIT |
| tzdata | time zones | Apache-2.0 |

PostgreSQL (PostgreSQL License) and Caddy (Apache-2.0) run as unchanged official images.

## Extensions

The dashboard, the ingest and the runner can load plugins, so new functions do not have to go into the core. A plugin is a Python package
that names the version of the contract it needs and registers what it brings: addresses, pages in the interface, its own tables, texts,
jobs that run regularly, or a new kind of test. An error in a plugin stops the start instead of running half of it.

- The contract with all versions is described at the top of `db/dashplugins.py`.
- A small complete example is in `db/fixtures/plugins/tb_example/`.
- The runner loads services from the folder `/runner/plugins` of its image; this edition has none.

The Enterprise edition uses this same contract.

## How data is protected

- Passwords for tests are stored encrypted (AES-256-GCM). The key is in the settings file on your server, not in the database.
- The password of the administrator is stored as an Argon2id hash only. Several wrong attempts lock the sign-in for a while.
- The database sits in an internal network without a way to the internet.
