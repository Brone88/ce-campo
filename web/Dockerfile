# Contesto di build: la radice del repo (docker-compose: context ".", dockerfile web/Dockerfile).
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
# Prima solo i manifest, così il layer delle dipendenze si riusa.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY web/package.json web/package.json
COPY server/package.json server/package.json
RUN pnpm install --frozen-lockfile --filter @cecampo/web...
COPY packages/shared packages/shared
COPY web web
ARG VITE_API_BASE_URL=""
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN pnpm --filter @cecampo/web build

FROM caddy:2-alpine
COPY web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/web/dist /srv
