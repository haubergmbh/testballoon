#!/usr/bin/env bash
# Full run of the package with real containers: install, update, failed update with rollback.
# Needs Docker, port 80 on localhost for a throwaway registry and locally built images. Run before every release:
#   DASHBOARD=<image> INGEST=<image> RUNNER=<image> [POSTGRES=… CADDY=… REGISTRY=…] selfhost/test_install.sh
set -euo pipefail
SRC=$(cd "$(dirname "$0")" && pwd)
: "${DASHBOARD:?}" "${INGEST:?}" "${RUNNER:?}"
POSTGRES=${POSTGRES:-postgres:18-alpine} CADDY=${CADDY:-caddy:2-alpine} REGISTRY=${REGISTRY:-registry:3}
WORK=$(mktemp -d)
export TB_WAIT=${TB_WAIT:-90}
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok - $*"; }
cleanup() {
  (cd "$WORK/testballoon" 2>/dev/null && docker compose down -v >/dev/null 2>&1) || true
  docker rm -f tb-test-registry >/dev/null 2>&1 || true
  docker network rm tb-test-registry >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

docker network create tb-test-registry >/dev/null
docker run -d --name tb-test-registry --network tb-test-registry -p 127.0.0.1:80:5000 "$REGISTRY" >/dev/null
sleep 2
push() { # push IMAGE NAME:TAG -> pinned reference
  docker tag "$1" "localhost/$2"
  local digest
  digest=$(docker push "localhost/$2" | grep -oE 'sha256:[0-9a-f]{64}' | tail -n 1)
  echo "localhost/$2@$digest"
}
package() { # package VERSION DASHBOARD-REFERENCE [with an edition/ folder] -> archive
  local dir="$WORK/build/testballoon"
  rm -rf "$WORK/build" && mkdir -p "$dir"
  tar -C "$SRC" --exclude 'test_*' -cf - . | tar -C "$dir" -xf -
  printf '%s\n' "TESTBALLOON_VERSION=$1" "POSTGRES_IMAGE=$PG" "CADDY_IMAGE=$CA" "DASHBOARD_IMAGE=$2" "INGEST_IMAGE=$IN" \
    "RUNNER_IMAGE=$RU" >"$dir/versions.env"
  if [ "${3:-}" ]; then
    mkdir "$dir/edition"
    printf 'edition_hello() { say "hello $1 from %s"; }\n' "$1" >"$dir/edition/hello.sh"
    printf 'services:\n  extra:\n    image: ${CADDY_IMAGE:?}\n    command: [sleep, "9999"]\n' >"$dir/edition/compose.extra.yml"
  fi
  tar -C "$WORK/build" -czf "$WORK/testballoon-os-$1.tar.gz" testballoon
}
PG=$(push "$POSTGRES" postgres:18) CA=$(push "$CADDY" caddy:2) IN=$(push "$INGEST" ingest:1) RU=$(push "$RUNNER" runner:1)
D1=$(push "$DASHBOARD" dashboard:1)
D2=$(printf 'FROM %s\nLABEL release=2\n' "$DASHBOARD" | docker build -q -t tb-test-2 - >/dev/null && push tb-test-2 dashboard:2)
D3=$(printf 'FROM %s\nCMD ["false"]\n' "$DASHBOARD" | docker build -q -t tb-test-3 - >/dev/null && push tb-test-3 dashboard:3)
package 9.0.1 "$D1"; package 9.0.2 "$D2" edition; package 9.0.3 "$D3"; package 9.0.4 "$D1"

(umask 077; tar -C "$WORK" -xzf "$WORK/testballoon-os-9.0.1.tar.gz") # as on a server that keeps new files private
cd "$WORK/testballoon"
T0=$SECONDS
printf '%s\n' "https://bad" "tests.example.com" "nobody" "admin@example.com" 2 8099 | ./testballoon.sh install >"$WORK/out" 2>&1 ||
  { cat "$WORK/out"; fail install; }
ok "installed in $((SECONDS - T0)) s"
grep -q "First login: admin@example.com" "$WORK/out" || fail "no first login shown"
[ "$(stat -c %a .env)" = 600 ] || fail "the settings are readable for others"
curl -fsS -o /dev/null http://127.0.0.1:8099/healthz || fail "not reachable"
grep -qi "<form" <<<"$(curl -fsS http://127.0.0.1:8099/login)" || fail "no login page"
[ "$(docker compose ps --format '{{.Ports}}' | grep -oE '[0-9.]+:[0-9]+->' | sort -u)" = "127.0.0.1:8099->" ] || fail "other ports are open"
ok "only the chosen local port is open"
reach() { # reach HOST PORT, from the tests of the runner
  docker compose exec -T -u pwuser runner node -e '
    const s = require("net").connect({ host: process.argv[1], port: process.argv[2], timeout: 3000 })
    const end = (x) => { console.log(x); process.exit() }
    s.on("connect", () => end("open")).on("error", (e) => end(e.code)).on("timeout", () => end("timeout"))' "$1" "$2"
}
site=$(docker inspect -f '{{(index .NetworkSettings.Networks "tb-test-registry").IPAddress}}' tb-test-registry)
docker network connect tb-test-registry "$(docker compose ps -q runner)"
[ "$(reach dashboard 8091) $(reach ingest 8080)" = "open open" ] || fail "the runner does not reach its services"
for to in "dashboard 8090" "web 8081" "$site 5000" "169.254.169.254 80"; do
  [ "$(reach ${to% *} ${to#* })" = ECONNREFUSED ] || fail "the runner reaches $to"
done
docker compose exec -T -u pwuser runner nft flush ruleset 2>/dev/null && fail "a test can remove the network filter"
before=$(docker compose ps -q runner)
echo "TEST_NETWORKS=192.168.1.0/240" >>.env
./testballoon.sh install >"$WORK/out" 2>&1 && fail "a wrong network was accepted"
grep -q '"192.168.1.0/240" is not a network' "$WORK/out" || { cat "$WORK/out"; fail "no reason for the wrong network"; }
[ "$(docker compose ps -q runner)" = "$before" ] || fail "a wrong network stopped the runner"
sed -i "s#^TEST_NETWORKS=.*#TEST_NETWORKS=${site%.*}.0/24#" .env
./testballoon.sh install >"$WORK/out" 2>&1 || { cat "$WORK/out"; fail "private network"; }
docker network connect tb-test-registry "$(docker compose ps -q runner)"
[ "$(reach "$site" 5000) $(reach dashboard 8090)" = "open ECONNREFUSED" ] || fail "TEST_NETWORKS does not work"
ok "the runner reaches private networks only when they are allowed"

sql() { docker compose exec -T postgres psql -U sqa -d sqa -Atc "$1"; }
sql "CREATE TABLE keep_me (v text); INSERT INTO keep_me VALUES ('before')" >/dev/null
cp .env "$WORK/env1"
printf '%s\n' "$(sed 's/^DASHBOARD_IMAGE=.*/DASHBOARD_IMAGE=$(touch pwned)/' versions.env)" >"$WORK/bad.env"
mkdir -p "$WORK/bad/testballoon" && tar -C "$WORK/bad" -xzf "$WORK/testballoon-os-9.0.2.tar.gz"
cp "$WORK/bad.env" "$WORK/bad/testballoon/versions.env"
tar -C "$WORK/bad" -czf "$WORK/bad.tar.gz" testballoon
./testballoon.sh help | grep -q "update <file>" || fail "no help"
out=$(./testballoon.sh update /no/such/file.tar.gz 2>&1) && fail "a missing file was accepted"
[ "$out" = "Error: There is no file /no/such/file.tar.gz. Nothing was changed." ] || fail "missing file: $out"
if ./testballoon.sh update "$WORK/bad.tar.gz" >/dev/null 2>&1; then fail "a damaged package was accepted"; fi
[ ! -e pwned ] && cmp -s .env "$WORK/env1" || fail "a damaged package changed something"
ok "damaged package refused"

(cd "$WORK" && testballoon/testballoon.sh update testballoon-os-9.0.2.tar.gz) >"$WORK/out" 2>&1 || { cat "$WORK/out"; fail update; }
[ "$(docker compose ps dashboard --format '{{.Image}}')" = "$D2" ] || fail "the old image still runs"
[ "$(sql 'SELECT v FROM keep_me')" = before ] || fail "data lost"
for key in POSTGRES_PASSWORD SESSION_SECRET DASH_CRED_KEY DOMAIN; do
  [ "$(grep "^$key=" .env)" = "$(grep "^$key=" "$WORK/env1")" ] || fail "$key changed"
done
curl -fsS -o /dev/null http://127.0.0.1:8099/healthz || fail "not reachable after the update"
[ -n "$(find backups -path "*-9.0.1/database.dump" -size +0)" ] || fail "no copy of the database"
ok "updated, data and secrets kept"
[ "$(./testballoon.sh hello you)" = "hello you from 9.0.2" ] || fail "the command of the edition is missing"
if ./testballoon.sh ../versions >/dev/null 2>&1 || ./testballoon.sh bye >/dev/null 2>&1; then fail "an unknown command was accepted"; fi
sed -i 's#^COMPOSE_FILE=.*#&:edition/compose.extra.yml#' .env && ./testballoon.sh install >"$WORK/out" 2>&1 || { cat "$WORK/out"; fail "part of the edition"; }
docker compose ps --services | grep -qx extra || fail "the part of the edition does not run"
ok "an edition brings commands and parts of its own"

if TB_WAIT=40 ./testballoon.sh update "$WORK/testballoon-os-9.0.3.tar.gz" >"$WORK/out" 2>&1; then fail "a broken version was accepted"; fi
grep -q "previous version is running again" "$WORK/out" || { cat "$WORK/out"; fail "no rollback"; }
[ "$(docker compose ps dashboard --format '{{.Image}}')" = "$D2" ] || fail "the wrong image runs"
grep -q '^TESTBALLOON_VERSION=9.0.2$' .env && grep -q '^TESTBALLOON_VERSION=9.0.2$' versions.env || fail "the wrong version is noted"
[ "$(sql 'SELECT v FROM keep_me')" = before ] || fail "data lost in the rollback"
curl -fsS -o /dev/null http://127.0.0.1:8099/healthz || fail "not reachable after the rollback"
[ -z "$(find . -maxdepth 1 -name '.update.*')" ] || fail "leftovers"
docker compose ps --services | grep -qx extra && [ "$(./testballoon.sh hello you)" = "hello you from 9.0.2" ] || fail "the edition did not come back"
ok "broken version: previous one runs again with its data"
if ./testballoon.sh update "$WORK/testballoon-os-9.0.1.tar.gz" >/dev/null 2>&1; then fail "an older version was accepted"; fi
ok "older version refused"

./testballoon.sh update "$WORK/testballoon-os-9.0.4.tar.gz" >"$WORK/out" 2>&1 || { cat "$WORK/out"; fail "update without an edition"; }
[ ! -e edition ] && grep -q '^COMPOSE_FILE=compose.yml:compose.proxy.yml$' .env || fail "leftovers of the edition"
if docker ps --format '{{.Names}}' | grep -q '^testballoon-extra'; then fail "the part of the edition still runs"; fi
ok "a package without an edition removes its parts"

# Images built on this computer, without a registry (DEVELOPMENT.md)
docker tag "$DASHBOARD" testballoon-dashboard:own && docker tag "$INGEST" testballoon-ingest:own && docker tag "$RUNNER" testballoon-runner:own
sed -i -E 's#^(DASHBOARD|INGEST|RUNNER)_IMAGE=.*#\1_IMAGE=testballoon-\L\1\E:own#' .env
docker compose up -d --wait >"$WORK/out" 2>&1 || { cat "$WORK/out"; fail "own images"; }
[ "$(docker compose ps --format '{{.Image}}' | grep -c '^testballoon-[a-z]*:own$')" = 3 ] || fail "the own images do not run"
curl -fsS -o /dev/null http://127.0.0.1:8099/healthz || fail "not reachable with own images"
ok "images built here run without a registry"
