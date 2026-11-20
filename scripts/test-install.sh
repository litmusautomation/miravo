#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL="$ROOT/packages/cli-launcher/install.sh"
BASH_BIN="$(command -v bash)"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/miravo-install-test.XXXXXX")"
NPM_TEST_VERSION="0.0.0-test"
launcher_tgz=""
platform_tgz=""
expected_cli_version=""

cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

export MIRAVO_INSTALL_SKILL=0

fail() {
  printf "install test failed: %s\n" "$1" >&2
  exit 1
}

assert_file() {
  local path=$1
  [[ -f "$path" ]] || fail "expected file $path"
}

assert_executable() {
  local path=$1
  [[ -x "$path" ]] || fail "expected executable $path"
}

assert_contains() {
  local path=$1
  local expected=$2
  grep -Fq "$expected" "$path" || fail "expected $path to contain $expected"
}

assert_not_contains() {
  local path=$1
  local unexpected=$2
  if grep -Fq "$unexpected" "$path"; then
    fail "expected $path not to contain $unexpected"
  fi
}

expect_fail() {
  if "$@" >"$TMP_ROOT/stdout.log" 2>"$TMP_ROOT/stderr.log"; then
    fail "expected command to fail: $*"
  fi
}

expect_failure_contains() {
  local label=$1
  local expected=$2
  shift 2
  if "$@" >"$TMP_ROOT/$label.stdout.log" 2>"$TMP_ROOT/$label.stderr.log"; then
    fail "expected command to fail: $*"
  fi
  assert_contains "$TMP_ROOT/$label.stderr.log" "$expected"
}

