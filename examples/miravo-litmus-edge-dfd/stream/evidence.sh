set -eu
umask 077
fail() { echo "$1" >&2; exit 1; }
dir=${STREAM_EVIDENCE:?Set STREAM_EVIDENCE to a new private directory outside the checkout}
topic=det01.incidents.v1
compose() { timeout 75 docker compose --profile streaming exec -T "$@" || fail 'Command failed or timed out. Check Compose project, service health and event delivery.'; }
rpk() { compose redpanda sh /stream/broker.sh rpk "$@"; }
consume() { compose redpanda timeout -k 5 60 sh /stream/broker.sh rpk topic consume "$topic" --pretty-print=false "$@"; }
sql() { compose postgresql psql -XAtq -v ON_ERROR_STOP=1 -U "${2:-acme}" -d acme -c "BEGIN READ ONLY; $1; COMMIT;"; }
resolve_run() {
  sql "SELECT json_build_object('runId', run_id, 'runStart', ceil(extract(epoch FROM started_at)*1000),
      'runEnd', ceil(extract(epoch FROM ended_at)*1000)) FROM public.ops_runs
      WHERE run_id IS NOT NULL AND started_at <= to_timestamp($1 / 1000.0)
        AND (ended_at IS NULL OR ended_at > to_timestamp($1 / 1000.0))" acme_reader >"$2"
  [ -s "$2" ] || fail 'Unknown run. Verify ops_runs and start a fresh capture.'
}
clock() { sql 'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint'; }
number() {
  value=$(cat "$1")
  case "$value" in ''|*[!0-9]*) fail 'Invalid capture boundary. Check the evidence files.';; esac
  printf '%s\n' "$value"
}
watermark() {
  rpk topic describe "$topic" -p >"$1.describe"
  awk '$1 == "0" && $NF ~ /^[0-9]+$/ {print $NF; n++} END {exit n != 1}' "$1.describe" >"$1" || fail 'Cannot read partition 0 high watermark. Check rpk topic describe.'
}
check_commit() {
  awk -v topic="$topic" -v expected="$2" '
    $1 == "TOPIC" {for (i=1;i<=NF;i++) if ($i == "CURRENT-OFFSET") col=i}
    $1 == topic && $2 == "0" && col && $col ~ /^[0-9]+$/ && $col == expected {n++}
    END {exit n != 1}' "$1" || fail "Expected committed offset $2 on partition 0. Inspect the group and start a fresh capture."
}
case "${1:-}" in
  begin)
    mkdir "$dir" || fail 'Choose a fresh evidence directory.'
    watermark "$dir/before"
    [ "$(number "$dir/before")" = 0 ] || fail 'Start with an empty topic before enabling the connector.'
    clock >"$dir/from"
    resolve_run "$(number "$dir/from")" "$dir/run"
    ;;
  pause)
    test -s "$dir/run" && test ! -e "$dir/first" || fail 'Run begin once before pause.'
    consume -g det01-audit -n 2 >"$dir/first"
    rpk group describe det01-audit >"$dir/paused"
    check_commit "$dir/paused" 2
    watermark "$dir/stopped"
    [ "$(number "$dir/stopped")" -ge 2 ] || fail 'Missing consumed offsets. Check topic retention.'
    echo 'Consumer stopped. Wait for new transitions before verify.'
    ;;
  verify)
    test -s "$dir/stopped" || fail 'Complete pause first.'
    check_commit "$dir/paused" 2
    from=$(number "$dir/from")
    stopped=$(number "$dir/stopped")
    [ "$stopped" -ge 2 ] || fail 'Invalid pause watermark. Start a fresh capture.'
    if [ ! -d "$dir/committed" ]; then
      test ! -e "$dir/pending" || fail 'Interrupted group capture. Start fresh; do not reuse partial output.'
      watermark "$dir/current"
      [ "$(number "$dir/current")" -gt "$stopped" ] || fail 'No delivery during pause yet. Wait for a new transition and retry.'
      mkdir "$dir/pending"
      clock >"$dir/pending/to"
      echo 'Waiting 35 seconds for delayed station events and connector delivery.' >&2
      sleep 35
      watermark "$dir/pending/end"
      end=$(number "$dir/pending/end")
      [ "$end" -gt "$stopped" ] && [ "$end" -le 10000 ] || fail 'Invalid or excessive backlog. Start a fresh capture under 10000 records.'
      consume -g det01-audit -n "$((end-2))" >"$dir/pending/resumed"
      rpk group describe det01-audit >"$dir/pending/finished"
      check_commit "$dir/pending/finished" "$end"
      mv "$dir/pending" "$dir/committed"
    fi
    end=$(number "$dir/committed/end")
    to=$(number "$dir/committed/to")
    check_commit "$dir/committed/finished" "$end"
    [ "$to" -gt "$from" ] || fail 'Invalid clock window. Start a fresh capture.'
    for attempt in 1 2 3; do
      output="$dir/check-$attempt"
      if mkdir "$output" 2>/dev/null; then break; fi
      [ "$attempt" -lt 3 ] || fail 'Three checks exhausted. Inspect the capture before starting fresh.'
    done
    consume -o start -n "$end" >"$output/replay"
    sql "WITH events AS (SELECT *, CASE WHEN status='open' THEN started_ms ELSE ended_ms END AS at_ms FROM downtime_events)
      SELECT json_build_object('event_id',event_id,'status',status,'started_ms',started_ms,'ended_ms',ended_ms,'station',station,
        'category',category,'reason',reason,'site',site,'area',area,'line',line,'duration_s',duration_s)
      FROM events WHERE (event_id,status) IN (SELECT event_id,status FROM events WHERE at_ms >= $from AND at_ms < $to) LIMIT 10001" >"$output/sql"
    resolve_run "$from" "$output/run"
    bun stream/compare.ts "$dir" "$output" "$end" "$from" "$to" "$stopped"
    ;;
  *) fail 'Choose begin, pause or verify.';;
esac
