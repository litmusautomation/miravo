#!/bin/sh
set -eu

mode=bundled
if [ -n "$DETROIT_HOST" ]; then
  mode=appliance
  if [ -z "$POSTGRES_PASSWORD" ] || [ "$PLANT_EVENTS_PASSWORD" = 'Miravo@Demo1' ] ||
    [ "$POSTGRES_READER_PASSWORD" = "$DETROIT_PROJECT-demo-reader" ]; then
    echo 'Set POSTGRES_OWNER_PASSWORD, POSTGRES_PASSWORD and POSTGRES_READER_PASSWORD explicitly for the lab.' >&2
    exit 1
  fi
fi
if [ -z "$POSTGRES_PASSWORD" ]; then
  export POSTGRES_PASSWORD="$(cat /proc/sys/kernel/random/uuid)"
fi
if [ "$POSTGRES_PASSWORD" = "$PLANT_EVENTS_PASSWORD" ] ||
  [ "$POSTGRES_PASSWORD" = "$POSTGRES_READER_PASSWORD" ] ||
  [ "$PLANT_EVENTS_PASSWORD" = "$POSTGRES_READER_PASSWORD" ]; then
  echo 'Use distinct POSTGRES_OWNER_PASSWORD, POSTGRES_PASSWORD and POSTGRES_READER_PASSWORD.' >&2
  exit 1
fi

export DETROIT_STORE="${DETROIT_PROJECT:?Missing project}:$mode:events-v1"
if [ -s "$PGDATA/PG_VERSION" ] && [ "$(cat "$PGDATA/detroit-owner" 2>/dev/null || true)" != "$DETROIT_STORE" ]; then
  echo 'Incompatible Detroit database. Preserve the old volume and start a fresh Compose project (-p NAME).' >&2
  exit 1
fi
exec docker-entrypoint.sh "$@"