npm_pack_tarball() {
  local dist_dir=$1
  local label=$2
  local tarball

  rm -f "$dist_dir"/*.tgz
  if ! (
    cd "$dist_dir"
    npm pack --silent
  ) >"$TMP_ROOT/npm-pack-$label.stdout.log" 2>"$TMP_ROOT/npm-pack-$label.stderr.log"; then
    cat "$TMP_ROOT/npm-pack-$label.stderr.log" >&2
    fail "npm pack failed in $dist_dir"
  fi

  tarball="$(find "$dist_dir" -maxdepth 1 -type f -name "*.tgz" -print -quit)"
  [[ -n "$tarball" ]] || fail "npm pack did not produce a tarball in $dist_dir"
  printf "%s\n" "$tarball"
}

assert_tarball_identity() {
  local tarball=$1
  local name=$2
  tar -xOzf "$tarball" package/package.json | bun -e '
    const [name, version] = process.argv.slice(1);
    const manifest = await Bun.stdin.json();
    if (manifest.name !== name || manifest.version !== version ||
        manifest.repository?.url !== "git+https://github.com/litmusautomation/miravo.git") {
      throw new Error(`Unexpected manifest for ${name}@${version}. Check the package packer.`);
    }
  ' "$name" "$NPM_TEST_VERSION" || fail "incorrect identity in $tarball"
}

setup_local_tarballs() {
  if [[ ! -f "$ROOT/dist/linux-x64/miravo" ]]; then
    bun run scripts/build-standalone.ts --target linux-x64
  fi

  bun run scripts/pack-platform-package.ts linux-x64 "$NPM_TEST_VERSION"
  bun run scripts/pack-launcher-package.ts "$NPM_TEST_VERSION"
  expected_cli_version="$("$ROOT/dist/linux-x64/miravo" --version)"

  platform_tgz="$(npm_pack_tarball "$ROOT/dist/linux-x64" "linux-x64")"
  launcher_tgz="$(npm_pack_tarball "$ROOT/dist/launcher" "launcher")"
  assert_tarball_identity "$platform_tgz" "@litmusio/miravo-cli-linux-x64"
  assert_tarball_identity "$launcher_tgz" "@litmusio/miravo"
  tar -tzf "$launcher_tgz" | grep -x "package/install.sh" >/dev/null || fail "launcher package is missing install.sh"
  tar -tzf "$launcher_tgz" | grep -x "package/install.ps1" >/dev/null || fail "launcher package is missing install.ps1"
}

npm_install_global() {
  local label=$1
  local prefix=$2
  shift 2
  mkdir -p "$prefix"
  if ! npm install --prefix "$prefix" --global "$@" >"$TMP_ROOT/$label.stdout.log" 2>"$TMP_ROOT/$label.stderr.log"; then
    cat "$TMP_ROOT/$label.stderr.log" >&2
    fail "npm install -g failed for $label"
  fi
}

expect_miravo_version() {
  local label=$1
  local bin=$2
  local expected=$3
  local actual

  if ! "$bin" --version >"$TMP_ROOT/$label.stdout.log" 2>"$TMP_ROOT/$label.stderr.log"; then
    cat "$TMP_ROOT/$label.stderr.log" >&2
    fail "miravo --version failed for $label"
  fi

  actual="$(tr -d "\r\n" <"$TMP_ROOT/$label.stdout.log")"
  [[ "$actual" == "$expected" ]] || fail "expected $bin --version to print $expected, got $actual"
}

host_is_musl() {
  command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi "musl"
}

host_supports_linux_x64_npm() {
  [[ "$(uname -s)" == "Linux" ]] || return 1
  [[ "$(uname -m)" == "x86_64" ]] || return 1
  ! host_is_musl
}

make_fake_binary() {
  local path=$1
  local version=$2
  cat >"$path" <<EOF
#!/bin/sh
if [ "\${1:-}" = "--version" ]; then
  echo "$version"
  exit 0
fi
echo "fake miravo $version \$*"
EOF
  chmod +x "$path"
}

make_console_dist() {
  local path=$1
  mkdir -p "$path"
  printf "<!doctype html>\n<title>Miravo</title>\n" >"$path/index.html"
}

make_nodesets_dist() {
  local path=$1
  mkdir -p "$path"
  printf "<UANodeSet/>\n" >"$path/Opc.Ua.NodeSet2.xml"
}

sha512_integrity() {
  printf "sha512-%s" "$(openssl dgst -sha512 -binary "$1" | base64 | tr -d '\n')"
}

publish_package() {
  local registry=$1
  local version=$2
  local target=$3
  local payload=$4
  local tarball="$registry/tarballs/cli-$target-$version.tgz"
  local package_name="@litmusio/miravo-cli-$target"
  mkdir -p "$registry/tarballs" "$registry/$package_name"
  tar -czf "$tarball" -C "$payload" package
  printf '{"name":"%s","version":"%s","dist":{"tarball":"file://%s","integrity":"%s"}}\n' \
    "$package_name" "$version" "$tarball" "$(sha512_integrity "$tarball")" >"$registry/$package_name/$version"
}

set_latest() {
  local registry=$1
  local version=$2
  local package_dir="$registry/-/package/@litmusio/miravo"
  mkdir -p "$package_dir"
  printf '{\n  "latest": "%s"\n}\n' "$version" >"$package_dir/dist-tags"
}

make_package() {
  local registry=$1
  local version=$2
  local target=$3
  local payload="$TMP_ROOT/payload-$target-$version"
  mkdir -p "$payload/package"
  make_fake_binary "$payload/package/miravo" "$version"
  make_console_dist "$payload/package/console-dist"
  make_nodesets_dist "$payload/package/nodesets"
  mkdir -p "$payload/package/native"
  printf "replaceable S7 library\n" >"$payload/package/native/miravo-s7.node"
  printf '{"name":"@litmusio/miravo-cli-%s"}\n' "$target" >"$payload/package/package.json"
  printf "Miravo licence %s\n" "$version" >"$payload/package/LICENSE"
  printf "Miravo notice\n" >"$payload/package/NOTICE"
  printf "third party notices\n" >"$payload/package/THIRD_PARTY_NOTICES.md"
  printf "third party licences\n" >"$payload/package/THIRD_PARTY_LICENSES.txt"
  mkdir -p "$payload/package/licenses/runtime"
  printf "Bun licence\n" >"$payload/package/licenses/runtime/Bun-1.0.0-LICENSE.md"
  publish_package "$registry" "$version" "$target" "$payload"
}

make_binary_only_package() {
  local registry=$1
  local version=$2
  local target=$3
  local payload="$TMP_ROOT/payload-binary-only-$target-$version"
  mkdir -p "$payload/package"
  make_fake_binary "$payload/package/miravo" "$version"
  publish_package "$registry" "$version" "$target" "$payload"
}

make_symlink_package() {
  local registry=$1
  local version=$2
  local target=$3
  local payload="$TMP_ROOT/payload-symlink-$target-$version"
  mkdir -p "$payload/package/console-dist"
  make_fake_binary "$payload/package/miravo" "$version"
  printf "<!doctype html>\n<title>Miravo</title>\n" >"$payload/package/console-dist/index.html"
  make_nodesets_dist "$payload/package/nodesets"
  ln -s /etc/passwd "$payload/package/console-dist/passwd"
  publish_package "$registry" "$version" "$target" "$payload"
}

make_minimal_path_without_curl_tar() {
  local path_dir=$1
  local resolved
  mkdir -p "$path_dir"
  resolved="$(command -v mkdir)" || fail "missing test dependency mkdir"
  ln -s "$resolved" "$path_dir/mkdir"
}

assert_path_entry_after_sourcing() {
  local config_file=$1
  local expected_entry=$2
  # shellcheck disable=SC2016
  env -i "$BASH_BIN" -c '
    set -euo pipefail
    . "$1"
    IFS=: read -r -a entries <<<"${PATH:-}"
    for entry in "${entries[@]}"; do
      if [[ "$entry" == "$2" ]]; then
        exit 0
      fi
    done
    exit 1
  ' _ "$config_file" "$expected_entry" || fail "expected $config_file to add $expected_entry to PATH"
}

bash -n "$INSTALL"
relative_links="$(
  {
    grep -oE '\]\([^)]*\)' "$ROOT/README.md" | grep -vE '^\]\((https://|#)' || true
    grep -oE "(src|href)=[\"'][^\"']*" "$ROOT/README.md" | grep -vE "=[\"'](https://|#)" || true
  }
)"
[[ -z "$relative_links" ]] || fail "root README has non-absolute links (npm renders only https:// links): $relative_links"

bash "$INSTALL" --help >/dev/null
expect_fail bash "$INSTALL" --unknown
expect_fail bash "$INSTALL" --version
expect_fail bash "$INSTALL" --version "../bad"

registry="$TMP_ROOT/registry"
bad_registry="$TMP_ROOT/bad-registry"
version="1.2.3"
set_latest "$registry" "$version"
set_latest "$bad_registry" "../bad"
for target in linux-x64 linux-arm64 linux-x64-musl linux-arm64-musl darwin-x64 darwin-arm64; do
  make_package "$registry" "$version" "$target"
done
export _MIRAVO_INSTALL_LIBC="glibc"

home_bad_latest="$TMP_ROOT/home-bad-latest"
mkdir -p "$home_bad_latest"
expect_fail env \
  HOME="$home_bad_latest" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$bad_registry" \
  bash "$INSTALL" --no-modify-path

home_dir_blocked="$TMP_ROOT/home-dir-blocked"
mkdir -p "$home_dir_blocked/.miravo/bin/miravo"
expect_failure_contains \
  "install-dir-blocked" \
  "is a directory, not the Miravo program" \
  env \
  HOME="$home_dir_blocked" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --no-modify-path
[[ -d "$home_dir_blocked/.miravo/bin/miravo" ]] || fail "installer removed the blocking directory"

home_linux="$TMP_ROOT/home-linux"
mkdir -p "$home_linux"
env \
  VERSION="99.99.99" \
  HOME="$home_linux" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --no-modify-path >/dev/null
assert_executable "$home_linux/.miravo/bin/miravo"
assert_file "$home_linux/.miravo/bin/console-dist/index.html"
assert_file "$home_linux/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"
assert_contains "$home_linux/.miravo/bin/native/miravo-s7.node" "replaceable S7 library"
assert_contains "$home_linux/.miravo/bin/licenses/LICENSE" "Miravo licence $version"
assert_contains "$home_linux/.miravo/bin/licenses/NOTICE" "Miravo notice"
assert_contains "$home_linux/.miravo/bin/licenses/THIRD_PARTY_NOTICES.md" "third party notices"
assert_contains "$home_linux/.miravo/bin/licenses/THIRD_PARTY_LICENSES.txt" "third party licences"
assert_contains "$home_linux/.miravo/bin/licenses/licenses/runtime/Bun-1.0.0-LICENSE.md" "Bun licence"
[[ -z "$(find "$home_linux/.miravo/bin" -maxdepth 1 -name '.licenses.*')" ]] || fail "installer left licence staging files behind"
[[ "$("$home_linux/.miravo/bin/miravo" --version)" == "$version" ]] || fail "VERSION env overrode latest release"

env \
  HOME="$home_linux" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --no-modify-path >"$TMP_ROOT/reinstall.log"
assert_contains "$TMP_ROOT/reinstall.log" "already installed"
assert_not_contains "$TMP_ROOT/reinstall.log" "Miravo installed"

repair_reinstall() {
  local label=$1
  env \
    HOME="$home_linux" \
    _MIRAVO_INSTALL_OS="Linux" \
    _MIRAVO_INSTALL_ARCH="x86_64" \
    MIRAVO_INSTALL_REGISTRY="file://$registry" \
    bash "$INSTALL" --no-modify-path >"$TMP_ROOT/repair-$label.log"
  assert_not_contains "$TMP_ROOT/repair-$label.log" "already installed"
  assert_contains "$TMP_ROOT/repair-$label.log" "Miravo installed"
  assert_contains "$home_linux/.miravo/bin/native/miravo-s7.node" "replaceable S7 library"
  assert_file "$home_linux/.miravo/bin/console-dist/index.html"
  [[ "$("$home_linux/.miravo/bin/miravo" --version)" == "$version" ]] || fail "$label: reinstall did not restore the binary"
}

rm "$home_linux/.miravo/bin/native/miravo-s7.node"
repair_reinstall "s7-missing"

rm "$home_linux/.miravo/bin/console-dist/index.html"
mkdir "$home_linux/.miravo/bin/console-dist/index.html"
repair_reinstall "console-dir"

printf '#!/bin/sh\necho "%s"\nexit 1\n' "$version" >"$home_linux/.miravo/bin/miravo"
repair_reinstall "version-probe-fails"

home_pinned_same="$TMP_ROOT/home-pinned-same"
mkdir -p "$home_pinned_same/.miravo/bin"
make_fake_binary "$home_pinned_same/.miravo/bin/miravo" "$version"
make_console_dist "$home_pinned_same/.miravo/bin/console-dist"
make_nodesets_dist "$home_pinned_same/.miravo/bin/nodesets"
mkdir -p "$home_pinned_same/.miravo/bin/native"
printf "replaceable S7 library\n" >"$home_pinned_same/.miravo/bin/native/miravo-s7.node"
mkdir -p "$home_pinned_same/.miravo/bin/licenses"
printf "Miravo licence\n" >"$home_pinned_same/.miravo/bin/licenses/LICENSE"
minimal_path="$TMP_ROOT/minimal-bin"
make_minimal_path_without_curl_tar "$minimal_path"
env \
  HOME="$home_pinned_same" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$TMP_ROOT/missing-registry" \
  PATH="$minimal_path" \
  "$BASH_BIN" "$INSTALL" --version "$version" --no-modify-path >"$TMP_ROOT/pinned-same.log"
assert_contains "$TMP_ROOT/pinned-same.log" "already installed"
assert_not_contains "$TMP_ROOT/pinned-same.log" "Miravo installed"

rm -rf "$home_pinned_same/.miravo/bin/licenses"
env \
  HOME="$home_pinned_same" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$version" --no-modify-path >"$TMP_ROOT/licenses-missing.log"
assert_contains "$TMP_ROOT/licenses-missing.log" "Miravo installed"
assert_contains "$home_pinned_same/.miravo/bin/licenses/LICENSE" "Miravo licence $version"

home_console_missing="$TMP_ROOT/home-console-missing"
mkdir -p "$home_console_missing/.miravo/bin"
make_fake_binary "$home_console_missing/.miravo/bin/miravo" "$version"
env \
  HOME="$home_console_missing" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$version" --no-modify-path >"$TMP_ROOT/console-missing.log"
assert_contains "$TMP_ROOT/console-missing.log" "Miravo installed"
assert_file "$home_console_missing/.miravo/bin/console-dist/index.html"
assert_file "$home_console_missing/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"

bad_version="2.0.0"
make_binary_only_package "$registry" "$bad_version" "linux-x64"
home_atomic="$TMP_ROOT/home-atomic"
mkdir -p "$home_atomic/.miravo/bin/console-dist"
mkdir -p "$home_atomic/.miravo/bin/nodesets"
make_fake_binary "$home_atomic/.miravo/bin/miravo" "0.9.0"
printf "old console\n" >"$home_atomic/.miravo/bin/console-dist/index.html"
printf "old nodeset\n" >"$home_atomic/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"
expect_fail env \
  HOME="$home_atomic" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$bad_version" --no-modify-path
[[ "$("$home_atomic/.miravo/bin/miravo" --version)" == "0.9.0" ]] || fail "failed install replaced old binary"
assert_contains "$home_atomic/.miravo/bin/console-dist/index.html" "old console"
assert_contains "$home_atomic/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml" "old nodeset"

missing_asset_version="2.1.0"
home_missing_asset="$TMP_ROOT/home-missing-asset"
mkdir -p "$home_missing_asset"
expect_fail env \
  HOME="$home_missing_asset" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$missing_asset_version" --no-modify-path
assert_contains "$TMP_ROOT/stderr.log" "Miravo $missing_asset_version is not published for linux-x64"

home_missing_asset_musl="$TMP_ROOT/home-missing-asset-musl"
mkdir -p "$home_missing_asset_musl"
expect_fail env \
  HOME="$home_missing_asset_musl" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  _MIRAVO_INSTALL_LIBC="musl" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$missing_asset_version" --no-modify-path
assert_contains "$TMP_ROOT/stderr.log" "Miravo $missing_asset_version is not published for linux-x64-musl"

symlink_version="3.0.0"
make_symlink_package "$registry" "$symlink_version" "linux-x64"
home_symlink="$TMP_ROOT/home-symlink"
mkdir -p "$home_symlink"
expect_fail env \
  HOME="$home_symlink" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$symlink_version" --no-modify-path

tamper_version="3.1.0"
make_package "$registry" "$tamper_version" "linux-x64"
printf "tampered" >>"$registry/tarballs/cli-linux-x64-$tamper_version.tgz"
home_tamper="$TMP_ROOT/home-tamper"
mkdir -p "$home_tamper"
expect_fail env \
  HOME="$home_tamper" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$tamper_version" --no-modify-path
assert_contains "$TMP_ROOT/stderr.log" "Checksum mismatch for @litmusio/miravo-cli-linux-x64@$tamper_version"
[[ ! -e "$home_tamper/.miravo/bin/miravo" ]] || fail "tampered package was installed"

nointegrity_version="3.2.0"
make_package "$registry" "$nointegrity_version" "linux-x64"
manifest_path="$registry/@litmusio/miravo-cli-linux-x64/$nointegrity_version"
sed 's/"integrity":"[^"]*"/"integrity":"sha1-abc"/' "$manifest_path" >"$manifest_path.tmp"
mv "$manifest_path.tmp" "$manifest_path"
home_nointegrity="$TMP_ROOT/home-nointegrity"
mkdir -p "$home_nointegrity"
expect_fail env \
  HOME="$home_nointegrity" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$nointegrity_version" --no-modify-path
assert_contains "$TMP_ROOT/stderr.log" "no tarball or sha512 checksum for @litmusio/miravo-cli-linux-x64@$nointegrity_version"
[[ ! -e "$home_nointegrity/.miravo/bin/miravo" ]] || fail "package without sha512 integrity was installed"

home_linux_musl="$TMP_ROOT/home-linux-musl"
mkdir -p "$home_linux_musl"
env \
  HOME="$home_linux_musl" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  _MIRAVO_INSTALL_LIBC="musl" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "$version" --no-modify-path >"$TMP_ROOT/linux-musl.log"
assert_contains "$TMP_ROOT/linux-musl.log" "linux-x64-musl"
assert_executable "$home_linux_musl/.miravo/bin/miravo"

home_arm="$TMP_ROOT/home-arm"
mkdir -p "$home_arm"
env \
  HOME="$home_arm" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="aarch64" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "v$version" --no-modify-path >/dev/null
assert_executable "$home_arm/.miravo/bin/miravo"

home_arm_musl="$TMP_ROOT/home-arm-musl"
mkdir -p "$home_arm_musl"
env \
  HOME="$home_arm_musl" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="aarch64" \
  _MIRAVO_INSTALL_LIBC="musl" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --version "v$version" --no-modify-path >"$TMP_ROOT/arm-musl.log"
assert_contains "$TMP_ROOT/arm-musl.log" "linux-arm64-musl"
assert_executable "$home_arm_musl/.miravo/bin/miravo"

home_darwin_x64="$TMP_ROOT/home-darwin-x64"
mkdir -p "$home_darwin_x64"
env \
  HOME="$home_darwin_x64" \
  _MIRAVO_INSTALL_OS="Darwin" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  _MIRAVO_INSTALL_ROSETTA="0" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --no-modify-path >"$TMP_ROOT/darwin-x64.log"
assert_contains "$TMP_ROOT/darwin-x64.log" "darwin-x64"

home_rosetta="$TMP_ROOT/home-rosetta"
mkdir -p "$home_rosetta"
env \
  HOME="$home_rosetta" \
  _MIRAVO_INSTALL_OS="Darwin" \
  _MIRAVO_INSTALL_ARCH="x86_64" \
  _MIRAVO_INSTALL_ROSETTA="1" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --no-modify-path >"$TMP_ROOT/rosetta.log"
assert_contains "$TMP_ROOT/rosetta.log" "darwin-arm64"

home_unsupported="$TMP_ROOT/home-unsupported"
mkdir -p "$home_unsupported"
expect_fail env \
  HOME="$home_unsupported" \
  _MIRAVO_INSTALL_OS="Linux" \
  _MIRAVO_INSTALL_ARCH="ppc64le" \
  MIRAVO_INSTALL_REGISTRY="file://$registry" \
  bash "$INSTALL" --no-modify-path

local_dir="$TMP_ROOT/local"
home_binary="$TMP_ROOT/home-binary"
mkdir -p "$local_dir" "$home_binary"
make_fake_binary "$local_dir/miravo" "9.9.9"
make_console_dist "$local_dir/console-dist"
make_nodesets_dist "$local_dir/nodesets"
env \
  HOME="$home_binary" \
  bash "$INSTALL" --binary "$local_dir/miravo" --no-modify-path >/dev/null
assert_executable "$home_binary/.miravo/bin/miravo"
assert_file "$home_binary/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"

home_skill="$TMP_ROOT/home-skill"
mkdir -p "$home_skill"
env HOME="$home_skill" MIRAVO_INSTALL_SKILL=1 \
  bash "$INSTALL" --binary "$local_dir/miravo" --no-modify-path >"$TMP_ROOT/skill-on.log"
assert_contains "$TMP_ROOT/skill-on.log" "fake miravo 9.9.9 skill install"
assert_not_contains "$TMP_ROOT/skill-on.log" "skill install --force"
env HOME="$home_skill" MIRAVO_INSTALL_SKILL=0 \
  bash "$INSTALL" --binary "$local_dir/miravo" --no-modify-path >"$TMP_ROOT/skill-off.log"
assert_not_contains "$TMP_ROOT/skill-off.log" "skill install"

local_no_console="$TMP_ROOT/local-no-console"
home_binary_stale="$TMP_ROOT/home-binary-stale"
mkdir -p "$local_no_console" "$home_binary_stale/.miravo/bin/console-dist"
make_fake_binary "$local_no_console/miravo" "10.0.0"
make_nodesets_dist "$local_no_console/nodesets"
make_fake_binary "$home_binary_stale/.miravo/bin/miravo" "9.0.0"
printf "old console\n" >"$home_binary_stale/.miravo/bin/console-dist/index.html"
mkdir -p "$home_binary_stale/.miravo/bin/nodesets"
printf "old nodeset\n" >"$home_binary_stale/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"
expect_fail env \
  HOME="$home_binary_stale" \
  bash "$INSTALL" --binary "$local_no_console/miravo" --no-modify-path
[[ "$("$home_binary_stale/.miravo/bin/miravo" --version)" == "9.0.0" ]] || fail "local binary without console replaced old binary"
assert_contains "$home_binary_stale/.miravo/bin/console-dist/index.html" "old console"
assert_contains "$home_binary_stale/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml" "old nodeset"

local_no_nodesets="$TMP_ROOT/local-no-nodesets"
home_binary_nodesets_stale="$TMP_ROOT/home-binary-nodesets-stale"
mkdir -p "$local_no_nodesets" "$home_binary_nodesets_stale/.miravo/bin/nodesets"
make_fake_binary "$local_no_nodesets/miravo" "10.1.0"
make_console_dist "$local_no_nodesets/console-dist"
make_fake_binary "$home_binary_nodesets_stale/.miravo/bin/miravo" "9.1.0"
make_console_dist "$home_binary_nodesets_stale/.miravo/bin/console-dist"
printf "old nodeset\n" >"$home_binary_nodesets_stale/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"
expect_fail env \
  HOME="$home_binary_nodesets_stale" \
  bash "$INSTALL" --binary "$local_no_nodesets/miravo" --no-modify-path
[[ "$("$home_binary_nodesets_stale/.miravo/bin/miravo" --version)" == "9.1.0" ]] || fail "local binary without nodesets replaced old binary"
assert_contains "$home_binary_nodesets_stale/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml" "old nodeset"

local_symlink_target="$TMP_ROOT/local-symlink-target/dist"
local_symlink_src="$TMP_ROOT/local-symlink-src"
home_binary_symlink="$TMP_ROOT/home-binary-symlink"
mkdir -p "$local_symlink_src" "$home_binary_symlink"
make_fake_binary "$local_symlink_src/miravo" "11.0.0"
make_console_dist "$local_symlink_target"
make_nodesets_dist "$local_symlink_src/nodesets"
ln -s "$local_symlink_target" "$local_symlink_src/console-dist"
env \
  HOME="$home_binary_symlink" \
  bash "$INSTALL" --binary "$local_symlink_src/miravo" --no-modify-path >/dev/null
assert_executable "$home_binary_symlink/.miravo/bin/miravo"
assert_file "$home_binary_symlink/.miravo/bin/console-dist/index.html"
assert_file "$home_binary_symlink/.miravo/bin/nodesets/Opc.Ua.NodeSet2.xml"
[[ ! -L "$home_binary_symlink/.miravo/bin/console-dist" ]] || fail "installed console-dist should not be a symlink"

home_path="$TMP_ROOT/home-path"
mkdir -p "$home_path"
printf "# shell\n" >"$home_path/.bashrc"
env \
  HOME="$home_path" \
  SHELL="/bin/bash" \
  PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_path/.bashrc" "export PATH='$home_path/.miravo/bin':\"\$PATH\""

home_zsh_fresh="$TMP_ROOT/home-zsh-fresh"
mkdir -p "$home_zsh_fresh"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_zsh_fresh" SHELL="/bin/zsh" PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_zsh_fresh/.zshrc" "export PATH='$home_zsh_fresh/.miravo/bin':\"\$PATH\""
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_zsh_fresh" SHELL="/bin/zsh" PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
[[ "$(grep -Fc "$home_zsh_fresh/.miravo/bin" "$home_zsh_fresh/.zshrc")" == "1" ]] || fail "reinstall appended the PATH line to .zshrc twice"

home_zsh_zdotdir="$TMP_ROOT/home-zsh-zdotdir"
mkdir -p "$home_zsh_zdotdir"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_zsh_zdotdir" ZDOTDIR="$home_zsh_zdotdir/zdot" SHELL="/bin/zsh" PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_zsh_zdotdir/zdot/.zshrc" "export PATH='$home_zsh_zdotdir/.miravo/bin':\"\$PATH\""
[[ ! -e "$home_zsh_zdotdir/.zshrc" ]] || fail "installer created .zshrc in HOME although ZDOTDIR is set"

home_zsh_existing="$TMP_ROOT/home-zsh-existing"
mkdir -p "$home_zsh_existing"
printf "# mine\n" >"$home_zsh_existing/.zshrc"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_zsh_existing" SHELL="/bin/zsh" PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_zsh_existing/.zshrc" "# mine"
assert_contains "$home_zsh_existing/.zshrc" "export PATH='$home_zsh_existing/.miravo/bin':\"\$PATH\""

home_zsh_nomodify="$TMP_ROOT/home-zsh-nomodify"
mkdir -p "$home_zsh_nomodify"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_zsh_nomodify" SHELL="/bin/zsh" PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" --no-modify-path >/dev/null
[[ ! -e "$home_zsh_nomodify/.zshrc" ]] || fail "--no-modify-path created .zshrc"

home_bash_fresh_linux="$TMP_ROOT/home-bash-fresh-linux"
mkdir -p "$home_bash_fresh_linux"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_bash_fresh_linux" SHELL="/bin/bash" PATH="/usr/bin:/bin" _MIRAVO_INSTALL_OS="Linux" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_bash_fresh_linux/.bashrc" "export PATH='$home_bash_fresh_linux/.miravo/bin':\"\$PATH\""
[[ ! -e "$home_bash_fresh_linux/.bash_profile" ]] || fail "installer created .bash_profile on Linux"

home_bash_fresh_mac="$TMP_ROOT/home-bash-fresh-mac"
mkdir -p "$home_bash_fresh_mac"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_bash_fresh_mac" SHELL="/bin/bash" PATH="/usr/bin:/bin" _MIRAVO_INSTALL_OS="Darwin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_bash_fresh_mac/.bash_profile" "export PATH='$home_bash_fresh_mac/.miravo/bin':\"\$PATH\""
[[ ! -e "$home_bash_fresh_mac/.bashrc" ]] || fail "installer created .bashrc on macOS"

home_fish_fresh="$TMP_ROOT/home-fish-fresh"
mkdir -p "$home_fish_fresh"
env -u XDG_CONFIG_HOME -u ZDOTDIR HOME="$home_fish_fresh" SHELL="/usr/bin/fish" PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_fish_fresh/.config/fish/config.fish" "fish_add_path '$home_fish_fresh/.miravo/bin'"

home_bash_login="$TMP_ROOT/home-bash-login"
mkdir -p "$home_bash_login"
printf "# profile\n" >"$home_bash_login/.bash_profile"
printf "# rc\n" >"$home_bash_login/.bashrc"
env \
  HOME="$home_bash_login" \
  SHELL="/bin/bash" \
  PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_bash_login/.bash_profile" "export PATH='$home_bash_login/.miravo/bin':\"\$PATH\""
assert_not_contains "$home_bash_login/.bashrc" "miravo"

home_path_present="$TMP_ROOT/home-path-present"
mkdir -p "$home_path_present"
printf "# shell\n" >"$home_path_present/.bashrc"
env \
  HOME="$home_path_present" \
  SHELL="/bin/bash" \
  PATH="/usr/bin:$home_path_present/.miravo/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_not_contains "$home_path_present/.bashrc" "miravo"

home_no_path="$TMP_ROOT/home-no-path"
mkdir -p "$home_no_path"
printf "# shell\n" >"$home_no_path/.bashrc"
env \
  HOME="$home_no_path" \
  SHELL="/bin/bash" \
  PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" --no-modify-path >"$TMP_ROOT/no-path.log"
if grep -Fq "miravo" "$home_no_path/.bashrc"; then
  fail "--no-modify-path wrote to shell config"
fi
assert_not_contains "$TMP_ROOT/no-path.log" "export PATH"
assert_contains "$TMP_ROOT/no-path.log" "$home_no_path/.miravo/bin/miravo' start -t smart-factory"

home_actions="$TMP_ROOT/home-actions"
github_path="$TMP_ROOT/github-path"
mkdir -p "$home_actions"
env \
  HOME="$home_actions" \
  GITHUB_ACTIONS="true" \
  GITHUB_PATH="$github_path" \
  bash "$INSTALL" --binary "$local_dir/miravo" --no-modify-path >/dev/null
[[ ! -e "$github_path" ]] || fail "--no-modify-path wrote to GITHUB_PATH"
env \
  HOME="$home_actions" \
  GITHUB_ACTIONS="true" \
  GITHUB_PATH="$github_path" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$github_path" "$home_actions/.miravo/bin"

home_space="$TMP_ROOT/home space"
mkdir -p "$home_space"
printf "# shell\n" >"$home_space/.bashrc"
env \
  HOME="$home_space" \
  SHELL="/bin/bash" \
  PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_contains "$home_space/.bashrc" "export PATH='$home_space/.miravo/bin':\"\$PATH\""

home_special="$TMP_ROOT/home-\$-quote'-backslash\\-space dir"
mkdir -p "$home_special"
printf "# shell\n" >"$home_special/.bashrc"
env \
  HOME="$home_special" \
  SHELL="/bin/bash" \
  PATH="/usr/bin:/bin" \
  bash "$INSTALL" --binary "$local_dir/miravo" >/dev/null
assert_path_entry_after_sourcing "$home_special/.bashrc" "$home_special/.miravo/bin"

if host_supports_linux_x64_npm; then
  setup_local_tarballs
  npm_prefix="$TMP_ROOT/npm-global"
  npm_install_global "npm-linux-x64" "$npm_prefix" "$launcher_tgz" "$platform_tgz"
  expect_miravo_version "npm-linux-x64-version" "$npm_prefix/bin/miravo" "$expected_cli_version"

  npm_omit_prefix="$TMP_ROOT/npm-omit-optional"
  npm_install_global "npm-omit-optional-install" "$npm_omit_prefix" --omit=optional "$launcher_tgz"
  expect_failure_contains \
    "npm-omit-optional-version" \
    "is not installed" \
    "$npm_omit_prefix/bin/miravo" \
    --version
else
  printf "skipping host linux-x64 npm scenarios (requires glibc linux x64)\n"
fi

printf "install tests passed\n"
