#!/usr/bin/env bash
# Builds TestBalloon from this folder and starts it on this computer, with sample results. Run it again after a change.
#   dev/start.sh          start or rebuild
#   dev/start.sh stop     stop, the data stays
#   dev/start.sh reset    stop and delete the data
set -euo pipefail
cd "$(dirname "$0")/.."
ENV=dev/.env
PORT=${PORT:-8099}

secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
dc() { docker compose -p testballoon-dev --env-file "$ENV" -f selfhost/compose.yml -f selfhost/compose.proxy.yml -f dev/compose.yml "$@"; }

docker info >/dev/null 2>&1 || { echo "Docker is not running, or this user may not use it."; exit 1; }
if [ ! -f "$ENV" ]; then
  (umask 077
    { echo "DOMAIN=localhost"
      echo "HTTP_PORT=$PORT"
      echo "DASH_ADMIN_EMAIL=admin@example.com"
      echo "DASH_ADMIN_PASSWORD=$(secret | cut -c1-20)"
      echo "DASH_NEWS_URL=off"
      for key in POSTGRES_PASSWORD INGEST_TOKEN SESSION_SECRET DASH_CRED_KEY RUNNER_TOKEN; do echo "$key=$(secret)"; done
      # Built here, so only the two public images are needed; the others are replaced by dev/compose.yml.
      grep -E '^(POSTGRES|CADDY)_IMAGE=' selfhost/versions.env
      echo "DASHBOARD_IMAGE=testballoon-dashboard:dev"
      echo "INGEST_IMAGE=testballoon-ingest:dev"
      echo "RUNNER_IMAGE=testballoon-runner:dev"
    } >"$ENV")
fi

case ${1:-start} in
  start)
    echo "Building and starting. The first time takes some minutes and about 5 GB of disk space."
    dc up -d --build --wait --wait-timeout 300
    dc exec -T ingest python - <dev/sample_data.py
    echo
    echo "Open:      http://localhost:$(sed -n 's/^HTTP_PORT=//p' "$ENV")"
    echo "Login:     admin@example.com"
    echo "Password:  $(sed -n 's/^DASH_ADMIN_PASSWORD=//p' "$ENV")  (first login only, then your own)"
    ;;
  stop) dc stop ;;
  reset) dc down -v && rm -f "$ENV" ;;
  *) sed -n '2,5s/^# \{0,1\}//p' "$0"; exit 1 ;;
esac
