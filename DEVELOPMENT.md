# Development

How the parts work and which rules a change has to follow. Start with [CONTRIBUTING.md](CONTRIBUTING.md); the overview of the parts
is in [ARCHITECTURE.md](ARCHITECTURE.md).

The prefix `sqa` in names of tables, CSS classes, cookies and headers stands for software quality assurance.

## Start it on your computer

**Everything with one command.** You need Docker with Compose 2 and BuildKit, on an x86-64 computer with about 10 GB of free disk space:

```bash
dev/start.sh          # build and start, run it again after a change
dev/start.sh stop     # stop, the data stays
dev/start.sh reset    # stop and delete the data
```

It opens at `http://localhost:8099` with sample results from `dev/sample_data.py` and prints the first password. Another port: `PORT=8100 dev/start.sh`
at the first start. The settings are in `dev/.env`. It uses the compose file of the installation package, so it runs like a real installation.

The two ways below start faster, but only parts of it. They need Git, Python 3.14 or newer and Node.js 24 or newer. The commands are for Linux and
macOS, on Windows use WSL.

**The interface with example data** needs no database and no sign-in. It opens at `http://127.0.0.1:8099`; after a change build again and reload.

```bash
(cd dashboard/frontend && npm ci && npm run build)
python3 dashboard/smoke/serve.py
```

**The real dashboard** needs a database, here a throwaway one in Docker:

```bash
docker run -d --name tb-dev-db -p 127.0.0.1:5432:5432 \
  -e POSTGRES_USER=sqa -e POSTGRES_PASSWORD=sqa -e POSTGRES_DB=sqa postgres:18-alpine
python3 -m venv .venv && . .venv/bin/activate
pip install argon2-cffi cryptography psycopg2-binary tzdata
ln -s frontend/dist dashboard/static

export PGHOST=127.0.0.1 PGUSER=sqa PGPASSWORD=sqa PGDATABASE=sqa PGSSLMODE=disable
export SESSION_SECRET=$(openssl rand -hex 32) RUNNER_TOKEN=$(openssl rand -hex 32) DASH_CRED_KEY=$(openssl rand -hex 32)
export DASH_ADMIN_EMAIL=admin@example.com DASH_ADMIN_PASSWORD=start-password-123 DASH_NEWS_URL=off
(cd dashboard && PYTHONPATH=../db python3 server.py)
```

Open `http://localhost:8090`, sign in and choose a new password. The dashboard listens on all network interfaces, so start it only in a network
you trust. Runner and ingest are not part of this; for real test runs use `dev/start.sh`.

## Build the images yourself

All three images can be built from this repository, without an account and without our registry. The base images are public and pinned by
digest. You need Docker with BuildKit, some GB of free disk space and the root of the repository as the current folder:

```bash
docker build -f dashboard/Dockerfile --build-arg DASHBOARD_VERSION=own -t testballoon-dashboard:own .
docker build -f ingest/Dockerfile --build-arg SERVICE_VERSION=own -t testballoon-ingest:own .
docker build -f runner/Dockerfile --build-arg SERVICE_VERSION=own -t testballoon-runner:own .
```

There are two ways to run them with the package from `selfhost/`:

- **To try something out:** install as usual, then enter your images in `.env` in the folder of the installation and start again. The next
  `install` or `update` puts the released images back.

  ```bash
  sed -i -E 's#^(DASHBOARD|INGEST|RUNNER)_IMAGE=.*#\1_IMAGE=testballoon-\L\1\E:own#' .env
  docker compose up -d --wait
  ```

- **Permanently:** push the images to your own registry and enter them in `selfhost/versions.env` before `./testballoon.sh install`, each as
  `<registry>/<name>:<tag>@sha256:<digest>`. `docker push` shows the digest.

## Releases

The workflow `release` builds the three images, tests an installation with them and drafts a release with the installation package and the
bill of materials of each image (SPDX). The base images are pinned by digest. The frontend build writes the licenses of the bundled
packages to `THIRD-PARTY-NOTICES.txt`.

Every pull request runs `.github/workflows/ci.yml`: gitleaks, Python tests (3.14 + 3.15), frontend unit tests +
build + `npm audit` (Node 24 + 26) and the Playwright smoke. Each job has a time limit.

## Accessibility

The dashboard has to pass what it checks on other websites. `dashboard/smoke/a11y.spec.mjs` runs axe on every page and walks through with the
keyboard; add a new page to its list. What a change has to keep intact:

- One `h1` per page, it comes from `AreaHead`. Cards start with `h2`, parts of a card with `h3`; classes such as `h6` only set the size.
- A window over the page has `role="dialog"`, `aria-modal="true"` and a name. `dialogfocus.js` then keeps the keyboard inside, closing with Escape is up to the dialog.
- Everything a click does also works with the keyboard: use `button` and `a`, never a `div` with `onClick` alone.
- An icon is `aria-hidden="true"`, a button that shows only an icon has an `aria-label`. State is never told by colour alone.

## Database migrations

