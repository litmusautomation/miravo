#!/usr/bin/env bash
# Fails when any commit in <range> lacks a Signed-off-by trailer naming its
# recorded author (Developer Certificate of Origin).
# Usage: scripts/check-sign-off.sh <base>..<head>
set -euo pipefail

range="${1:?usage: check-sign-off.sh <base>..<head>}"
commits="$(git rev-list "$range")"
failed=0

for sha in $commits; do
  trailers="$(git log -1 --format='%(trailers:key=Signed-off-by,valueonly)' "$sha")"
  author="$(git log -1 --format='%an <%ae>' "$sha")"
  if ! grep -Fxq -e "$author" <<<"$trailers"; then
    echo "Missing sign-off from the author: $sha ($author). See CONTRIBUTING.md (sign-off)." >&2
    failed=1
  fi
done

exit "$failed"
