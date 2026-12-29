# syntax=docker/dockerfile:1.7

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@10.7.1 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM deps AS builder
COPY . .
RUN pnpm build && pnpm worker:build && pnpm updater:build

FROM base AS runtime-base
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 openforum \
  && adduser --system --uid 1001 --ingroup openforum openforum \
  && mkdir -p /data/uploads /data/backups \
  && chown -R openforum:openforum /data /app

FROM runtime-base AS web
# 安装非拉丁字体包以支持 satori 在 Alpine 容器内渲染中文 OG 分享图
# 精确路径：/usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf（已在 alpine:3.21 与 node:24-alpine 实测核验）
RUN apk add --no-cache font-droid-nonlatin
COPY --from=builder --chown=openforum:openforum /app/.next/standalone ./
COPY --from=builder --chown=openforum:openforum /app/.next/static ./.next/static
COPY --from=builder --chown=openforum:openforum /app/public ./public
COPY --from=builder --chown=openforum:openforum /app/mail ./mail
COPY --from=builder --chown=openforum:openforum /app/legal ./legal
USER openforum
EXPOSE 3000
ENV HOSTNAME="0.0.0.0"
ENV PORT="3000"
ENV UPLOAD_DIR="/data/uploads"
ENV BACKUP_DIR="/data/backups"
CMD ["node", "server.js"]

FROM runtime-base AS worker
COPY --from=prod-deps --chown=openforum:openforum /app/node_modules ./node_modules
COPY --from=builder --chown=openforum:openforum /app/dist/worker ./dist/worker
COPY --from=builder --chown=openforum:openforum /app/contracts/settings.json ./contracts/settings.json
COPY --from=builder --chown=openforum:openforum /app/mail ./mail
COPY --from=builder --chown=openforum:openforum /app/legal ./legal
COPY --from=builder --chown=openforum:openforum /app/assets ./assets
COPY --from=builder --chown=openforum:openforum /app/public ./public
COPY --from=builder --chown=openforum:openforum /app/package.json ./package.json
USER openforum
CMD ["node", "dist/worker/src/worker/main.js"]

FROM runtime-base AS updater
COPY --from=prod-deps --chown=openforum:openforum /app/node_modules ./node_modules
COPY --from=builder --chown=openforum:openforum /app/dist/updater ./dist/updater
COPY --from=builder --chown=openforum:openforum /app/drizzle ./drizzle
COPY --from=builder --chown=openforum:openforum /app/ops/db ./ops/db
COPY --from=builder --chown=openforum:openforum /app/package.json ./package.json
USER openforum
EXPOSE 9100
ENV UPDATER_HOST="0.0.0.0"
ENV UPDATER_PORT="9100"
CMD ["node", "dist/updater/updater/server.js"]
