#!/usr/bin/env bash
# Check the packed npm tarballs of one release and write the publish order.
# Usage: scripts/check-npm-tarballs.sh <tarball-dir> <version> <publish-order-file>
set -euo pipefail

dir="${1:?Usage: check-npm-tarballs.sh <tarball-dir> <version> <publish-order-file>}"
version="${2:?Missing version. Pass the release version, for example 0.15.9.}"
order_file="${3:?Missing output file. Pass the path for the publish order list.}"

expected="$(printf '%s\n' @litmusio/miravo-cli-{linux-x64,linux-arm64,linux-x64-musl,linux-arm64-musl,darwin-x64,darwin-arm64,windows-x64} @litmusio/miravo | sort)"
packages="$(mktemp)"
trap 'rm -f "$packages"' EXIT

for tgz in "$dir"/*.tgz; do
  read -r name built < <(tar -xOzf "$tgz" package/package.json | node -p 'const p = JSON.parse(require("fs").readFileSync(0)); p.name + " " + p.version')
  if [ "$built" != "$version" ]; then
    echo "::error::$tgz holds $name@$built, expected version $version."
    exit 1
  fi
  listing="$(tar -tzf "$tgz")"
  for required in package/LICENSE package/NOTICE package/THIRD_PARTY_NOTICES.md package/THIRD_PARTY_LICENSES.txt; do
    if ! grep -qx "$required" <<<"$listing"; then
      echo "::error::$tgz ($name) is missing $required."
      exit 1
    fi
  done
  echo "$name $tgz" >> "$packages"
done

actual="$(cut -d' ' -f1 "$packages" | sort)"
if [ "$actual" != "$expected" ]; then
  echo "::error::npm tarballs are not exactly the 7 platform packages and the launcher, each once. Found:"
  echo "$actual"
  exit 1
fi

# Platform packages first, the launcher last.
{ grep -v '^@litmusio/miravo ' "$packages"; grep '^@litmusio/miravo ' "$packages"; } > "$order_file"
