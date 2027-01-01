# TestBalloon on your own server

This package runs TestBalloon on your own server, all data stays there. The open source edition covers one domain, one administrator,
one run at a time and one weekly test. The [Enterprise edition](#enterprise-edition) needs a license.

[Deutsch](README.de.md)

## What you need

- a Linux server (x86_64) with 4 GB of memory and 20 GB of free disk space
- [Docker](https://docs.docker.com/engine/install/) with the Compose plugin 2.24 or newer
- an address for the dashboard, for example `tests.example.com`, that points to this server

## Install

Download the package `testballoon-os-<version>.tar.gz` from the [releases](https://github.com/haubergmbh/testballoon/releases), unpack it and start the script. It asks for the address, your e-mail address and how the dashboard is reached.

```bash
tar -xzf testballoon-os-<version>.tar.gz
cd testballoon
./testballoon.sh install
```

At the end it shows the address and the password for the first login. If something went wrong, run the same command again.

**HTTPS:** With answer 1 TestBalloon uses ports 80 and 443 and takes care of the certificate itself. With answer 2 your own web
server on the same server does that and forwards to the port you chose. An example for nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 300s;
    client_max_body_size 20m;
}
```

## Enterprise edition

Enterprise is coming in 2027. [Sign up](https://app.testballoon.com/login/signup.php) to request beta access. The package is installed the same way. The script also asks for your license key
(`tbl_...`), because the images come from `registry.testballoon.com`. You create the key at
[app.testballoon.com](https://app.testballoon.com) under "Licenses". Docker keeps it on the server for later updates. After the first
login, enter the same key in the dashboard under "Settings" to unlock the features.

- **Switch from open source:** run `./testballoon.sh update` with the Enterprise package of the same or a newer version. Your data stays.
- **Back to open source:** the open source edition covers one domain. In the Enterprise dashboard choose "Export data", then
  "For OS (one domain)". Install the open source package on a new server and, while it is still empty, run there in the folder
  `testballoon`: `docker compose exec -T ingest python app.py restore - < export.tar.gz`. Results, functional tests and monitoring
  of this domain come along. Passwords, load tests and additional accounts do not. Afterwards add the domain again under "Domains"
  and prove it with the new file.
- **Move to another Enterprise dashboard:** choose "Export data", then "For Enterprise". Install the Enterprise package on the new
  server and, while it is still empty, run there: `docker compose exec -T ingest python app.py import - < export.tar.gz`. If you
  exported the passwords too, run
  `read -rsp 'Export password: ' EXPORT_PASSWORD; export EXPORT_PASSWORD; docker compose exec -T -e EXPORT_PASSWORD ingest python app.py import --with-passwords - < export.tar.gz` instead. Prove the
  domains again. Schedules and monitoring are paused, so that nothing runs twice. Switch them on once the old dashboard is off.
- **New key:** the old one stops working, also for the images. The script asks for the new one at the next update.
- **License ended:** the installed version keeps running with the open source features. New images need an active license.
- **Firewall:** the server needs HTTPS access to `registry.testballoon.com`, `app.testballoon.com` and the storage the registry points to.

### Backups to your own S3 storage

`./testballoon.sh backup setup` asks for the storage and shows the emergency sheet. Keep the sheet away from this server: without it
nobody can read the backups. From then on a backup is made every day, encrypted before it leaves the server. The time is set in the
dashboard under "Backups".

| Command | What it does |
|---|---|
| `./testballoon.sh backup create` | saves now, with `--cold` while the services are stopped |
| `./testballoon.sh backup list` | shows the backups |
| `./testballoon.sh backup verify latest` | tests the newest backup, your data is not touched |
| `./testballoon.sh backup restore <id>` | brings a backup back, the present state is saved first |
| `./testballoon.sh backup undo` | back to the state before the last restore |

**Move to a new server:** install the same or the next version there, run `backup setup` with the backup password from the emergency
sheet, then `backup restore latest`. Schedules and monitoring stay paused until you switch them on under "Backups", so that nothing
runs twice while the old server is still on.

## Update

Nothing updates by itself. Get the new package and run in the folder of your installation:

```bash
./testballoon.sh update /path/to/testballoon-<edition>-<version>.tar.gz
```

The script fetches the images, saves the database and settings in `backups/`, and switches to the new version. If the new
version does not start, the previous one comes back with its data. Start the update while no test is running.

## Good to know

- **Secrets:** `.env` holds all passwords and keys. Keep a copy in a safe place: without `DASH_CRED_KEY` stored login data for
  your tests and your mail server cannot be read any more.
- **Websites in your own network:** The tests reach public addresses only, so that a tested website cannot lead them into your
  network. To test a website with a private address, add its network to `.env`, for example `TEST_NETWORKS=192.168.1.0/24`
  (several with commas), and run `./testballoon.sh install` again. Name only what you need. The services of TestBalloon and the
  addresses cloud providers reserve for their servers stay closed.
- **Backup:** Results and settings are in the volume `testballoon_pg`, screenshots in `testballoon_screenshots`. Include both and
  `.env` in the backup of your server. The copies in `backups/` hold the database only and are never deleted by the script.
- **Forgot the password:** `docker compose exec dashboard python server.py reset-admin`
- **State and logs:** `docker compose ps` and `docker compose logs dashboard`
- **E-mail notices:** The dashboard can send a mail when a monitored page is down or its certificate expires soon. Under "Settings",
  "Notices by e-mail", enter your mail server, send yourself a test mail and add the addresses. If you prefer `.env`, set `SMTP_HOST`,
  `SMTP_FROM`, `SMTP_USER`, `SMTP_PASSWORD='your password'` and if needed `SMTP_SECURITY` (`starttls`, `tls` or `none`) and `SMTP_PORT`, then
  run `./testballoon.sh install` again. What is saved in the dashboard takes precedence. If the whole server is down, the dashboard cannot
  send a mail. For that you need a check from outside.
- **News:** The dashboard fetches short news from testballoon.com once an hour and sends no data about your installation. To
  switch that off, add `DASH_NEWS_URL=off` to `.env` and run `./testballoon.sh install` again.
