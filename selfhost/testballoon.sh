#!/usr/bin/env bash
# TestBalloon: install and update (see README.md).
#   ./testballoon.sh install
#   ./testballoon.sh update testballoon-<edition>-<version>.tar.gz
# An edition can bring files of its own in edition/, among them more commands: <command> is edition/<command>.sh.
set -euo pipefail
umask 077

PACKAGE=(README.md README.de.md compose.yml compose.https.yml compose.proxy.yml versions.env web/https.Caddyfile
  web/proxy.Caddyfile testballoon.sh)
IMAGES=(POSTGRES_IMAGE CADDY_IMAGE DASHBOARD_IMAGE INGEST_IMAGE RUNNER_IMAGE)
WAIT=${TB_WAIT:-300} # seconds until every service has to be healthy

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
dc() { docker compose --project-directory "$DIR" --env-file "$DIR/.env" "$@"; }
value() { sed -n "s/^$1=//p" "$2" | tail -n 1; } # value KEY FILE
images() { grep -E '^[A-Z]+_IMAGE=' "$1" | sort; } # images FILE
secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

usage() {
  local f
  say "Usage: ./testballoon.sh <command>"
  say "  install          install TestBalloon in this folder"
  say "  update <file>    update to testballoon-<edition>-<version>.tar.gz"
  for f in "$DIR"/edition/*.sh; do
    [ ! -f "$f" ] || printf '  %-16s ./testballoon.sh %s shows how\n' "$(basename "$f" .sh)" "$(basename "$f" .sh)"
  done
  say "  help             show this text"
}

need_docker() {
  command -v docker >/dev/null || die "Docker is not installed: https://docs.docker.com/engine/install/"
  docker info >/dev/null 2>&1 || die "Docker does not answer. Is it running, and may this user use it (try sudo)?"
  local v
  v=$(docker compose version --short 2>/dev/null) || die "The Docker Compose plugin is missing: https://docs.docker.com/compose/install/linux/"
  v=${v#v}
  [ "$(printf '2.24.0\n%s\n' "$v" | sort -V | head -n 1)" = 2.24.0 ] || die "Docker Compose 2.24 or newer is needed, found $v."
}

# The version file is only read, never run: known names and pinned images, nothing else.
check_versions() {
  local key line
  while IFS= read -r line; do
    [[ $line =~ ^TESTBALLOON_VERSION=[0-9]+\.[0-9]+\.[0-9]+$ ||
      $line =~ ^[A-Z]+_IMAGE=[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$ ]] || die "versions.env is damaged."
  done <"$1"
  for key in TESTBALLOON_VERSION "${IMAGES[@]}"; do
    [ "$(grep -c "^$key=" "$1")" = 1 ] || die "versions.env is damaged ($key)."
  done
}

# Take over the image versions into .env, everything else there stays as it is. Parts of an edition that is gone are dropped.
pin_versions() {
  local tmp="$DIR/.env.new" f files="" list
  IFS=: read -r -a list <<<"$(value COMPOSE_FILE "$DIR/.env")"
  for f in "${list[@]}"; do
    [[ $f == edition/* && ! -f $DIR/$f ]] || files+=${files:+:}$f
  done
  { say "COMPOSE_FILE=$files"; grep -vE '^(COMPOSE_FILE|TESTBALLOON_VERSION|[A-Z]+_IMAGE)=' "$DIR/.env" || true; cat "$DIR/versions.env"; } >"$tmp"
  mv "$tmp" "$DIR/.env"
}

# The images of a version file.
fetch() { # fetch FILE
  local key
  for key in "${IMAGES[@]}"; do
    pull_image "$(value "$key" "$1")" || return 1
  done
}

# The Enterprise images come from our own registry, which asks for the license key. Also used by the parts of an edition.
pull_image() { # pull_image REF
  local error registry=${1%%/*}
  error=$(docker pull -q "$1" 2>&1 >/dev/null) && return
  if [ "$registry" != registry.testballoon.com ] || ! grep -qiE 'unauthorized|denied|no basic auth' <<<"$error"; then
    printf '%s\n' "$error" >&2
    return 1
  fi
  login "$registry" && docker pull -q "$1" >/dev/null
}

login() { # login REGISTRY
  local license
  say "The Enterprise images need your license key. Create it at https://app.testballoon.com under Licenses, it is shown only once."
  read -r -s -p "License key (tbl_..., not shown while you type): " license || die "no answer given."
  say ""
  # On standard input, so the key never shows up in the process list.
  printf '%s' "$license" | docker login "$1" -u license --password-stdin >/dev/null 2>&1 ||
    { say "The registry did not accept the key. Is the license active, and is it the newest key?"; return 1; }
}

# A typing error in TEST_NETWORKS would only show up in the log of the runner. Read by the same code that sets its network filter.
check_networks() {
  [ "$(value TEST_NETWORKS "$DIR/.env")" ] || return 0
  dc run --rm --no-deps -T --entrypoint node runner -e 'import("/runner/src/netfilter.mjs")
    .then((m) => m.networks(process.env.TEST_NETWORKS)).catch((e) => { console.error(e.message); process.exit(1) })' ||
    die "Correct TEST_NETWORKS in .env, for example TEST_NETWORKS=192.168.1.0/24, and run the same command again. Nothing was changed."
}

# Everything but the database. Removed, not only stopped: a new container reads the replaced web server files.
stop() {
  local services
  mapfile -t services < <(dc config --services | grep -vx postgres)
  [ "${#services[@]}" -gt 0 ] && dc rm --stop --force "${services[@]}"
}
start() {
  # The web server reads its file without the rights of root, also when the package was unpacked for this user only.
  chmod 644 "$DIR"/web/*.Caddyfile || return 1
  dc up -d --remove-orphans --wait --wait-timeout "$WAIT"
}

ask() { # ask QUESTION PATTERN HINT -> REPLY
  while true; do
    read -r -p "$1 " REPLY || die "no answer given."
    [[ $REPLY =~ $2 ]] && return
    say "  $3"
  done
}

write_env() {
  local domain email access port="" files
  say "This sets up TestBalloon in $DIR."
  ask "Address of the dashboard, for example tests.example.com:" \
    '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$' "Lower case, without https:// and without a path."
  domain=$REPLY
  ask "E-mail address of the administrator (used to log in):" '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' \
    "Please enter a complete e-mail address."
  email=$REPLY
  say "How is the dashboard reached?"
  say "  1  TestBalloon uses ports 80 and 443 of this server and takes care of the HTTPS certificate"
  say "  2  a web server of your own on this server forwards to TestBalloon"
  ask "1 or 2:" '^[12]$' "Please answer 1 or 2."
  access=$REPLY
  files=compose.yml:compose.https.yml
  if [ "$access" = 2 ]; then
    files=compose.yml:compose.proxy.yml
    ask "Free port for your web server, for example 8090:" '^[1-9][0-9]{3,4}$' "A number from 1024 to 65535."
    port=$REPLY
    { [ "$port" -ge 1024 ] && [ "$port" -le 65535 ]; } || die "The port must be between 1024 and 65535."
  fi
  {
    say "# Settings and secrets of this installation. Keep a copy in a safe place, never share it."
    say "COMPOSE_FILE=$files"
    say "DOMAIN=$domain"
    [ -z "$port" ] || say "HTTP_PORT=$port"
    say "DASH_ADMIN_EMAIL=$email"
    say "# First login only, worthless once you changed it."
    say "DASH_ADMIN_PASSWORD=$(secret | cut -c1-20)"
    local key
    for key in POSTGRES_PASSWORD INGEST_TOKEN SESSION_SECRET DASH_CRED_KEY RUNNER_TOKEN; do say "$key=$(secret)"; done
  } >"$DIR/.env.new"
  mv "$DIR/.env.new" "$DIR/.env"
}

install() {
  need_docker
  [ "$(uname -m)" = x86_64 ] || die "The images run on x86_64 servers only."
  check_versions "$DIR/versions.env"
  local mb
  mb=$(awk '/^MemTotal/ {print int($2 / 1024)}' /proc/meminfo)
  [ "$mb" -ge 3500 ] || say "Warning: this server has $mb MB of memory, 4 GB are recommended."
  if [ -f "$DIR/.env" ]; then
    say "Settings found in .env, continuing with them."
  else
    write_env
  fi
  pin_versions
  say "Fetching the images, this takes a few minutes."
  fetch "$DIR/versions.env" || die "The images could not be fetched. Run the same command again, your answers are kept."
  check_networks
  start || die "Not every service started. Look at: docker compose logs"
  local domain
  domain=$(value DOMAIN "$DIR/.env")
  say ""
  say "TestBalloon $(value TESTBALLOON_VERSION "$DIR/.env") is running: https://$domain"
  if [ "$(value HTTP_PORT "$DIR/.env")" ]; then
    say "Let your web server forward https://$domain to http://127.0.0.1:$(value HTTP_PORT "$DIR/.env") (example in README.md)."
  else
    say "The HTTPS certificate is fetched now. $domain has to point to this server, ports 80 and 443 have to be open."
  fi
  say "First login: $(value DASH_ADMIN_EMAIL "$DIR/.env") / $(value DASH_ADMIN_PASSWORD "$DIR/.env")"
  say "At the first login you choose your own password, the one above stops working then."
}

restore_database() {
  dc up -d --wait --wait-timeout "$WAIT" postgres || return 1
  dc exec -T postgres dropdb -U sqa --force --if-exists sqa || return 1
  dc exec -T postgres createdb -U sqa sqa || return 1
  dc exec -T postgres pg_restore -U sqa -d sqa --exit-on-error <"$BACKUP/database.dump"
}

# Put the saved state back: files, settings, database.
rollback() {
  local f
  trap '' INT TERM HUP
  say "The update failed, going back to the previous version."
  dc logs --no-color --tail 200 >"$BACKUP/failed-update.log" 2>&1 || true
  stop || true
  for f in "${PACKAGE[@]}" .env; do
    if [ -f "$BACKUP/$f" ]; then
      cp -p "$BACKUP/$f" "$DIR/$f.new"
      mv "$DIR/$f.new" "$DIR/$f"
    fi
  done
  rm -rf "$DIR/edition"
  [ ! -d "$BACKUP/edition" ] || cp -rp "$BACKUP/edition" "$DIR/edition"
  if ! restore_database || ! start; then
    die "Going back failed as well. Nothing is lost: database and settings are in $BACKUP."
  fi
  die "The previous version is running again. Details: $BACKUP/failed-update.log"
}

switch() { # switch FOLDER: take over the files of the new package and start it
  local f
  for f in "${PACKAGE[@]}"; do mv "$1/$f" "$DIR/$f" || return 1; done
  rm -rf "$DIR/edition"
  [ ! -d "$1/edition" ] || mv "$1/edition" "$DIR/edition" || return 1
  pin_versions && start
}

update() {
  local archive=${1:-} new f old_version new_version wanted=("${PACKAGE[@]}")
  [ -n "$archive" ] || die "Usage: ./testballoon.sh update testballoon-<edition>-<version>.tar.gz"
  [ -f "$archive" ] || die "There is no file $archive. Nothing was changed."
  [ -f "$DIR/.env" ] || die "Nothing is installed here. Start with: ./testballoon.sh install"
  need_docker
  new=$(mktemp -d "$DIR/.update.XXXXXX")
  # shellcheck disable=SC2064 # the path is fixed now
  trap "rm -rf '$new'" EXIT
  # Only the files of the package are taken, whatever else the archive holds.
  ! grep -q '^testballoon/edition/' <<<"$(tar -tzf "$archive" 2>/dev/null)" || wanted+=(edition)
  tar -xzf "$archive" -C "$new" -p --no-same-owner --strip-components=1 "${wanted[@]/#/testballoon/}" ||
    die "This is not a complete TestBalloon package. Nothing was changed."
  for f in "${PACKAGE[@]}"; do [ -f "$new/$f" ] && [ ! -L "$new/$f" ] || die "The package is damaged ($f). Nothing was changed."; done
  [ -z "$(find "$new" ! -type f ! -type d)" ] || die "The package is damaged (edition). Nothing was changed."
  check_versions "$new/versions.env"
  old_version=$(value TESTBALLOON_VERSION "$DIR/.env")
  new_version=$(value TESTBALLOON_VERSION "$new/versions.env")
  # The same version with other images is the change between open source and Enterprise.
  [ "$old_version" != "$new_version" ] || [ "$(images "$DIR/.env")" != "$(images "$new/versions.env")" ] || { say "Version $old_version is already installed."; return; }
  [ "$(printf '%s\n%s\n' "$old_version" "$new_version" | sort -V | head -n 1)" = "$old_version" ] ||
    die "Version $new_version is older than the installed $old_version."
  # A new PostgreSQL major version cannot read the old data directory.
  local pg='s/^[^:]*:([0-9]+).*/\1/'
  [ "$(value POSTGRES_IMAGE "$DIR/.env" | sed -E "$pg")" = "$(value POSTGRES_IMAGE "$new/versions.env" | sed -E "$pg")" ] ||
    die "This package needs another PostgreSQL version. Follow the release notes. Nothing was changed."

  say "Updating from $old_version to $new_version."
  fetch "$new/versions.env" || die "An image could not be fetched. Nothing was changed."
  BACKUP="$DIR/backups/$(date +%Y%m%d-%H%M%S)-$old_version"
  mkdir -p "$BACKUP/web"
  for f in "${PACKAGE[@]}" .env; do [ ! -f "$DIR/$f" ] || cp -p "$DIR/$f" "$BACKUP/$f"; done
  [ ! -d "$DIR/edition" ] || cp -rp "$DIR/edition" "$BACKUP/edition"
  if ! stop || ! dc exec -T postgres pg_dump -U sqa -Fc sqa >"$BACKUP/database.dump"; then
    start || true
    die "The database could not be saved. The previous version keeps running."
  fi
  # From here on every failure goes back, also a closed terminal.
  trap rollback INT TERM HUP
  switch "$new" || rollback
  trap - INT TERM HUP
  say "TestBalloon $new_version is running. The state before the update is in $BACKUP."
}

