# Build context = root del repo (workspace pnpm). Vedi docker-compose.yml.
FROM node:22-alpine AS base
ENV CI=true DOTENV_CONFIG_QUIET=true
RUN corepack enable
WORKDIR /app

# --- build: install completo + typecheck di shared e server ---
FROM base AS build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
RUN pnpm install --frozen-lockfile --filter @cecampo/server...
COPY packages/shared packages/shared
COPY server server
RUN pnpm --filter @cecampo/shared typecheck && pnpm --filter @cecampo/server build

# --- prod deps ---
FROM base AS prod-deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
RUN pnpm install --frozen-lockfile --prod --filter @cecampo/server...

# --- runtime ---
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps /app/server/node_modules ./server/node_modules
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared packages/shared
COPY --from=build /app/server server
# Foto dei campi: il volume nuovo eredita proprietario e permessi di questa cartella.
RUN mkdir -p /app/data/uploads && chown node:node /app/data/uploads
USER node
WORKDIR /app/server
EXPOSE 3000
# Le migrazioni girano all'avvio (src/index.ts), poi parte il server.
# L'immagine esegue i sorgenti con tsx (nessun pnpm): anche src/db/reset.ts e src/scripts/*
# si lanciano da qui, es. `docker compose exec api npx tsx src/db/reset.ts --confirm cecampo`.
CMD ["node_modules/.bin/tsx", "src/index.ts"]