Schema changes go **only** through numbered SQL files in `db/migrations/` (`0001_baseline.sql`, `0002_<name>.sql`, …,
no gaps). Ingest and dashboard both run `db/dbmigrate.py` at start; a Postgres advisory lock lets only one apply,
`schema_migrations` records version + checksum. Rules: forward only (rollback = backup
restore), never edit a released file (`former.sha256` lists the accepted earlier texts from before the first public version), a service refuses to start when the DB is newer than its image, destructive
changes in two releases. Images are built from the repo root so both carry `db/`. Tests: `db/test_dbmigrate.py`
(pure) and `db/test_dbmigrate_pg.py` (real Postgres, upgrade from the pre-migration schema + rerun = no-op).

## Self-hosting package

`selfhost/` is what users of the open source edition install: `testballoon.sh install` and `testballoon.sh update <package>`.
`versions.env` names the released images. `selfhost/test_install.sh` (needs Docker) checks installation, update and rollback.

## Local login

There is one local admin, `DASH_ADMIN_EMAIL` is required. Runs need the local runner (`RUNNER_TOKEN`). The admin is created on first start from `DASH_ADMIN_EMAIL` + `DASH_ADMIN_PASSWORD` (≥ 12 characters) and
must change the password at first login; afterwards only the Argon2id hash in `dash_local_account` counts, the
`.env` password is ignored and may be removed. Five failed logins lock the account (60 s, doubling, max. 15 min).
Forgotten password: `docker compose exec dashboard python server.py reset-admin` prints a one-time password
(forced change, all sessions end). Tests: `dashboard/test_localauth.py` (pure), `test_localauth_pg.py` +
`test_localauth_http.py` (real Postgres).

## Editions and plugins

This repository is the complete **open source edition**. The Enterprise edition is the same image plus plugin packages in `DASH_PLUGINS_DIR` (default
`/app/plugins`), built `FROM` this image outside of this repository.
The contract and its versions are described at the top of `db/dashplugins.py`. A plugin names the version it needs,
`PLUGIN = {"name", "api": <version>}`, and registers through `register(api)`: `api.service`, `api.context`, `api.cli`,
`api.route("GET", …)` (dashboard only, served after all core routes), `api.feature` and more. Any
plugin error stops the start. `/api/config` reports `edition` (`os`|`enterprise`) and `features`; the interface shows
what the plugins bring along and has no Enterprise pages of its own. A plugin can raise the limits of the open source edition (one domain, one run at
a time) one by one through `api.limit`. What depends on who runs the dashboard is the class `Control` in
`dashboard/server.py`; a plugin replaces its methods through `api.control` and brings the cloud engine through `api.engine`.
`dashboard/test_os_core.py` fails when Enterprise code
gets into this repository. Tests: `db/test_dashplugins.py`.

## Export / import / restore

Archive: one `.tar.gz` with `manifest.json` (format, schema version, row counts, SHA-256 of every member, optional
`edition` + `domains`), `data/<table>.jsonl` (runs, findings, screenshots, traces, notes, tags, AI evaluations, saved tests; ids
and hidden flags kept) and the referenced files under `files/screenshots/` + `files/traces/`. Not included:
local accounts. The archive is not encrypted, passwords
are left out unless an export password is set (see below). Reader + writer live in `db/dataexport.py` (the only place that knows the format).

- **Full export and import** come with a plugin of the Enterprise edition. The open source edition offers all results as one JSON file
  (`db/resultexport.py`), which cannot be read back.
- **Restore** is part of the open source edition, so that you can always return from Enterprise (only into an empty dashboard, same or older schema, at most
  one domain; runs in `ingest`, which mounts the stores writable):
  `docker compose exec -T ingest python app.py restore - < export.tar.gz`.
  The archive is verified completely before anything is written; rows go in one transaction that commits only
  after all files are in place. Tests: `db/test_dataexport.py` (pure), `db/test_dataexport_pg.py` (roundtrip,
  restore CLI, one-domain limit, run filter).

## Colours

All colours are the variables `--tb-*` in `styles.css`: one set for light, dark and high contrast each, chosen by `data-bs-theme` and
`data-contrast` on `<html>` (`src/theme.js`). Never write a fixed colour in a component, and name chart colours as `'var(--tb-…)'`:
`EChart.jsx` replaces them. `test/theme.test.mjs` checks the contrast of every set. The login page has its own copy in `localauth.py`
and knows the choice from the cookie `sqa_look`. `src/early.js` sets the appearance before the first paint, with the rules of `theme.js`.

## Test library

Saved Playwright specs live in the table `sqa_spec` (code `db/speclib.py`). The validator refuses what a
Playwright test does not need (other modules, `eval`); it catches mistakes and is no sandbox. A saved test is code that runs in the
runner container, so only administrators may add one and it has to come from someone they trust. The cases are in `db/fixtures/spec_validator_cases.json`. Tests: `db/test_speclib.py`, `db/test_speclib_pg.py`, `dashboard/test_server_http.py`,
`dashboard/test_localauth_http.py`, `ingest/test_app_http.py`.

