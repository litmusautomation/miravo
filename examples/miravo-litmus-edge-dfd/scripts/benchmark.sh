#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
marker=$(bun -e 'console.log(crypto.randomUUID())')
name=detroit-synthetic-$marker
export POSTGRES_USER=detroit_owner POSTGRES_DB=acme
for key in POSTGRES_PASSWORD PLANT_EVENTS_PASSWORD POSTGRES_READER_PASSWORD BUSINESS_PASSWORD; do
  password=$(openssl rand -hex 24)
  export "$key=$password"
done
mounts=()
for file in init history business operations metrics; do
  mounts+=(--mount "type=bind,src=$PWD/postgresql/$file.sql,dst=/schema/$file.sql,readonly")
done
cleanup() {
  if [[ -n ${worker:-} ]]; then kill -TERM "$worker" 2>/dev/null || true; fi
  if [[ $(docker container inspect -f '{{index .Config.Labels "detroit.synthetic"}}' "$name" 2>/dev/null) == "$marker" ]]; then
    docker rm -fv "$name" >/dev/null
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
image=postgres:16-alpine
docker run --pull=never --rm --network none --name "$name" --label "detroit.synthetic=$marker" \
  -e POSTGRES_USER -e POSTGRES_DB -e POSTGRES_PASSWORD -e PLANT_EVENTS_PASSWORD \
  -e POSTGRES_READER_PASSWORD -e BUSINESS_PASSWORD "${mounts[@]}" \
  -d "$image" -c "benchmark.marker=$marker" >/dev/null
for i in {1..45}; do
  if docker exec "$name" pg_isready -h localhost -U detroit_owner -d acme >/dev/null; then
    BENCH_IMAGE=$(docker container inspect -f '{{.Image}}' "$name")
    export BENCH_IMAGE BENCH_MARKER=$marker
    exec_timeout=4h
    if [[ " $* " == *' --smoke '* ]]; then exec_timeout=5m; fi
    timeout -k 10s "$exec_timeout" bun scripts/benchmark.ts "$@" &
    worker=$!
    result=0
    wait "$worker" || result=$?
    unset worker
    exit "$result"
  fi
  sleep 1
done
echo 'PostgreSQL did not start in 45 attempts. Check Docker resources.' >&2
exit 1
