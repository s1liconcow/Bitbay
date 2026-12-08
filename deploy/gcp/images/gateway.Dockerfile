FROM node:22-bookworm-slim
WORKDIR /app
COPY --chmod=0444 deploy/gcp/runtime/gateway.mjs deploy/gcp/runtime/start-gateway.mjs ./
USER node
CMD ["node","start-gateway.mjs"]
