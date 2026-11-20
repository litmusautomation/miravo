#!/usr/bin/env bash
set -euo pipefail

# Runs only once the whole script has downloaded, so a cut-off `curl | bash` does nothing.
main() {
APP=miravo
REPO=litmusautomation/miravo
PACKAGE=@litmusio/miravo
REGISTRY="${MIRAVO_INSTALL_REGISTRY:-https://registry.npmjs.org}"
REGISTRY="${REGISTRY%/}"
VERSIONS_URL="https://www.npmjs.com/package/$PACKAGE?activeTab=versions"
SUPPORTED_TARGETS="linux-x64, linux-arm64, linux-x64-musl, linux-arm64-musl, darwin-x64, darwin-arm64"
STANDARD_NODESET_REL_PATH="nodesets/Opc.Ua.NodeSet2.xml"

if [[ -n "${NO_COLOR:-}" || ! -t 2 ]]; then
  MUTED=""
  RED=""
  NC=""
else
  MUTED=$'\033[0;2m'
  RED=$'\033[0;31m'
  NC=$'\033[0m'
fi

usage() {
  cat <<'EOF'
Miravo Installer

Usage: install [options]

Environment:
    MIRAVO_INSTALL_SKILL=1|0  Install the Miravo agent skill without asking (1) or skip it (0)
    MIRAVO_INSTALL_REGISTRY   npm registry to download from (default https://registry.npmjs.org)

Options:
    -h, --help              Display this help message
    -v, --version <version> Install a specific version
    -b, --binary <path>     Install from a local binary with sibling console-dist and nodesets
        --no-modify-path    Don't modify shell config files

Examples:
    curl -fsSL https://cdn.jsdelivr.net/npm/@litmusio/miravo/install.sh | bash
    curl -fsSL https://cdn.jsdelivr.net/npm/@litmusio/miravo/install.sh | bash -s -- --version <version>
    ./install.sh --binary /path/to/miravo
EOF
}

print_message() {
  local level=$1
  local message=$2

  if [[ "$level" == "error" ]]; then
    printf "%b%s%b\n" "$RED" "$message" "$NC" >&2
  else
    printf "%s%b\n" "$message" "$NC"
  fi
}

die() {
  local message=$1
  local fix=${2:-}
  print_message error "Error: $message"
  if [[ -n "$fix" ]]; then
    print_message error "${MUTED}$fix${NC}"
  fi
  exit 1
}

requested_version=""
no_modify_path=false
binary_path=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h | --help)
      usage
      exit 0
      ;;
    -v | --version)
      if [[ -n "${2:-}" && "${2:0:1}" != "-" ]]; then
        requested_version="$2"
        shift 2
      else
        die "--version requires a version argument" "Use --version <version>. See $VERSIONS_URL."
      fi
      ;;
    -b | --binary)
      if [[ -n "${2:-}" && "${2:0:1}" != "-" ]]; then
        binary_path="$2"
        shift 2
      else
        die "--binary requires a path argument" "Use --binary /path/to/miravo."
      fi
      ;;
    --no-modify-path)
      no_modify_path=true
      shift
      ;;
    *)
      die "Unknown option '$1'" "Run ./install.sh --help for supported options."
      ;;
  esac
done

INSTALL_HOME="${HOME:-}"
if [[ -z "$INSTALL_HOME" ]]; then
  die "HOME is not set" "Set HOME to a writable directory, then rerun."
fi

INSTALL_DIR="$INSTALL_HOME/.miravo/bin"
WORK_DIR=""
specific_version=""
target=""
path_status=""

