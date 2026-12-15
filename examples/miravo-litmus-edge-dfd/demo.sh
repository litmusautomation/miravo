#!/bin/sh
set -eu
launcher=$0
cd "$(dirname "$0")"
umask 077

fail() { echo "$1" >&2; exit 1; }
marker='# Miravo Detroit demo settings'
if [ -e .env ]; then
  [ "$(head -n 1 .env)" = "$marker" ] || fail "Existing .env found. Use a fresh checkout for the demo."
fi
case ${1:-} in
  credentials)
    [ -f .env ] || fail "Run ./demo.sh first."
    grep -E '^(MIRAVO|LE)_ADMIN_PASSWORD=' .env
    exit ;;
  '') ;;
  *) fail "Usage: ./demo.sh [credentials]" ;;
esac

[ -z "${COMPOSE_FILE:-}${COMPOSE_PROFILES:-}${DETROIT_HOST:-}${COMPOSE_ENV_FILES:-}${COMPOSE_DISABLE_ENV_FILE:-}" ] ||
  fail "Open a fresh terminal without Compose or appliance overrides."
project=${COMPOSE_PROJECT_NAME:-detroit-demo}
image=${LE_IMAGE:-litmusedge-std-docker:4.4.2}
if [ -f .env ]; then
  project=$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' .env)
  image=$(sed -n 's/^LE_IMAGE=//p' .env)
  [ "${COMPOSE_PROJECT_NAME:-$project}" = "$project" ] && [ "${LE_IMAGE:-$image}" = "$image" ] ||
    fail "This checkout already has a demo. Use a separate checkout for a different project or Edge image."
fi
case $project in ''|[-_]*|*[!a-z0-9_-]*) fail "Choose a lowercase Compose project name." ;; esac
case $image in ''|-*|*[!A-Za-z0-9_./:@-]*) fail "Set LE_IMAGE to a local Litmus Edge image." ;; esac
docker info >/dev/null || fail "Start Docker and try again."
docker image inspect "$image" >/dev/null 2>&1 ||
  fail "Load the authorized Litmus Edge 4.4.2 archive with docker load -i <archive>. If its name differs from $image, set LE_IMAGE."

unset MIRAVO_ADMIN_PASSWORD GF_SECURITY_ADMIN_PASSWORD POSTGRES_OWNER_PASSWORD POSTGRES_PASSWORD
unset DETROIT_BUSINESS_PASSWORD POSTGRES_READER_PASSWORD LE_ADMIN_PASSWORD LE_TSDB_PASSWORD
if [ ! -f .env ]; then
  volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
  [ -z "$volumes" ] || fail "Restore the original .env for $project or choose a new COMPOSE_PROJECT_NAME."
  if [ "${LE_ACCEPT_EULA:-N}" != Y ]; then
    printf 'Are you authorized and do you accept the Litmus Edge license terms? [y/N] '
    read -r answer || exit 1
    case $answer in y|Y|yes|YES) ;; *) fail "Stopped before setup." ;; esac
  fi
  temp=$(mktemp .env.XXXXXXXX)
  trap 'rm -f "$temp"' EXIT
  {
    printf '%s\nCOMPOSE_PROJECT_NAME=%s\nLE_IMAGE=%s\nLE_ACCEPT_EULA=Y\n' "$marker" "$project" "$image"
    for key in MIRAVO_ADMIN_PASSWORD GF_SECURITY_ADMIN_PASSWORD POSTGRES_OWNER_PASSWORD POSTGRES_PASSWORD \
      DETROIT_BUSINESS_PASSWORD POSTGRES_READER_PASSWORD LE_ADMIN_PASSWORD LE_TSDB_PASSWORD; do
      random=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
      [ "${#random}" = 24 ] || fail "Could not generate demo settings."
      printf '%s=Dt7@%s\n' "$key" "$random"
    done
  } >"$temp"
  ln "$temp" .env
  rm "$temp"
  trap - EXIT
fi

echo "Checking Docker and starting Detroit. First setup can take several minutes."
./preflight.sh
docker compose up -d --no-recreate
docker compose wait le-setup || fail "Setup failed. Check docker compose logs --tail=30 le-setup in $(pwd) before retrying."
printf 'Grafana      http://%s/?kiosk\nMiravo       http://%s/\nLitmus Edge  https://%s/\n' \
  "$(docker compose port grafana 3000)" "$(docker compose port miravo 8080)" "$(docker compose port litmus-edge 443)"
echo "Grafana opens without login. For admin passwords run $launcher credentials"