main() {
  DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  [[ $DIR != *[[:space:]\'\":]* ]] || die "Please use a folder without spaces, quotes or colons in its path."
  # Settings come from .env only, not from the shell of whoever runs this.
  unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES DOMAIN HTTP_PORT DASH_ADMIN_EMAIL \
    DASH_ADMIN_PASSWORD DASH_NEWS_URL DASH_REGISTER_URL POSTGRES_PASSWORD INGEST_TOKEN SESSION_SECRET DASH_CRED_KEY RUNNER_TOKEN TEST_NETWORKS \
    SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD SMTP_FROM SMTP_SECURITY "${IMAGES[@]}" "${!BACKUP_@}" "${!FILES_S3_@}" "${!SSO_@}"
  cd "$DIR"
  case ${1:-} in
    install) install ;;
    update) update "${2:+$(cd "$OLDPWD" && realpath -- "$2" 2>/dev/null || printf '%s' "$2")}" ;;
    help | -h | --help) usage ;;
    *)
      if [[ ${1:-} =~ ^[a-z]+$ ]] && [ -f "edition/$1.sh" ]; then
        [ -f .env ] || die "Nothing is installed here. Start with: ./testballoon.sh install"
        need_docker
        # shellcheck source=/dev/null
        . "edition/$1.sh"
        "edition_$1" "${@:2}"
      else
        usage >&2
        exit 1
      fi
      ;;
  esac
}

main "$@"
exit
