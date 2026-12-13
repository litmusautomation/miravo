#!/bin/sh
set -eu

check() {
  PGPASSWORD="$2" psql -XqAtw -h 127.0.0.1 -U "$1" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 | grep -qx t
}

if ! echo 'SELECT true' | check acme "$PLANT_EVENTS_PASSWORD" ||
  ! check acme_reader "$POSTGRES_READER_PASSWORD" < /detroit/grants.sql ||
  { [ -n "$POSTGRES_PASSWORD" ] && ! echo 'SELECT true' | check "$POSTGRES_USER" "$POSTGRES_PASSWORD"; }; then
  echo 'Detroit database login or grants incompatible. Restore the original passwords and schema or use a fresh Compose project (-p NAME).' >&2
  exit 1
fi

if [ -n "${DETROIT_HOST:-}" ] && [ -z "${DETROIT_EXTERNAL_HISTORY:-}" ] &&
  ! check acme_reader "$POSTGRES_READER_PASSWORD" < /detroit/history-grants.sql; then
  echo 'Native Detroit history missing or incompatible. For an events-only project, apply /detroit/history.sql once as detroit_owner in acme. Otherwise restore the schema and grants or use a fresh Compose project (-p NAME).' >&2
  exit 1
fi
