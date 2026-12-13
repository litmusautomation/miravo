#!/bin/sh

set -eu

MIRAVO_BIN=/usr/local/bin/miravo
TARGET_LABEL=${LE_TARGET_LABEL:-Litmus Edge Demo}
TARGET_HOSTNAME=${LE_TARGET_HOSTNAME:-litmus-edge}
TOKEN_FILE=${LE_TOKEN_FILE:-}

resolve_api_token() {
  if [ -n "${EDGE_API_TOKEN:-}" ]; then
    printf '%s' "${EDGE_API_TOKEN}"
    return 0
  fi

  if [ ! -f "${TOKEN_FILE}" ]; then
    return 1
  fi

  token_line="$(grep '^EDGE_API_TOKEN=.' "${TOKEN_FILE}" | head -n 1 || true)"
  if [ -z "${token_line}" ]; then
    return 1
  fi

  printf '%s' "${token_line#EDGE_API_TOKEN=}"
}

register_target() {
  api_token="$(resolve_api_token)" || return 1
  source_hostname="${LE_SOURCE_HOSTNAME:-$(hostname)}"

  if "${MIRAVO_BIN}" le target inspect "${TARGET_LABEL}" >/dev/null 2>&1; then
    printf '%s' "${api_token}" | "${MIRAVO_BIN}" le target update "${TARGET_LABEL}" \
      --hostname "${TARGET_HOSTNAME}" \
      --source-hostname "${source_hostname}" \
      --api-token-stdin >/dev/null
    return 0
  fi

  printf '%s' "${api_token}" | "${MIRAVO_BIN}" le target add \
    --label "${TARGET_LABEL}" \
    --hostname "${TARGET_HOSTNAME}" \
    --source-hostname "${source_hostname}" \
    --api-token-stdin >/dev/null
}

watch_target() {
  last_token=""

  while :; do
    api_token="$(resolve_api_token)" || {
      sleep 2
      continue
    }

    if [ "${api_token}" != "${last_token}" ] && register_target; then
      last_token="${api_token}"
    fi

    sleep 2
  done
}

mkdir -p "${MIRAVO_HOME}"
owner_file="${MIRAVO_HOME}/detroit-owner"
id_file="${MIRAVO_HOME}/miravo-id"
mode=appliance
if [ -n "${TOKEN_FILE}" ]; then
  mode=bundled
fi
owner="${DETROIT_PROJECT:?Missing Compose project}:${mode}"
if [ -f "${owner_file}" ] || [ -f "${id_file}" ]; then
  if ! id=$(cat "${id_file}") || [ "${#id}" -ne 36 ] || ! printf '%s\n' "$id" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' ||
    [ "$(cat "${owner_file}")" != "${owner}:${id}" ]; then
    echo 'Detroit volume ownership mismatch. Use a fresh Compose project (-p NAME).' >&2
    exit 1
  fi
else
  id=$(cat /proc/sys/kernel/random/uuid)
  printf '%s\n' "${owner}:${id}" >"${owner_file}"
  printf '%s\n' "${id}" >"${id_file}"
fi

rm -f "${MIRAVO_HOME}/detached.json"

if [ -n "${EDGE_API_TOKEN:-}" ]; then
  register_target
elif [ -n "${TOKEN_FILE}" ]; then
  watch_target &
fi

exec "$@"
