FROM oven/bun:1.4.3-alpine

WORKDIR /app

COPY --chown=bun:bun \
     setup.ts http.ts retry.ts identity.ts ownership.ts observations.ts \
     le-readiness.ts le-bootstrap.ts le-template.ts \
     ./

# No build step — Bun runs TypeScript directly.
# Sensitive values (LE_ADMIN_PASSWORD) must be provided at runtime via
# docker-compose environment or --env-file — not baked into the image.

ENV LE_HOST=litmus-edge
ENV LE_PORT=443
ENV LE_TEMPLATE_PATH=/data/le-template.json

RUN apk upgrade --no-cache

# Initialize the shared bootstrap volume with a directory writable by bun.
RUN install -d -o bun -g bun /data
USER bun

ENTRYPOINT ["bun", "run", "setup.ts"]
