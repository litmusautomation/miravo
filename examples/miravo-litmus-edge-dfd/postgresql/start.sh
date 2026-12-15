#!/bin/sh
set -eu

mode=bundled
if [ -n "$DETROIT_HOST" ]; then
  mode=appliance
  for password in "${POSTGRES_PASSWORD:-}" "${PLANT_EVENTS_PASSWORD:-}" "${POSTGRES_READER_PASSWORD:-}" "${DETROIT_BUSINESS_PASSWORD:-}"; do
    case "$password" in
      ''|'Miravo@Demo1'|'Miravo@Litmus1'|"$DETROIT_PROJECT-demo-reader"|"$DETROIT_PROJECT-demo-business")
        echo 'Set non-default POSTGRES_OWNER_PASSWORD, POSTGRES_PASSWORD, POSTGRES_READER_PASSWORD and DETROIT_BUSINESS_PASSWORD explicitly for the lab.' >&2
        exit 1
        ;;
    esac
  done
fi
if [ -z "$POSTGRES_PASSWORD" ]; then
  POSTGRES_PASSWORD=$(cat /proc/sys/kernel/random/uuid)
  export POSTGRES_PASSWORD
fi
if { [ "$mode" != bundled ] || [ "${DETROIT_LOCAL_DEMO:-}" != true ]; } && {
  [ "$POSTGRES_PASSWORD" = "$PLANT_EVENTS_PASSWORD" ] ||
  [ "$POSTGRES_PASSWORD" = "$POSTGRES_READER_PASSWORD" ] ||
  [ "$PLANT_EVENTS_PASSWORD" = "$POSTGRES_READER_PASSWORD" ] ||
  [ "$DETROIT_BUSINESS_PASSWORD" = "$POSTGRES_PASSWORD" ] ||
  [ "$DETROIT_BUSINESS_PASSWORD" = "$PLANT_EVENTS_PASSWORD" ] ||
  [ "$DETROIT_BUSINESS_PASSWORD" = "$POSTGRES_READER_PASSWORD" ]; }; then
  echo 'Use distinct POSTGRES_OWNER_PASSWORD, POSTGRES_PASSWORD, POSTGRES_READER_PASSWORD and DETROIT_BUSINESS_PASSWORD.' >&2
  exit 1
fi

export DETROIT_STORE="${DETROIT_PROJECT:?Missing project}:$mode:events-v1"
if [ -s "$PGDATA/PG_VERSION" ] && [ "$(cat "$PGDATA/detroit-owner" 2>/dev/null || true)" != "$DETROIT_STORE" ]; then
  echo 'Incompatible Detroit database. Preserve the old volume and start a fresh Compose project (-p NAME).' >&2
  exit 1
fi
exec docker-entrypoint.sh "$@"
