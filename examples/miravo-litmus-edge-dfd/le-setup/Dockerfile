FROM oven/bun:1.4.3-alpine

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

COPY --chown=bun:bun \
     wire.ts wire-routes.ts wire-client.ts \
     setup.ts http.ts retry.ts identity.ts history.ts ownership.ts observations.ts device-activation.ts \
     le-readiness.ts le-bootstrap.ts le-template.ts \
     ./

# Sensitive values (LE_ADMIN_PASSWORD) must be provided at runtime via
# docker-compose environment or --env-file — not baked into the image.

ENV LE_HOST=litmus-edge
ENV LE_PORT=443
ENV LE_TEMPLATE_PATH=/data/le-template.json

RUN apk upgrade --no-cache && apk add --no-cache 'cmd:flock'

# Initialize the shared bootstrap volume with a directory writable by bun.
RUN install -d -o bun -g bun /data
USER bun

ENTRYPOINT ["bun", "run", "setup.ts"]
