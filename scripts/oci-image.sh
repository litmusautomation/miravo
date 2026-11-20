#!/usr/bin/env bash
# Handle a built image kept as an OCI archive, so the image that was scanned is
# the image that gets pushed.
#   oci-image.sh digest <archive.tar>
#       Print the digest of the single manifest the archive holds.
#   oci-image.sh push <archive.tar> <registry/repo:tag> <expected-digest>
#       Copy the archive to the registry without changing any manifest, then
#       check the registry serves exactly the expected digest.
# `push` uses the registry login in ~/.docker/config.json (docker/login-action).
set -euo pipefail

digest() {
  local archive="$1" count
  count="$(tar -xOf "$archive" index.json | jq '.manifests | length')"
  if [ "$count" != "1" ]; then
    echo "::error::$archive holds $count manifests, expected exactly 1. Rebuild the image archive."
    exit 1
  fi
  tar -xOf "$archive" index.json | jq -r '.manifests[0].digest'
}

push() {
  local archive="$1" ref="$2" expected="$3" copy_tls=() inspect_tls=() actual served
  if ! command -v skopeo >/dev/null; then
    sudo apt-get update -qq
    sudo apt-get install -y -qq skopeo
  fi
  case "$ref" in localhost:*) copy_tls=(--dest-tls-verify=false); inspect_tls=(--tls-verify=false) ;; esac
  actual="$(digest "$archive")"
  if [ "$actual" != "$expected" ]; then
    echo "::error::$archive holds $actual, expected $expected. The archive is not the image that was scanned."
    exit 1
  fi
  skopeo copy --all --preserve-digests "${copy_tls[@]}" "oci-archive:$archive" "docker://$ref"
  served="$(skopeo inspect --raw "${inspect_tls[@]}" "docker://$ref" | sha256sum | cut -d' ' -f1)"
  if [ "sha256:$served" != "$expected" ]; then
    echo "::error::$ref serves sha256:$served, expected $expected."
    exit 1
  fi
  echo "$ref -> $expected"
}

case "${1:-}" in
  digest) digest "${2:?Usage: oci-image.sh digest <archive.tar>}" ;;
  push) push "${2:?Missing archive}" "${3:?Missing registry/repo:tag}" "${4:?Missing expected digest}" ;;
  *) echo "Usage: oci-image.sh digest <archive.tar> | push <archive.tar> <ref> <digest>" >&2; exit 1 ;;
esac
