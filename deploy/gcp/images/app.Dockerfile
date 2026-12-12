# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
RUN --mount=type=bind,target=/src set -eu; \
    mkdir /release && cd /release && \
    cp -R /src/package*.json /src/public /src/server /src/web /src/scripts /src/cli /src/deploy . && \
    npm ci --no-audit --no-fund && npm run build && mkdir room && \
    node_modules/.bin/esbuild deploy/gcp/runtime/live-worker.mjs --bundle --platform=browser --format=esm --external:cloudflare:workers --outfile=room/live.mjs && \
    cp deploy/gcp/runtime/wrangler.json room/wrangler.json && \
    npm prune --omit=dev --ignore-scripts && npm ci --prefix deploy/gcp/runtime --omit=dev --no-audit --no-fund && \
    rm -rf web scripts dist/worker.mjs /root/.npm && chmod -R a+rX /release

FROM node:22-bookworm-slim
WORKDIR /app
# Upstream compressed Linux x86-64 binary for celld v0.6.3.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates chromium curl && \
    curl -fsSL https://github.com/denoland/celld/releases/download/v0.6.3/celld-x86_64-unknown-linux-gnu.gz -o /tmp/celld.gz && \
    echo '5084a083472cf036551a7eac63fa24d22bb9a56323c517f63205724c12783047  /tmp/celld.gz' | sha256sum -c - && \
    gzip -dc /tmp/celld.gz > /usr/local/bin/celld && chmod 0755 /usr/local/bin/celld && rm /tmp/celld.gz && rm -rf /var/lib/apt/lists/*
COPY --from=build /release/ ./
USER node
CMD ["node","deploy/gcp/runtime/start-app.mjs"]
