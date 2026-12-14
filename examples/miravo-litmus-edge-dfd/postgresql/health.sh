#!/bin/sh
set -eu

check() {
  PGPASSWORD="$2" psql -XqAtw -h 127.0.0.1 -U "$1" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 | grep -qx t
}

if ! echo 'SELECT true' | check acme "$PLANT_EVENTS_PASSWORD" ||
  ! echo 'SELECT true' | check detroit_business "$DETROIT_BUSINESS_PASSWORD" ||
  ! check acme_reader "$POSTGRES_READER_PASSWORD" < /detroit/grants.sql ||
  { [ -n "$POSTGRES_PASSWORD" ] && ! echo 'SELECT true' | check "$POSTGRES_USER" "$POSTGRES_PASSWORD"; }; then
  echo 'Detroit login or grants incompatible. Restore the original passwords. For an owned M01 database, back up and run docker compose exec postgresql sh /detroit/upgrade.sh.' >&2
  exit 1
fi

if ! check acme_reader "$POSTGRES_READER_PASSWORD" < /detroit/history-grants.sql; then
  echo 'Native Detroit history required. Restore the history schema and grants or use a fresh Compose project (-p NAME).' >&2
  exit 1
fi
