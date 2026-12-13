#!/bin/sh
set -eu

# Run inside the disposable PostgreSQL service. DDL takes exclusive locks.
sh /detroit/health.sh
for change in \
  'ALTER VIEW correlations RENAME COLUMN summary TO old_summary' \
  'ALTER VIEW downtime RENAME COLUMN station TO old_station' \
  'ALTER TABLE correlation_events RENAME COLUMN root_signal TO old_signal' \
  'ALTER TABLE downtime_events ALTER COLUMN inserted_at TYPE timestamp'
do
  result=$(psql -XqAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<SQL
BEGIN;
SET LOCAL lock_timeout = '2s';
$change;
SET LOCAL ROLE acme_reader;
\i /detroit/grants.sql
ROLLBACK;
SQL
  )
  if [ "$result" != f ]; then
    echo "Expected incompatible schema for: $change. Got: $result" >&2
    exit 1
  fi
  echo "Rejected: $change"
done
sh /detroit/health.sh
