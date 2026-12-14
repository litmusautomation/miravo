#!/bin/sh
set -eu

MIRAVO_BIN=/usr/local/bin/miravo
TARGET_LABEL=${LE_TARGET_LABEL:-Litmus Edge Demo}
TARGET_HOSTNAME=${LE_TARGET_HOSTNAME:-litmus-edge}
TOKEN_FILE=${LE_TOKEN_FILE:-}

mismatch() {
  echo 'Detroit volume ownership mismatch. Restore matching volumes or use a fresh Compose project (-p NAME).' >&2
  exit 1
}

require_uncommissioned() {
  for path in "$MIRAVO_HOME"/* "$MIRAVO_HOME"/.[!.]* "$MIRAVO_HOME"/..?*; do
    [ ! -L "$path" ] || mismatch
    [ -e "$path" ] || continue
    case "${path##*/}" in
      detroit-owner|detroit-owner.tmp|miravo-id.tmp) [ -f "$path" ] || mismatch ;;
      state|integrations|templates)
        contents=$(ls -A "$path") || mismatch
        if [ -n "$contents" ]; then
          [ "$path" = "$MIRAVO_HOME/templates" ] || mismatch
          [ "$contents" = acme-detroit ] || mismatch
        fi
        ;;
      *) mismatch ;;
    esac
  done
  [ ! -e "${MIRAVO_SERIAL_JOURNAL:-}" ] || mismatch
}

publish() {
  printf '%s\n' "$2" >"$1.tmp"
  mv "$1.tmp" "$1"
}

check_bootstrap() {
  [ ! -L "$bootstrap/detroit-owner" ] && [ ! -L "$TOKEN_FILE" ] || mismatch
  if [ -e "$bootstrap/detroit-owner" ]; then
    # Setup publishes its private claim to the plant UID after validation.
    [ -r "$bootstrap/detroit-owner" ] || return 1
    [ "$(cat "$bootstrap/detroit-owner")" = "$owner" ] || mismatch
    return 0
  fi
  for file in "$TOKEN_FILE" "$bootstrap/detroit-template-v1" "$bootstrap/detroit-key"; do
    [ ! -e "$file" ] || mismatch
  done
  return 1
}

register_target() {
  token=$1
  source_hostname="${LE_SOURCE_HOSTNAME:-$(hostname)}"
  if "$MIRAVO_BIN" le target inspect "$TARGET_LABEL" >/dev/null 2>&1; then
    set -- update "$TARGET_LABEL"
  else
    set -- add --label "$TARGET_LABEL"
  fi
  printf '%s' "$token" | "$MIRAVO_BIN" le target "$@" \
    --hostname "$TARGET_HOSTNAME" \
    --source-hostname "$source_hostname" \
    --api-token-stdin >/dev/null
}

watch_target() {
  last_token=""
  while kill -0 "$$" 2>/dev/null; do
    if check_bootstrap && [ -f "$TOKEN_FILE" ] && [ -f "$bootstrap/detroit-template-v1" ]; then
      line=$(cat "$TOKEN_FILE") || line=""
      case "$line" in
        EDGE_API_TOKEN=?*)
          api_token=${line#EDGE_API_TOKEN=}
          if [ "$api_token" != "$last_token" ] && register_target "$api_token"; then
            last_token=$api_token
          fi
          ;;
      esac
    fi
    sleep 2
  done
}

if [ "$#" -eq 0 ]; then
  echo 'Missing command. Supply the Miravo start command.' >&2
  exit 1
fi
# M01 images silently ignore the release gate and share the same CLI version.
if [ -n "${MIRAVO_ORDER_RELEASE:-}" ] && ! tr '\000' '\n' <"$MIRAVO_BIN" | grep -Fq MIRAVO_ORDER_RELEASE; then
  echo 'Miravo lacks order release support. Rebuild the Detroit image from this checkout.' >&2
  exit 1
fi
mkdir -p "$MIRAVO_HOME"
exec 9<"$MIRAVO_HOME"
if ! flock -n 9; then
  echo 'Cannot lock Detroit plant. Stop the existing plant or use a fresh Compose project (-p NAME).' >&2
  exit 1
fi
owner_file="$MIRAVO_HOME/detroit-owner"
id_file="$MIRAVO_HOME/miravo-id"
mode=appliance
if [ -n "$TOKEN_FILE" ]; then
  mode=bundled
  bootstrap=$(dirname "$TOKEN_FILE")
fi
prefix="${DETROIT_PROJECT:?Missing Compose project}:$mode"
[ ! -L "$owner_file" ] && [ ! -L "$id_file" ] || mismatch
if [ -f "$owner_file" ]; then
  owner=$(cat "$owner_file") || mismatch
  id=${owner##*:}
  [ "$owner" = "$prefix:$id" ] || mismatch
  [ "${#id}" -eq 36 ] || mismatch
  [ "$id" != b61f2973-e31d-4ee3-bdbd-eddef372177b ] || mismatch
  printf '%s\n' "$id" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' || mismatch
else
  require_uncommissioned
  id=$(cat /proc/sys/kernel/random/uuid)
  owner="$prefix:$id"
  publish "$owner_file" "$owner"
fi
if [ -f "$id_file" ]; then
  [ "$(cat "$id_file")" = "$id" ] || mismatch
else
  require_uncommissioned
  publish "$id_file" "$id"
fi

if [ -n "$TOKEN_FILE" ]; then
  check_bootstrap || :
fi
if [ "$1" = "$MIRAVO_BIN" ] && [ "${2:-}" = -q ] && [ "${3:-}" = start ]; then
  # Only the locked Compose startup may clear a stale pointer from another PID namespace.
  rm -f "$MIRAVO_HOME/detached.json"
fi
if [ -n "${EDGE_API_TOKEN:-}" ]; then
  register_target "$EDGE_API_TOKEN"
elif [ -n "$TOKEN_FILE" ]; then
  watch_target 9<&- &
fi
exec "$@"
