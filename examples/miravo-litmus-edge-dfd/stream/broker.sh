set -eu
fail() { echo "$1" >&2; exit 1; }
{
  read -r admin || fail 'Provide the admin password in STREAM_KEYS.'
  read -r edge || fail 'Provide the Edge password on the second line of STREAM_KEYS.'
} </run/stream-keys
case "$admin$edge" in *[!a-f0-9]*) fail 'Generate lowercase hex passwords.';; esac
[ "${#admin}" = 64 ] && [ "${#edge}" = 64 ] && [ "$admin" != "$edge" ] || fail 'Generate two distinct 32-byte passwords.'

topic=det01.incidents.v1
if [ "$1" != start ]; then
  export RPK_USER=detroitAdmin RPK_PASS="$admin" RPK_SASL_MECHANISM=SCRAM-SHA-256 RPK_BROKERS=127.0.0.1:9092
fi
case "$1" in
  start)
    cd /var/lib/redpanda/data
    if [ ! -e .detroit-project ]; then
      [ -z "$(ls -A)" ] || fail 'Unmarked stream volume. Use a fresh project.'
      printf '%s\n' "$STREAM_PROJECT" >.detroit-project
    fi
    [ "$(cat .detroit-project)" = "$STREAM_PROJECT" ] || fail 'Wrong stream volume. Check the Compose project.'
    bind=internal://0.0.0.0:9092
    advertise=internal://det01-stream:9092
    if [ -n "${STREAM_HOST:-}" ]; then
      case "$STREAM_HOST" in 0.0.0.0|*[!0-9.]*) fail 'Use a specific lab IPv4 address.';; esac
      bind=$bind,lab://0.0.0.0:19092
      advertise=$advertise,lab://$STREAM_HOST:19092
    fi
    export RP_BOOTSTRAP_USER="detroitAdmin:$admin:SCRAM-SHA-256"
    exec rpk redpanda start --mode dev-container --smp 1 --memory 1G --reserve-memory 0M --overprovisioned \
      --kafka-addr "$bind" --advertise-kafka-addr "$advertise" \
      --set redpanda.enable_sasl=true --set redpanda.superusers='[detroitAdmin]' \
      --set redpanda.auto_create_topics_enabled=false --set redpanda.log_retention_ms=86400000
    ;;
  init)
    rpk topic create "$topic" -p 1 -r 1 -c retention.ms=86400000 -c retention.bytes=134217728
    rpk topic describe "$topic" -p
    rpk security user create detroitEdge -p "$edge" --mechanism SCRAM-SHA-256 >/dev/null 2>&1 || fail 'Cannot create detroitEdge. Check broker health and existing users.'
    rpk security acl create --allow-principal User:detroitEdge --operation write --operation describe --topic "$topic"
    ;;
  rpk) shift; exec rpk "$@";;
  *) fail 'Choose start, init or rpk.';;
esac