cleanup() {
  if [[ -n "${WORK_DIR:-}" && -d "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

require_command() {
  local command_name=$1
  local fix=$2
  if ! command -v "$command_name" >/dev/null 2>&1; then
    die "$command_name required but missing" "$fix"
  fi
}

prepare_install_dir() {
  if [[ ! -d "$INSTALL_HOME" ]]; then
    die "Home directory '$INSTALL_HOME' does not exist" "Create it or set HOME to a writable directory."
  fi
  if [[ ! -w "$INSTALL_HOME" ]]; then
    die "Home directory '$INSTALL_HOME' is not writable" "Fix permissions or set HOME to a writable directory."
  fi
  mkdir -p "$INSTALL_DIR" || die "Failed to create $INSTALL_DIR" "Check directory permissions."
  if [[ -d "$INSTALL_DIR/$APP" && ! -L "$INSTALL_DIR/$APP" ]]; then
    die "$INSTALL_DIR/$APP is a directory, not the Miravo program" "Move or remove that directory, then rerun the installer."
  fi
}

normalize_version() {
  local raw=$1
  raw="${raw#v}"
  if [[ -z "$raw" ]]; then
    die "Version cannot be empty" "Use --version <version>. See $VERSIONS_URL."
  fi
  if [[ ! "$raw" =~ ^[0-9][0-9A-Za-z._+-]*$ ]]; then
    die "Invalid version '$raw'" "Use a published version from $VERSIONS_URL."
  fi
  printf "%s" "$raw"
}

resolve_platform() {
  local raw_os raw_arch os arch rosetta_flag
  raw_os="${_MIRAVO_INSTALL_OS:-$(uname -s)}"
  raw_arch="${_MIRAVO_INSTALL_ARCH:-$(uname -m)}"

  case "$raw_os" in
    Linux | linux) os="linux" ;;
    Darwin | darwin) os="darwin" ;;
    *) die "Unsupported platform \"$raw_os/$raw_arch\"" "Supported: $SUPPORTED_TARGETS." ;;
  esac

  case "$raw_arch" in
    x86_64 | amd64 | x64) arch="x64" ;;
    aarch64 | arm64) arch="arm64" ;;
    *) die "Unsupported platform \"$os/$raw_arch\"" "Supported: $SUPPORTED_TARGETS." ;;
  esac

  if [[ "$os" == "darwin" && "$arch" == "x64" ]]; then
    if [[ -n "${_MIRAVO_INSTALL_ROSETTA:-}" ]]; then
      rosetta_flag="$_MIRAVO_INSTALL_ROSETTA"
    else
      rosetta_flag="$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)"
    fi
    if [[ "$rosetta_flag" == "1" ]]; then
      arch="arm64"
    fi
  fi

  if [[ "$os" == "linux" ]]; then
    if [[ "$(resolve_linux_libc)" == "musl" ]]; then
      printf "%s-%s-musl" "$os" "$arch"
    else
      printf "%s-%s" "$os" "$arch"
    fi
    return 0
  fi

  printf "%s-%s" "$os" "$arch"
}

detect_linux_musl() {
  if [[ -f /etc/alpine-release ]]; then
    return 0
  fi
  command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi "musl"
}

resolve_linux_libc() {
  case "${_MIRAVO_INSTALL_LIBC:-}" in
    glibc | musl)
      printf "%s" "$_MIRAVO_INSTALL_LIBC"
      return 0
      ;;
    "")
      ;;
    *)
      die "Unsupported Linux libc \"$_MIRAVO_INSTALL_LIBC\"" "Set _MIRAVO_INSTALL_LIBC to glibc or musl."
      ;;
  esac

  if detect_linux_musl; then
    printf "musl"
  else
    printf "glibc"
  fi
}

json_field() {
  printf "%s" "$1" | tr -d '\n\r' |
    sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p"
}

