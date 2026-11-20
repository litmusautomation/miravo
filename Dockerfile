# syntax=docker/dockerfile:1

# Where the runtime image takes the binary and its files from:
#   source    compile them here (default; plain `docker build .`)
#   prebuilt  copy the release build from ./prebuilt, an unpacked
#             miravo-<version>-linux-<arch>-musl release archive (used by release.yml)
ARG MIRAVO_PAYLOAD=source

# ─── Build standalone binary and S7 library on TARGETARCH ─────────
# Pinned for reproducibility; bump deliberately.
FROM oven/bun:1.4.3-alpine AS build
RUN apk add --no-cache g++ tar
ARG TARGETARCH
ARG MIRAVO_MINIFY=true
WORKDIR /app

COPY package.json bun.lock tsconfig.json ./
COPY packages/cli-launcher/package.json packages/cli-launcher/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/console/package.json packages/console/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/content/package.json packages/content/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/protocols/mqtt/package.json packages/protocols/mqtt/package.json
COPY packages/protocols/opcua/package.json packages/protocols/opcua/package.json
COPY packages/protocols/modbus/package.json packages/protocols/modbus/package.json
COPY packages/protocols/sparkplug/package.json packages/protocols/sparkplug/package.json
COPY packages/protocols/s7/package.json packages/protocols/s7/package.json

RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

COPY scripts/build-standalone.ts ./scripts/build-standalone.ts
COPY scripts/build-s7-native.ts ./scripts/build-s7-native.ts
COPY scripts/elf-native-artifact.ts ./scripts/elf-native-artifact.ts
COPY scripts/build-notices.ts scripts/check-notices.ts ./scripts/
COPY THIRD_PARTY_NOTICES.md ./
COPY licenses/overrides ./licenses/overrides
COPY packages/cli ./packages/cli
COPY packages/console ./packages/console
COPY packages/core ./packages/core
COPY packages/shared ./packages/shared
COPY packages/content ./packages/content
COPY packages/protocols ./packages/protocols
COPY docs/api ./docs/api
COPY skills ./skills

RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) BUN_TARGET="linux-x64-musl" ;; \
      arm64) BUN_TARGET="linux-arm64-musl" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    minify_flag=""; \
    if [ "${MIRAVO_MINIFY}" = "true" ]; then minify_flag="--minify"; fi; \
    bun run scripts/build-standalone.ts --target "${BUN_TARGET}" ${minify_flag}; \
    nodeset="$(find node_modules -path '*/node-opcua-nodesets/nodesets/Opc.Ua.NodeSet2.xml' -type f | sort | head -n 1)"; \
    test -n "$nodeset"; \
    mkdir -p /out/nodesets; \
    cp "dist/${BUN_TARGET}/miravo" /out/miravo; \
    cp -R "dist/${BUN_TARGET}/native" /out/native; \
    cp -R packages/console/dist /out/console-dist; \
    cp "$nodeset" /out/nodesets/Opc.Ua.NodeSet2.xml; \
    bun run scripts/build-notices.ts --out /out/notices

# ─── Payload: the files the runtime image ships, under /out ──────
FROM build AS payload-source

FROM scratch AS payload-prebuilt
COPY prebuilt/miravo /out/miravo
COPY prebuilt/native /out/native
COPY prebuilt/console-dist /out/console-dist
COPY prebuilt/nodesets/Opc.Ua.NodeSet2.xml /out/nodesets/Opc.Ua.NodeSet2.xml
COPY prebuilt/THIRD_PARTY_NOTICES.md prebuilt/THIRD_PARTY_LICENSES.txt /out/notices/

FROM payload-${MIRAVO_PAYLOAD} AS payload

# ─── Target-arch musl runtime libs ───────────────────────────────
# FROM defaults to TARGETPLATFORM, so libs match the runtime arch.
# oven/bun:alpine already ships the libs bun was linked against — reuse them.
FROM oven/bun:1.4.3-alpine AS target-libs
RUN set -eux; \
    mkdir -p /out/lib /out/usr-lib /out/etc-ssl-certs; \
    loader="$(find /lib -maxdepth 1 -name 'ld-musl-*.so.1' -type f | head -n 1)"; \
    test -n "$loader"; \
    cp -L "$loader" "/out/lib/$(basename "$loader")"; \
    cp -L /usr/lib/libstdc++.so.6 /out/usr-lib/libstdc++.so.6; \
    cp -L /usr/lib/libgcc_s.so.1 /out/usr-lib/libgcc_s.so.1; \
    cp -L /etc/ssl/certs/ca-certificates.crt /out/etc-ssl-certs/ca-certificates.crt

# ─── Runtime ──────────────────────────────────────────────────────
FROM busybox:1.37-musl AS runtime
WORKDIR /app

LABEL org.opencontainers.image.title="Miravo" \
      org.opencontainers.image.description="Open-source factory simulator. Describe a plant and your agent builds it: machines that wear and fail on demand, live over OPC UA, Modbus TCP, S7, MQTT and Sparkplug B." \
      org.opencontainers.image.url="https://github.com/litmusautomation/miravo" \
      org.opencontainers.image.source="https://github.com/litmusautomation/miravo" \
      org.opencontainers.image.licenses="Apache-2.0 AND LGPL-3.0-or-later"

RUN mkdir -p /data/miravo/templates /data/miravo/integrations /data/miravo/state \
  && chown -R 10001:10001 /data/miravo

COPY --from=target-libs --link /out/lib/ /lib/
COPY --from=target-libs --link /out/usr-lib/ /usr/lib/
COPY --from=target-libs --link /out/etc-ssl-certs/ /etc/ssl/certs/
COPY --from=payload --link --chown=10001:10001 /out/miravo /usr/local/bin/miravo
COPY --from=payload --link --chown=10001:10001 /out/console-dist /usr/local/bin/console-dist
COPY --from=payload --link --chown=10001:10001 /out/nodesets /usr/local/bin/nodesets
COPY --from=payload --link --chown=10001:10001 /out/native /usr/local/bin/native
COPY --link LICENSE NOTICE /usr/share/doc/miravo/
COPY --from=payload --link /out/notices/ /usr/share/doc/miravo/
COPY --link licenses/ /usr/share/doc/miravo/licenses/

ENV MIRAVO_ADMIN_HOST=0.0.0.0 \
    MIRAVO_MQTT_HOST=0.0.0.0 \
    MIRAVO_SPARKPLUG_HOST=0.0.0.0 \
    MIRAVO_OPCUA_HOST=0.0.0.0 \
    MIRAVO_MODBUS_HOST=0.0.0.0 \
    MIRAVO_S7_HOST=0.0.0.0 \
    MIRAVO_ADMIN_PORT=8080 \
    MIRAVO_HOME=/data/miravo \
    XDG_CONFIG_HOME=/tmp/opcua-config \
    GLOBAL_MUTEX_PROVIDER=native \
    MIRAVO_NO_UPDATE_CHECK=1
# Set MIRAVO_ADMIN_PASSWORD to override the default admin/admin credentials.

USER 10001:10001

EXPOSE 1102 1502 1883 1884 4840 8080

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${MIRAVO_ADMIN_PORT}/api/healthz" > /dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/miravo"]
CMD ["start"]