## Run settings and credentials

Per-kind run settings (`sqa_setting`, key target + kind), screenshot
parameter dimensions and the credential library (`sqa_cred`, `cred:<label>`) live in this dashboard (migration 0005,
code `db/configlib.py`). Passwords are stored only as AES-256-GCM ciphertext under `DASH_CRED_KEY` (64 hex chars,
`openssl rand -hex 32`, `.env` of dashboard **and** ingest, never the DB; the AAD binds a ciphertext to its row). No
endpoint returns a password; without the key, saving a password is refused (`cred_key_missing`). Lose the key and
the passwords must be entered again.
Export: rows always without passwords; with an export password (Enterprise, ≥ 12 chars)
they go in `secrets.json.enc` (scrypt + AES-256-GCM) and are sealed again with the target's key on import.
Tests: `db/test_configlib.py`, `db/test_configlib_pg.py`, `dashboard/test_config_http.py`, `ingest/test_app_http.py`.

## Runner

`runner/` is one Node service for QA (library specs), accessibility (axe), Lighthouse and the
basic security check.

- Jobs: table `runner_job` (migration 0004), code `db/runnerq.py`. The dashboard serves the internal API on
  `RUNNER_PORT` (default 8091, Docker network only, never through the web server) with bearer `RUNNER_TOKEN` (≥ 32 chars):
  `POST /internal/runner/claim|heartbeat|finish`. It runs one job at a time; a plugin can raise
  that with `RUNNER_CONCURRENCY` (1–4).
- Results go to the ingest with a per-run write token (only while the job runs, only its `run_uuid`, only
  `/ingest`, `/screenshot`, `/trace`). The runner has no database, no keys, no Docker socket.
- Domain proof: `https://<domain>/tb-uuid.txt` must hold the token from the page "Domains"; checked when a job is
  created (cached 10 min, fail-closed, no redirects).
- Each job runs in a child process: empty work dir, scrubbed env (no token), time limit (`RUNNER_TIMEOUT_S`,
  default 900), Node heap limit (`RUNNER_MODULE_MEM_MB`, default 1024). tini is PID 1 and gets no token
  (entrypoint passes it on stdin), so do **not** set compose `init: true`.
- Memory (peak RSS of the module process tree, upper bound): basic check ~0.2 GB, accessibility ~0.7 GB,
  QA and Lighthouse ~0.9 GB. Plan 2 GB RAM for one slot.

```yaml
  runner:
    image: ghcr.io/haubergmbh/testballoon-runner:<version>
    environment:
      RUNNER_TOKEN: ${RUNNER_TOKEN}          # same value as the dashboard's
      DASHBOARD_RUNNER_URL: http://dashboard:8091
      INGEST_URL: http://ingest:8080
    user: root                             # only to set the network filter, see below
    cap_drop: [ALL]
    cap_add: [NET_ADMIN, SETUID, SETGID, SETPCAP]
    security_opt: [no-new-privileges:true]
    read_only: true
    tmpfs: [/tmp:size=1g]
    shm_size: 512m
```
Tests: `runner` (`npm test`), `db/test_runnerq_pg.py`, `dashboard/test_runner_http.py`, `ingest/test_app_http.py`.

**Network filter:** Started as root, the entrypoint sets nftables rules in the network of the container (`runner/src/netfilter.mjs`) and then
gives up all rights. Open are the two services above, the name servers in use and public addresses; `TEST_NETWORKS` allows private networks. Started as
`pwuser` there is no filter; then something outside has to limit the network.

**Runner plugins:** Additional services load from `/runner/plugins/*/service.mjs` (`start({ log, env, token })`).
The open source image has none. `RUNNER_SLOTS=0` runs plugins only, no jobs.
Dashboard plugins can add `GET` and `POST` routes (`route("POST", path, fn(handler, body))`) and tunnel a WebSocket with
`handler.ws_tunnel((host, port), path, extra_headers)`; core POST paths stay reserved.

## Status page

`/status` shows every Docker service with its state and the values it reports itself; nothing needs the Docker socket.
- Dashboard, ingest and runner read their own container limits (cgroup v2): `db/servicestats.py`, `runner/lib/container-stats.mjs`.
  The ingest stores its values in `dash_kv` (`status:ingest`), the runner sends them with `claim` and `heartbeat`.
- `STATUS_PROBES` (dashboard) adds services that are only probed: `name=url,…` with the names `runner` and `web`
  and `http(s)://` or `tcp://host:port`, e.g. `web=http://web:8080/healthz`. Use names that are unique on shared networks.
Tests: `db/test_servicestats.py`, `runner/test/container-stats.test.mjs`, `dashboard/test_runner_http.py`.

## Addresses of the pages

Pages have their own address (`/security`, `/security/runs/<run_uuid>`, `dashboard/frontend/src/routes.js`); the language is
`?lang=de|en`. After a login the browser returns to the requested page (cookie `sqa_return`, `server.py is_page_path`).
