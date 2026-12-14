#!/bin/sh
set -eu

require_api() {
  if ! printf '%s\n' "$1" | awk -F. '
    /^[0-9]+\.[0-9]+$/ && ($1 > 1 || ($1 == 1 && $2 >= 45)) { ok=1 }
    END { exit !(ok && NR == 1) }'; then
    echo 'Detroit requires Docker API 1.45+ for volume subpaths. Unset DOCKER_API_VERSION or upgrade Docker.' >&2
    exit 1
  fi
}
if [ -n "${DOCKER_API_VERSION:-}" ]; then require_api "$DOCKER_API_VERSION"; fi
api=$(docker version --format '{{.Client.APIVersion}} {{.Server.APIVersion}}')
require_api "${api%% *}"
require_api "${api#* }"

config=$(docker compose config --format json)
if ! printf '%s\n' "$config" | jq -e '
  [.services.business.volumes[] | select(.source == "line-home" or .target == "/journal")]
  | length == 1 and .[0].source == "line-home" and .[0].target == "/journal"
    and .[0].read_only == true and .[0].volume.nocopy == true and .[0].volume.subpath == "journal"
' >/dev/null; then
  echo 'Cannot verify the read-only journal. Install jq and use a Compose release supporting volume.subpath.' >&2
  exit 1
fi

volume=$(docker volume create)
trap 'docker volume rm "$volume" >/dev/null' EXIT
trap 'exit 1' INT TERM
image=oven/bun:1.4.3-alpine
docker run --rm --network none -v "$volume:/probe" "$image" sh -ec 'mkdir /probe/journal; touch /probe/journal/inside /probe/outside'
docker run --rm --network none --mount "type=volume,source=$volume,target=/probe,volume-subpath=journal,volume-nocopy,readonly" \
  "$image" sh -ec 'test -f /probe/inside && test ! -e /probe/outside && grep -Eq "^[^ ]+ /probe [^ ]+ ro(,| )" /proc/mounts' || {
    echo 'Docker did not isolate the journal. Upgrade the Docker client and Engine before launching Detroit.' >&2
    exit 1
  }
echo "Detroit journal isolation verified (Docker API client/server: $api)."
