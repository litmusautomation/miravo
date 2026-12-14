set -eu
umask 077
fail() { echo "$1" >&2; exit 1; }
cmd=${1:-}
case "$cmd" in start|init|rpk) ;; *) fail 'Choose start, init or rpk.';; esac
case "${STREAM_PROJECT:-}" in ''|[!a-z0-9]*|*[!a-z0-9_-]*) fail 'Set a valid Compose project.';; esac
if [ -n "${STREAM_HOST:-}" ]; then
  printf '%s\n' "$STREAM_HOST" | awk -F. '
    NF != 4 || NR != 1 || $1 == 0 || $1 == 127 || $1 >= 224 {exit 1}
    {for (i=1;i<=4;i++) if ($i !~ /^(0|[1-9][0-9]*)$/ || $i > 255) exit 1}' || fail 'Use a specific lab IPv4 address.'
fi
{
  IFS= read -r admin || fail 'Provide the admin password in STREAM_KEYS.'
  IFS= read -r edge || fail 'Provide the Edge password on the second line of STREAM_KEYS.'
} </run/stream-keys
case "$admin$edge" in *[!a-f0-9]*) fail 'Generate lowercase hex passwords.';; esac
[ "${#admin}" = 64 ] && [ "${#edge}" = 64 ] && [ "$admin" != "$edge" ] || fail 'Generate two distinct 32-byte passwords.'

cd /var/lib/redpanda/data
marker=.detroit-project
[ ! -L "$marker" ] || fail 'Unsafe stream marker. Check the project volume.'
if [ "$cmd" = start ] && [ ! -e "$marker" ]; then
  contents=$(ls -A)
  [ -z "$contents" ] || fail 'Unmarked stream volume. Use a fresh project.'
  tmp=$(mktemp .detroit-project.XXXXXX)
  trap 'rm -f "$tmp"' EXIT
  printf '%s\n' "$STREAM_PROJECT" >"$tmp"
  ln "$tmp" "$marker"
  rm -f "$tmp"
  trap - EXIT
fi
[ -f "$marker" ] && [ "$(cat "$marker")" = "$STREAM_PROJECT" ] || fail 'Wrong stream volume. Check the Compose project.'

if [ "$cmd" = start ]; then
  bind=internal://0.0.0.0:9092
  advertise=internal://det01-stream:9092
  if [ -n "${STREAM_HOST:-}" ]; then
    bind=$bind,lab://0.0.0.0:19092
    advertise=$advertise,lab://$STREAM_HOST:19092
  fi
  export RP_BOOTSTRAP_USER="detroitAdmin:$admin:SCRAM-SHA-256"
  exec rpk redpanda start --mode dev-container --smp 1 --memory 1G --reserve-memory 0M --overprovisioned \
    --kafka-addr "$bind" --advertise-kafka-addr "$advertise" \
    --rpc-addr 127.0.0.1:33145 --advertise-rpc-addr 127.0.0.1:33145 \
    --set redpanda.admin='[{address: 127.0.0.1, port: 9644}]' \
    --pandaproxy-addr 127.0.0.1:8082 --schema-registry-addr 127.0.0.1:8081 \
    --set redpanda.enable_sasl=true --set redpanda.superusers='[detroitAdmin]' \
    --set redpanda.auto_create_topics_enabled=false --set redpanda.log_retention_ms=86400000
fi

export RPK_USER=detroitAdmin RPK_PASS="$admin" RPK_SASL_MECHANISM=SCRAM-SHA-256 RPK_BROKERS=127.0.0.1:9092
if [ "$cmd" = rpk ]; then shift; exec rpk "$@"; fi

topic=det01.incidents.v1
check_acl() {
  grants=$(rpk security acl list) || fail 'Cannot read ACLs. Check broker health.'
  printf '%s\n' "$grants" | awk -v topic="$topic" '
    $1 == "User:*" || ($1 != "User:detroitEdge" && $3 == "TOPIC" && $4 == topic) {exit 1}
    $1 == "User:detroitEdge" {
      if (NF != 7 || $2 != "*" || $3 != "TOPIC" || $4 != topic || $5 != "LITERAL" ||
          ($6 != "WRITE" && $6 != "DESCRIBE") || $7 != "ALLOW") exit 1
      ops[$6]=1
    }
    END {print ops["WRITE"] + ops["DESCRIBE"]}'
}
verify_user() {
  RPK_USER=detroitEdge RPK_PASS="$edge" rpk topic list >/dev/null 2>&1 || fail 'Cannot authenticate detroitEdge. Check the original STREAM_KEYS.'
}

permissions=$(check_acl) || fail 'Conflicting ACL. Inspect the broker grants.'
users=$(rpk security user list)
if printf '%s\n' "$users" | awk '$1 == "detroitEdge" {found=1} END {exit !found}'; then
  verify_user
  create_user=no
else
  [ "$permissions" = 0 ] || fail 'Orphan detroitEdge ACL. Check the project.'
  command -v curl >/dev/null || fail 'Broker needs curl for private user creation. Check the image.'
  create_user=yes
fi

topics=$(rpk topic list)
if ! printf '%s\n' "$topics" | awk -v topic="$topic" '$1 == topic {found=1} END {exit !found}'; then
  [ "$create_user" = yes ] || fail 'Missing topic for existing detroitEdge. Check the project.'
  rpk topic create "$topic" -p 1 -r 1 -c cleanup.policy=delete -c retention.ms=86400000 -c retention.bytes=134217728
fi
partitions=$(rpk topic describe "$topic" -p)
printf '%s\n' "$partitions" | awk '$1 ~ /^[0-9]+$/ {n++; if ($1 != 0 || $NF != "0") bad=1} END {exit bad || n != 1}' || fail 'Expected an empty single-partition topic. Check the project.'
config=$(rpk topic describe "$topic" -c)
printf '%s\n' "$config" | awk '$1 == "cleanup.policy" && $2 == "delete" {ok=1} END {exit !ok}' || fail 'Expected delete-only topic cleanup. Check the project.'
printf '%s\n' "$config" | awk '$1 == "retention.ms" && $2 == "86400000" {ms=1}
  $1 == "retention.bytes" && $2 == "134217728" {bytes=1} END {exit !ms || !bytes}' || fail 'Conflicting topic retention. Check the project.'
if [ "$create_user" = yes ]; then
  printf '{"username":"detroitEdge","password":"%s","algorithm":"SCRAM-SHA-256"}\n' "$edge" |
    curl -q --noproxy '*' --max-time 10 -fs -H 'Content-Type: application/json' --data-binary @- \
      http://127.0.0.1:9644/v1/security/users >/dev/null || fail 'Cannot create detroitEdge. Check broker health and existing users.'
  verify_user
fi
if [ "$permissions" != 2 ]; then
  rpk security acl create --allow-principal User:detroitEdge --operation write --operation describe --topic "$topic"
  permissions=$(check_acl) && [ "$permissions" = 2 ] || fail 'Missing or conflicting ACL. Inspect detroitEdge grants.'
fi
