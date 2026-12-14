#!/bin/sh
set -eu

{
  printf '%s\n' 'host all detroit_owner 127.0.0.1/32 scram-sha-256' 'host all detroit_owner all reject'
  cat "$PGDATA/pg_hba.conf"
} > "$PGDATA/pg_hba.detroit"
mv "$PGDATA/pg_hba.detroit" "$PGDATA/pg_hba.conf"
printf '%s\n' "$DETROIT_STORE" > "$PGDATA/detroit-owner"
sh /detroit/upgrade.sh
