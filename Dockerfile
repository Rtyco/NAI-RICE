# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json index.html vite.renderer.config.ts vite.server.config.ts ./
COPY build/icon.png ./build/icon.png
COPY scripts/appIcons.ts ./scripts/appIcons.ts
COPY public ./public
COPY src ./src
COPY electron ./electron

RUN npx vite build --config vite.renderer.config.ts && npm run build:server

FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
# Electron and dev tools are excluded; only runtime deps (sharp, fflate, zod) stay in the image.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

# Copilot SDK 네이티브 런타임은 OS CA 저장소와 시스템 OpenSSL(libssl3)을 함께 요구한다.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates libssl3 \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NAI_RICE_HOST=127.0.0.1 \
    NAI_RICE_PORT=38471 \
    NAI_RICE_WORKSPACE_DIR=/data/workspace \
    NAI_RICE_STATE_DIR=/data/state \
    NAI_RICE_RENDERER_DIR=/app/dist-renderer

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist-renderer ./dist-renderer
COPY --from=builder /app/dist-server ./dist-server
COPY package.json ./

RUN mkdir -p /data/workspace /data/state && chown -R node:node /app /data

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:38471/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist-server/index.cjs"]
