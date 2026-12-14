#!/bin/sh
set -eu

mode=bundled
if [ -n "${DETROIT_HOST:-}" ]; then mode=appliance; fi
if [ "$(cat "$PGDATA/detroit-owner")" != "${DETROIT_PROJECT:?Missing project}:$mode:events-v1" ] ||
  [ "$POSTGRES_USER" != detroit_owner ] || [ "$POSTGRES_DB" != acme ]; then
  echo 'Detroit upgrade refused. Restore the matching project, mode and owned database.' >&2
  exit 1
fi
: "${DETROIT_BUSINESS_PASSWORD:?Set DETROIT_BUSINESS_PASSWORD and recreate the database container}"
owner() {
  psql -X -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
}
existing=$(owner -qAtc "SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = 'detroit_business')")
if [ "$existing" = t ] && ! PGPASSWORD="$DETROIT_BUSINESS_PASSWORD" psql -Xqw -h 127.0.0.1 -U detroit_business -d acme -c 'SELECT true' >/dev/null; then
  echo 'Detroit upgrade refused. Restore the original DETROIT_BUSINESS_PASSWORD.' >&2
  exit 1
fi
metrics=false
if [ -f /detroit/metrics.sql ]; then metrics=true; fi
owner -v metrics="$metrics" -f /detroit/upgrade.sql
