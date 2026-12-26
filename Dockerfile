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

FROM deps AS builder
COPY . .
RUN pnpm build && pnpm worker:build

FROM base AS runtime-base
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 openforum \
  && adduser --system --uid 1001 --ingroup openforum openforum \
  && mkdir -p /data/uploads /data/backups \
  && chown -R openforum:openforum /data /app

FROM runtime-base AS web
COPY --from=builder --chown=openforum:openforum /app/.next/standalone ./
COPY --from=builder --chown=openforum:openforum /app/.next/static ./.next/static
COPY --from=builder --chown=openforum:openforum /app/public ./public
USER openforum
EXPOSE 3000
ENV HOSTNAME="0.0.0.0"
ENV PORT="3000"
CMD ["node", "server.js"]

FROM runtime-base AS worker
COPY --from=builder --chown=openforum:openforum /app/node_modules ./node_modules
COPY --from=builder --chown=openforum:openforum /app/dist/worker ./dist/worker
COPY --from=builder --chown=openforum:openforum /app/package.json ./package.json
USER openforum
CMD ["node", "dist/worker/worker/main.js"]
