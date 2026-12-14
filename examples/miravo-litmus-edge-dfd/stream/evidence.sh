set -eu
umask 077
fail() { echo "$1" >&2; exit 1; }
dir=${STREAM_EVIDENCE:?Set STREAM_EVIDENCE to a new private directory outside the checkout}
topic=det01.incidents.v1
compose() { timeout 75 docker compose --profile streaming exec -T "$@" || fail 'Command failed or timed out. Check Compose project, service health and event delivery.'; }
rpk() { compose redpanda sh /stream/broker.sh rpk "$@"; }
sql() { compose postgresql psql -XAtq -v ON_ERROR_STOP=1 -U acme -d acme -c "BEGIN READ ONLY; $1; COMMIT;"; }
case "${1:-}" in
  begin)
    mkdir "$dir" || fail 'Choose a fresh evidence directory.'
    rpk topic describe "$topic" -p >"$dir/before"
    [ "$(awk 'END {print $NF}' "$dir/before")" = 0 ] || fail 'Start with an empty topic before enabling the connector.'
    sql 'SELECT coalesce(max(id),0) FROM downtime_events' >"$dir/base"
    ;;
  pause)
    test -s "$dir/base" && test ! -e "$dir/first" || fail 'Run begin once before pause.'
    rpk topic consume "$topic" -g det01-audit -n 2 >"$dir/first"
    rpk group describe det01-audit >"$dir/paused"
    echo 'Consumer stopped. Wait for more transitions, then run verify during a quiet interval.'
    ;;
  verify)
    test -s "$dir/paused" || fail 'Run pause first.'
    base=$(cat "$dir/base")
    case "$base" in ''|*[!0-9]*) fail 'Invalid SQL baseline. Check the evidence directory.';; esac
    rpk topic describe "$topic" -p >"$dir/after"
    end=$(awk 'END {print $NF}' "$dir/after")
    case "$end" in ''|*[!0-9]*) fail 'Cannot read the partition high watermark. Check rpk topic describe.';; esac
    [ "$end" -gt 2 ] && [ "$end" -le 10000 ] || fail 'Need 3–10000 transitions. Wait for delivery or start a fresh capture.'
    if [ ! -e "$dir/resumed" ]; then
      rpk topic consume "$topic" -g det01-audit -n "$((end-2))" >"$dir/resumed"
      rpk group describe det01-audit >"$dir/finished"
    fi
    rpk topic consume "$topic" -o start -n "$end" >"$dir/replay"
    sql "SELECT json_build_object('event_id',event_id,'status',status,'started_ms',started_ms,'ended_ms',ended_ms,'station',station,'category',category,'reason',reason) FROM downtime_events WHERE id > $base ORDER BY id LIMIT 10001" >"$dir/sql"
    bun stream/compare.ts "$dir" "$end"
    ;;
  *) fail 'Choose begin, pause or verify.';;
esac