fetch_latest_version() {
  local body latest
  body="$(curl -fsSL --retry 3 "$REGISTRY/-/package/${PACKAGE/\//%2f}/dist-tags")" ||
    die "Failed to fetch the latest Miravo version from $REGISTRY" "Check your network, or pin one with --version <version> (see $VERSIONS_URL)."
  latest="$(json_field "$body" latest)"
  if [[ -z "$latest" ]]; then
    die "Failed to parse the latest Miravo version" "Pin one with --version <version> (see $VERSIONS_URL)."
  fi
  normalize_version "$latest"
}

check_existing_version() {
  local installed_output installed_version
  if [[ ! -x "$INSTALL_DIR/$APP" ]]; then
    return 0
  fi

  installed_output="$("$INSTALL_DIR/$APP" --version 2>/dev/null)" || installed_output=""
  installed_version="${installed_output%%$'\n'*}"
  installed_version="${installed_version//[[:space:]]/}"
  if [[ "$installed_version" == "$specific_version" && -f "$INSTALL_DIR/console-dist/index.html" && -f "$INSTALL_DIR/$STANDARD_NODESET_REL_PATH" && -f "$INSTALL_DIR/native/miravo-s7.node" && -f "$INSTALL_DIR/licenses/LICENSE" ]]; then
    print_message info "${MUTED}Version ${NC}$specific_version${MUTED} already installed${NC}"
    exit 0
  fi

  if [[ -n "$installed_version" ]]; then
    print_message info "${MUTED}Installed version: ${NC}$installed_version"
  fi
}

path_contains_install_dir() {
  local entry
  local -a entries
  IFS=: read -r -a entries <<<"${PATH:-}"
  for entry in "${entries[@]}"; do
    if [[ "$entry" == "$INSTALL_DIR" ]]; then
      return 0
    fi
  done
  return 1
}

shell_quote() {
  local value=$1
  printf "%s" "'"
  while [[ "$value" == *"'"* ]]; do
    printf "%s%s" "${value%%\'*}" "'\\''"
    value="${value#*\'}"
  done
  printf "%s%s" "$value" "'"
}

fish_quote() {
  local value=${1//\\/\\\\}
  value=${value//\'/\\\'}
  printf "'%s'" "$value"
}

validate_source_binary() {
  local source_binary=$1
  local origin=$2
  local allow_symlink=$3

  if [[ ! -f "$source_binary" ]]; then
    die "$origin missing $APP binary" "Use a complete Miravo install payload."
  fi
  if [[ "$allow_symlink" != "true" && -L "$source_binary" ]]; then
    die "$origin contains symlinked $APP binary" "Use a Miravo package with a regular executable file."
  fi
}

validate_console_dist() {
  local source_console=$1
  local origin=$2
  local allow_symlink=$3
  local symlink=""

  if [[ ! -d "$source_console" || ! -f "$source_console/index.html" ]]; then
    die "$origin missing console-dist/index.html" "Use a complete Miravo install payload."
  fi

  if [[ "$allow_symlink" == "true" ]]; then
    return 0
  fi

  symlink="$(find "$source_console" -type l -print -quit)"
  if [[ -n "$symlink" ]]; then
    die "$origin console-dist contains symlink '$symlink'" "Use a console-dist directory with regular files only."
  fi
}

validate_nodesets_dir() {
  local source_nodesets=$1
  local origin=$2
  local allow_symlink=$3
  local symlink=""

  if [[ ! -d "$source_nodesets" || ! -f "$source_nodesets/Opc.Ua.NodeSet2.xml" ]]; then
    die "$origin missing nodesets/Opc.Ua.NodeSet2.xml" "Use a complete Miravo install payload."
  fi

  if [[ "$allow_symlink" == "true" ]]; then
    return 0
  fi

  symlink="$(find "$source_nodesets" -type l -print -quit)"
  if [[ -n "$symlink" ]]; then
    die "$origin nodesets contains symlink '$symlink'" "Use a nodesets directory with regular files only."
  fi
}

rollback_install_payload() {
  local old_console=$1
  local old_nodesets=$2
  local staged_binary=$3
  local staged_console=$4
  local staged_nodesets=$5
  local moved_console=$6
  local moved_nodesets=$7
  local old_native=$8
  local staged_native=$9
  local moved_native=${10}
  local keep_native=${11:-false}

  rm -rf "${INSTALL_DIR:?}/console-dist" "${INSTALL_DIR:?}/nodesets" "$staged_binary" "$staged_console" "$staged_nodesets"
  rm -rf "$staged_native"
  if [[ "$keep_native" != "true" ]]; then
    rm -rf "${INSTALL_DIR:?}/native"
  fi
  if [[ "$moved_native" == "true" && ( -e "$old_native" || -L "$old_native" ) ]]; then
    mv "$old_native" "$INSTALL_DIR/native" || true
  fi
  if [[ "$moved_console" == "true" && ( -e "$old_console" || -L "$old_console" ) ]]; then
    mv "$old_console" "$INSTALL_DIR/console-dist" || true
  fi
  if [[ "$moved_nodesets" == "true" && ( -e "$old_nodesets" || -L "$old_nodesets" ) ]]; then
    mv "$old_nodesets" "$INSTALL_DIR/nodesets" || true
  fi
}

replace_installed_payload() {
  local staged_binary=$1
  local staged_console=$2
  local staged_nodesets=$3
  local staged_native=$4
  local old_console old_nodesets old_native moved_console moved_nodesets moved_native
  old_console="$INSTALL_DIR/.console-dist.old.$$"
  old_nodesets="$INSTALL_DIR/.nodesets.old.$$"
  old_native="$INSTALL_DIR/.native.old.$$"
  moved_console=false
  moved_nodesets=false
  moved_native=false

  rm -rf "$old_console" "$old_nodesets" "$old_native"

  if [[ -e "$INSTALL_DIR/console-dist" || -L "$INSTALL_DIR/console-dist" ]]; then
    if ! mv "$INSTALL_DIR/console-dist" "$old_console"; then
      die "Failed to move existing console-dist" "Check permissions for $INSTALL_DIR."
    fi
    moved_console=true
  fi

  if [[ -e "$INSTALL_DIR/nodesets" || -L "$INSTALL_DIR/nodesets" ]]; then
    if ! mv "$INSTALL_DIR/nodesets" "$old_nodesets"; then
      if [[ "$moved_console" == "true" && ( -e "$old_console" || -L "$old_console" ) ]]; then
        mv "$old_console" "$INSTALL_DIR/console-dist" || true
      fi
      die "Failed to move existing nodesets" "Check permissions for $INSTALL_DIR."
    fi
    moved_nodesets=true
  fi

  if [[ -e "$INSTALL_DIR/native" || -L "$INSTALL_DIR/native" ]]; then
    if ! mv "$INSTALL_DIR/native" "$old_native"; then
      rollback_install_payload "$old_console" "$old_nodesets" "$staged_binary" "$staged_console" "$staged_nodesets" "$moved_console" "$moved_nodesets" "$old_native" "$staged_native" "$moved_native" "true"
      die "Failed to move existing native libraries" "Check permissions for $INSTALL_DIR."
    fi
    moved_native=true
  fi

  if ! mv "$staged_console" "$INSTALL_DIR/console-dist"; then
    rollback_install_payload "$old_console" "$old_nodesets" "$staged_binary" "$staged_console" "$staged_nodesets" "$moved_console" "$moved_nodesets" "$old_native" "$staged_native" "$moved_native"
    die "Failed to install console-dist" "Check permissions for $INSTALL_DIR."
  fi

  if ! mv "$staged_nodesets" "$INSTALL_DIR/nodesets"; then
    rollback_install_payload "$old_console" "$old_nodesets" "$staged_binary" "$staged_console" "$staged_nodesets" "$moved_console" "$moved_nodesets" "$old_native" "$staged_native" "$moved_native"
    die "Failed to install nodesets" "Check permissions for $INSTALL_DIR."
  fi

  if [[ -d "$staged_native" ]] && ! mv "$staged_native" "$INSTALL_DIR/native"; then
    rollback_install_payload "$old_console" "$old_nodesets" "$staged_binary" "$staged_console" "$staged_nodesets" "$moved_console" "$moved_nodesets" "$old_native" "$staged_native" "$moved_native"
    die "Failed to install native libraries" "Check permissions for $INSTALL_DIR."
  fi

  if ! mv -f "$staged_binary" "$INSTALL_DIR/$APP"; then
    rollback_install_payload "$old_console" "$old_nodesets" "$staged_binary" "$staged_console" "$staged_nodesets" "$moved_console" "$moved_nodesets" "$old_native" "$staged_native" "$moved_native"
    die "Failed to install $APP binary" "Check permissions for $INSTALL_DIR."
  fi

  rm -rf "$old_console" "$old_nodesets" "$old_native"
}

install_licenses() {
  local source_licenses=$1
  local staged_licenses old_licenses
  staged_licenses="$INSTALL_DIR/.licenses.tmp.$$"
  old_licenses="$INSTALL_DIR/.licenses.old.$$"
  rm -rf "$staged_licenses" "$old_licenses"

  if [[ -n "$source_licenses" ]]; then
    cp -RL "$source_licenses" "$staged_licenses" || die "Failed to stage licence files" "Check permissions for $INSTALL_DIR."
  fi

  if [[ -e "$INSTALL_DIR/licenses" || -L "$INSTALL_DIR/licenses" ]]; then
    mv "$INSTALL_DIR/licenses" "$old_licenses" || {
      rm -rf "$staged_licenses"
      die "Failed to move existing licence files" "Check permissions for $INSTALL_DIR."
    }
  fi
  if [[ -d "$staged_licenses" ]] && ! mv "$staged_licenses" "$INSTALL_DIR/licenses"; then
    [[ ! -e "$old_licenses" ]] || mv "$old_licenses" "$INSTALL_DIR/licenses" || true
    rm -rf "$staged_licenses"
    die "Failed to install licence files" "Check permissions for $INSTALL_DIR."
  fi
  rm -rf "$old_licenses"
}

install_payload() {
  local source_binary=$1
  local source_console=$2
  local source_nodesets=$3
  local origin=$4
  local allow_symlink=$5
  local source_licenses=${6:-}
  local staged_binary staged_console staged_nodesets staged_native source_native

  validate_source_binary "$source_binary" "$origin" "$allow_symlink"
  validate_console_dist "$source_console" "$origin" "$allow_symlink"
  validate_nodesets_dir "$source_nodesets" "$origin" "$allow_symlink"

  staged_binary="$INSTALL_DIR/.$APP.tmp.$$"
  staged_console="$INSTALL_DIR/.console-dist.tmp.$$"
  staged_nodesets="$INSTALL_DIR/.nodesets.tmp.$$"
  staged_native="$INSTALL_DIR/.native.tmp.$$"
  source_native="$(dirname "$source_binary")/native"
  rm -rf "$staged_binary" "$staged_console" "$staged_nodesets" "$staged_native"

  cp -L "$source_binary" "$staged_binary" || die "Failed to stage $APP binary" "Check permissions for $INSTALL_DIR."
  chmod 755 "$staged_binary" || die "Failed to mark $APP executable" "Check permissions for $INSTALL_DIR."
  cp -RL "$source_console" "$staged_console" || die "Failed to stage console-dist" "Check permissions for $INSTALL_DIR."
  cp -RL "$source_nodesets" "$staged_nodesets" || die "Failed to stage nodesets" "Check permissions for $INSTALL_DIR."

  if [[ -d "$source_native" ]]; then
    cp -RL "$source_native" "$staged_native" || die "Failed to stage native libraries" "Check permissions for $INSTALL_DIR."
  fi

  replace_installed_payload "$staged_binary" "$staged_console" "$staged_nodesets" "$staged_native"
  install_licenses "$source_licenses"
}

validate_archive_contents() {
  local archive_path=$1
  local filename=$2
  local list_path verbose_path entry normalized line type

  list_path="$WORK_DIR/archive-list.txt"
  verbose_path="$WORK_DIR/archive-verbose.txt"
  tar -tzf "$archive_path" >"$list_path" || die "Failed to read $filename" "Rerun the installer; the download may be incomplete."
  tar -tzvf "$archive_path" >"$verbose_path" || die "Failed to inspect $filename" "Rerun the installer; the download may be incomplete."

  while IFS= read -r line; do
    type="${line:0:1}"
    case "$type" in
      - | d)
        ;;
      l | h)
        die "Package contains link entry" "Install a published Miravo version; packages hold regular files only."
        ;;
      *)
        die "Package contains unsupported entry type '$type'" "Install a published Miravo version; packages hold regular files only."
        ;;
    esac
  done <"$verbose_path"

  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    normalized="$entry"
    while [[ "$normalized" == ./* ]]; do
      normalized="${normalized#./}"
    done
    normalized="${normalized%/}"

    if [[ -z "$normalized" || "$normalized" == "." ]]; then
      continue
    fi

    case "$normalized" in
      /* | ../* | */../* | */.. | ..)
        die "Package contains unsafe path '$entry'" "Install a published Miravo version; packages hold relative paths only."
        ;;
      package | package/"$APP" | package/console-dist | package/console-dist/* | package/nodesets | package/nodesets/* | package/native | package/native/* | \
        package/package.json | package/README.md | package/LICENSE | package/NOTICE | \
        package/THIRD_PARTY_NOTICES.md | package/THIRD_PARTY_LICENSES.txt | package/licenses | package/licenses/*)
        ;;
      *)
        die "Package contains unexpected path '$entry'" "Install a published Miravo version from $VERSIONS_URL."
        ;;
    esac
  done <"$list_path"
}

reject_extracted_symlinks() {
  local root=$1
  local symlink=""
  symlink="$(find "$root" -type l -print -quit)"
  if [[ -n "$symlink" ]]; then
    die "Package contains symlink '$symlink'" "Install a published Miravo version; packages hold regular files only."
  fi
}

install_from_binary() {
  local source_dir
  if [[ ! -x "$binary_path" ]]; then
    die "Binary at $binary_path is not executable" "Run chmod +x $binary_path, then rerun."
  fi

  print_message info ""
  print_message info "${MUTED}Installing ${NC}$APP ${MUTED}from: ${NC}$binary_path"
  source_dir="$(cd "$(dirname "$binary_path")" && pwd)"
  install_payload "$binary_path" "$source_dir/console-dist" "$source_dir/nodesets" "Local binary install" "true"
}

download_file() {
  local url=$1
  local path=$2
  local label=$3
  if [[ -t 2 ]]; then
    curl -# -fL --retry 3 -o "$path" "$url" && return 0
  else
    curl -fsSL --retry 3 -o "$path" "$url" && return 0
  fi
  die "Failed to download $label" "Check your network and rerun; see $VERSIONS_URL for published versions."
}

sha512_hex() {
  local file=$1
  if command -v sha512sum >/dev/null 2>&1; then
    sha512sum "$file" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 512 "$file" | cut -d' ' -f1
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha512 -r "$file" | cut -d' ' -f1
  else
    die "sha512sum, shasum or openssl required to verify the download" "Install coreutils (sha512sum) or perl (shasum), then rerun."
  fi
}

# npm integrity is "sha512-<base64 digest>"; compare it as hex.
verify_integrity() {
  local archive_path=$1
  local label=$2
  local integrity=$3
  local expected actual

  expected="$(printf "%s" "${integrity#sha512-}" | base64 -d 2>/dev/null | od -An -v -tx1 | tr -d ' \n')"
  if [[ -z "$expected" ]]; then
    die "Could not read the checksum for $label" "Rerun the installer; if it persists, report it at https://github.com/$REPO/issues."
  fi
  actual="$(sha512_hex "$archive_path")"
  if [[ "$actual" != "$expected" ]]; then
    die "Checksum mismatch for $label" "The download is corrupt or was tampered with; nothing was installed. Rerun the installer; if it persists, report it at https://github.com/$REPO/issues."
  fi
}

require_musl_runtime() {
  local lib dir found
  for lib in libstdc++.so.6 libgcc_s.so.1; do
    found=""
    for dir in /lib /usr/lib /usr/local/lib; do
      [[ -e "$dir/$lib" ]] && found=1 && break
    done
    [[ -n "$found" ]] || die "Miravo on musl Linux needs $lib" "Install it, then rerun: apk add libstdc++ libgcc"
  done
}

download_and_install() {
  local platform_package label manifest tarball_url integrity archive_path
  platform_package="@litmusio/miravo-cli-$target"
  label="$platform_package@$specific_version"

  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/miravo-install.XXXXXX")"
  archive_path="$WORK_DIR/package.tgz"

  print_message info ""
  print_message info "${MUTED}Installing ${NC}$APP ${MUTED}version: ${NC}$specific_version"
  print_message info "${MUTED}Platform: ${NC}$target"

  manifest="$(curl -fsSL --retry 3 "$REGISTRY/$platform_package/$specific_version")" ||
    die "Miravo $specific_version is not published for $target" "See $VERSIONS_URL for published versions."
  tarball_url="$(json_field "$manifest" tarball)"
  integrity="$(json_field "$manifest" integrity)"
  if [[ -z "$tarball_url" || "$integrity" != sha512-* ]]; then
    die "The registry gave no tarball or sha512 checksum for $label" "Rerun the installer; if it persists, report it at https://github.com/$REPO/issues."
  fi

  require_command base64 "Install coreutils (base64), then rerun."
  require_command od "Install coreutils (od), then rerun."
  download_file "$tarball_url" "$archive_path" "$label"
  verify_integrity "$archive_path" "$label" "$integrity"
  validate_archive_contents "$archive_path" "$label"
  tar -xzf "$archive_path" -C "$WORK_DIR" || die "Failed to extract $label" "Install tar, then rerun."
  reject_extracted_symlinks "$WORK_DIR/package"

  local licenses_dir="$WORK_DIR/package-licenses" licence_file
  mkdir -p "$licenses_dir"
  for licence_file in LICENSE NOTICE THIRD_PARTY_NOTICES.md THIRD_PARTY_LICENSES.txt licenses; do
    if [[ -e "$WORK_DIR/package/$licence_file" ]]; then
      cp -R "$WORK_DIR/package/$licence_file" "$licenses_dir/$licence_file" || die "Failed to stage $licence_file" "Check free space in ${TMPDIR:-/tmp}."
    fi
  done

  install_payload "$WORK_DIR/package/$APP" "$WORK_DIR/package/console-dist" "$WORK_DIR/package/nodesets" "Package $label" "false" "$licenses_dir"
}

add_to_path() {
  local config_file=$1
  local command=$2

  if grep -Fxq "$command" "$config_file"; then
    path_status="already present in $config_file"
  elif [[ -w "$config_file" ]]; then
    {
      printf "\n# miravo\n"
      printf "%s\n" "$command"
    } >>"$config_file"
    path_status="added to $config_file"
  else
    path_status="manual update required"
    print_message warning "Manually add Miravo to PATH in $config_file:"
    print_message info "  $command"
  fi
}

update_path() {
  local xdg_config_home current_shell config_file command quoted_install_dir create_file raw_os
  local -a config_files
  if [[ "$no_modify_path" == "true" ]]; then
    path_status="not modified"
    return 0
  fi

  if path_contains_install_dir; then
    path_status="already in PATH"
    return 0
  fi

  xdg_config_home="${XDG_CONFIG_HOME:-$INSTALL_HOME/.config}"
  current_shell="$(basename "${SHELL:-bash}")"
  quoted_install_dir="$(shell_quote "$INSTALL_DIR")"
  case "$current_shell" in
    zsh)
      config_files=(
        "${ZDOTDIR:-$INSTALL_HOME}/.zshrc"
        "${ZDOTDIR:-$INSTALL_HOME}/.zshenv"
        "$xdg_config_home/zsh/.zshrc"
        "$xdg_config_home/zsh/.zshenv"
      )
      command="export PATH=$quoted_install_dir:\"\$PATH\""
      create_file="${ZDOTDIR:-$INSTALL_HOME}/.zshrc"
      ;;
    bash)
      config_files=(
        "$INSTALL_HOME/.bash_profile"
        "$INSTALL_HOME/.bashrc"
        "$INSTALL_HOME/.profile"
        "$xdg_config_home/bash/.bash_profile"
        "$xdg_config_home/bash/.bashrc"
      )
      command="export PATH=$quoted_install_dir:\"\$PATH\""
      raw_os="${_MIRAVO_INSTALL_OS:-$(uname -s)}"
      case "$raw_os" in
        Darwin | darwin) create_file="$INSTALL_HOME/.bash_profile" ;;
        *) create_file="$INSTALL_HOME/.bashrc" ;;
      esac
      ;;
    fish)
      config_files=("$xdg_config_home/fish/config.fish")
      command="fish_add_path $(fish_quote "$INSTALL_DIR")"
      create_file="$xdg_config_home/fish/config.fish"
      ;;
    *)
      path_status="manual update required"
      print_message warning "Shell '$current_shell' is not supported for automatic PATH updates. Add Miravo to PATH manually:"
      print_message info "  export PATH=$quoted_install_dir:\"\$PATH\""
      return 0
      ;;
  esac

  config_file=""
  for file in "${config_files[@]}"; do
    if [[ -f "$file" ]]; then
      config_file="$file"
      break
    fi
  done

  if [[ -z "$config_file" ]]; then
    if mkdir -p "$(dirname "$create_file")" && : >"$create_file"; then
      config_file="$create_file"
    else
      path_status="manual update required"
      print_message warning "Could not create $create_file. Add Miravo to PATH manually:"
      print_message info "  $command"
      return 0
    fi
  fi

  add_to_path "$config_file" "$command"
}

update_github_path() {
  if [[ "$no_modify_path" != "true" && "${GITHUB_ACTIONS:-}" == "true" ]]; then
    if [[ -z "${GITHUB_PATH:-}" ]]; then
      die "GITHUB_PATH is not set" "GitHub Actions should provide GITHUB_PATH."
    fi
    printf "%s\n" "$INSTALL_DIR" >>"$GITHUB_PATH"
    print_message info "${MUTED}Added ${NC}$INSTALL_DIR ${MUTED}to \$GITHUB_PATH${NC}"
  fi
}

maybe_install_skill() {
  local answer="" choice="${MIRAVO_INSTALL_SKILL:-}"
  local prompt="Install the Miravo skill for Claude Code / Codex? [Y/n] "

  if [[ -z "$choice" ]]; then
    # `curl | bash` consumes stdin, so prompt through the terminal when one exists.
    if [[ -t 0 ]]; then
      read -r -p "$prompt" answer || return 0
    elif { : </dev/tty; } 2>/dev/null; then
      read -r -p "$prompt" answer </dev/tty 2>/dev/tty || return 0
    else
      return 0
    fi
    case "$answer" in
      "" | [Yy] | [Yy][Ee][Ss]) choice=1 ;;
      *) choice=0 ;;
    esac
  fi

  if [[ "$choice" == "1" ]]; then
    # Never --force here: a folder or link the user put at the Claude Code
    # path must surface instead of being replaced.
    "$INSTALL_DIR/$APP" skill install ||
      print_message warning "Skill not installed: a folder or link is in the way at ~/.claude/skills/miravo, or the install failed. Run miravo skill install to see why; back up that folder before adding --force."
  fi
}

prepare_install_dir

if [[ -n "$binary_path" ]]; then
  specific_version="local"
  install_from_binary
else
  if [[ -z "$requested_version" ]]; then
    require_command curl "Install curl, then rerun."
    require_command tar "Install tar, then rerun."
    target="$(resolve_platform)"
    specific_version="$(fetch_latest_version)"
    check_existing_version
  else
    specific_version="$(normalize_version "$requested_version")"
    check_existing_version
    require_command curl "Install curl, then rerun."
    require_command tar "Install tar, then rerun."
    target="$(resolve_platform)"
  fi

  [[ "$target" != *-musl || -n "${_MIRAVO_INSTALL_LIBC:-}" ]] || require_musl_runtime
  download_and_install
fi

update_path
update_github_path
maybe_install_skill

print_message info ""
print_message info "${MUTED}Miravo installed${NC}"
print_message info "${MUTED}Version: ${NC}$specific_version"
print_message info "${MUTED}Path: ${NC}$INSTALL_DIR/$APP"
print_message info "${MUTED}PATH: ${NC}$path_status"
print_message info ""
if [[ "$path_status" == "already in PATH" ]]; then
  print_message info "Run: miravo start -t smart-factory"
else
  print_message info "Run: $(shell_quote "$INSTALL_DIR/$APP") start -t smart-factory"
fi
}

main "$@"
