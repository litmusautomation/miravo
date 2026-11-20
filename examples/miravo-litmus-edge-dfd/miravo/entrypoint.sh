#!/bin/sh

set -eu

MIRAVO_BIN=/usr/local/bin/miravo
TARGET_LABEL=${LE_TARGET_LABEL:-Litmus Edge Demo}
TARGET_HOSTNAME=${LE_TARGET_HOSTNAME:-litmus-edge}
TOKEN_FILE=${LE_TOKEN_FILE:-/run/le-api-key.env}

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

# Pin the instance id the bundled le-template.json stamps on this site's resources, so this
# Miravo owns (and can clean up) what le-setup restores on Litmus Edge.
if [ -n "${MIRAVO_ID:-}" ] && [ ! -f "${MIRAVO_HOME}/miravo-id" ]; then
  mkdir -p "${MIRAVO_HOME}"
  printf '%s\n' "${MIRAVO_ID}" >"${MIRAVO_HOME}/miravo-id"
fi

rm -f "${MIRAVO_HOME}/detached.json"

if [ -n "${EDGE_API_TOKEN:-}" ]; then
  register_target
else
  watch_target &
fi

exec "${MIRAVO_BIN}" "$@"
