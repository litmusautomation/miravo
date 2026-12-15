#!/bin/sh
set -eu
launcher=$0
cd "$(dirname "$0")"
umask 077

fail() { echo "$1" >&2; exit 1; }
marker='# Miravo Detroit demo settings'
[ "$#" -le 1 ] || fail "Usage: $launcher [credentials]"
[ ! -L .env ] && [ ! -d .env ] || fail "Use a fresh checkout with no .env link or directory."
if [ -e .env ]; then
  [ "$(head -n 1 .env)" = "$marker" ] || fail "Existing .env found. Use a fresh checkout for the demo."
fi
case ${1:-} in
  credentials)
    if [ -f .env ]; then
      grep -E '^(MIRAVO|LE)_ADMIN_PASSWORD=' .env
    else
      echo 'Local demo login: admin / Miravo@Litmus1'
    fi
    exit ;;
  '') ;;
  *) fail "Usage: $launcher [credentials]" ;;
esac

[ -z "${COMPOSE_FILE:-}${COMPOSE_PROFILES:-}${DETROIT_HOST:-}${COMPOSE_ENV_FILES:-}${COMPOSE_DISABLE_ENV_FILE:-}" ] ||
  fail "Open a fresh terminal without Compose or appliance overrides."
if [ ! -f .env ]; then
  if [ "${LE_ACCEPT_EULA:-N}" != Y ]; then
    printf 'Do you accept the Litmus Edge terms? [y/N] '
    read -r answer || exit 1
    case $answer in y|Y|yes|YES) ;; *) fail "Stopped before setup." ;; esac
  fi
  cd ../..
  exec docker compose -f demo.yml --profile accept-eula up --wait
fi

project=$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' .env)
image=$(sed -n 's/^LE_IMAGE=//p' .env)
[ "${COMPOSE_PROJECT_NAME:-$project}" = "$project" ] && [ "${LE_IMAGE:-$image}" = "$image" ] ||
  fail "This checkout already has a demo. Use a separate checkout for a different project or Edge image."
case $project in ''|[-_]*|*[!a-z0-9_-]*) fail "Choose a lowercase Compose project name." ;; esac
case $image in ''|-*|*[!A-Za-z0-9_./:@-]*) fail "Set LE_IMAGE to a local Litmus Edge image." ;; esac
export COMPOSE_PROJECT_NAME="$project" LE_IMAGE="$image"
docker info >/dev/null || fail "Start Docker and try again."
docker image inspect "$image" >/dev/null 2>&1 ||
  fail "Load Litmus Edge with docker load -i <archive>. If its name differs from $image, set LE_IMAGE."

unset MIRAVO_ADMIN_PASSWORD GF_SECURITY_ADMIN_PASSWORD POSTGRES_OWNER_PASSWORD POSTGRES_PASSWORD
unset DETROIT_BUSINESS_PASSWORD POSTGRES_READER_PASSWORD LE_ADMIN_PASSWORD LE_TSDB_PASSWORD
unset LE_ACCEPT_EULA
grep -qx 'LE_ACCEPT_EULA=Y' .env || fail "Missing consent in .env. Restore the original settings."
running=$(docker compose ps --status running --services | LC_ALL=C sort)
completed=$(docker compose ps --all --format '{{.Service}} {{.State}} {{.ExitCode}}')
if [ "$running" != "$(printf '%s\n' business grafana litmus-edge miravo mqtt postgresql)" ] ||
   ! printf '%s\n' "$completed" | grep -qx 'le-setup exited 0'; then
  echo "Checking Docker and starting Detroit. First setup can take several minutes."
  ./preflight.sh
  docker compose up -d --build
  echo "Waiting for Litmus Edge and all 14 data streams..."
  setup=$(docker compose ps --all --quiet le-setup)
  [ "$(docker wait "$setup")" = 0 ] ||
    fail "Setup failed. Check docker compose logs --tail=30 le-setup in $(pwd) before retrying."
fi

echo "Checking the Litmus Edge connection in Miravo..."
attempt=0
until docker compose exec -T miravo miravo le target test "Litmus Edge Demo" --json >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 20 ] || fail "Miravo could not connect to Litmus Edge. Check docker compose logs miravo in $(pwd)."
  sleep 2
done
grafana=$(docker compose port grafana 3000)
attempt=0
until [ "$(docker compose ps --format '{{.Health}}' business)" = healthy ]; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 20 ] || fail "Order service unhealthy. Check docker compose logs business and http://$grafana/?kiosk"
  sleep 2
done
miravo=$(docker compose port miravo 8080)
edge=$(docker compose port litmus-edge 443)
echo "Grafana      http://$grafana/?kiosk"
echo "Miravo       http://$miravo/"
echo "Litmus Edge  https://$edge/"
echo "Grafana opens without login. For admin passwords run $launcher credentials"
