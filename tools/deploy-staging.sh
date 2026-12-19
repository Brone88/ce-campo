#!/bin/sh
# Deploy dello staging (docs/04-architettura-ambienti.md, sezione staging).
#   BE: build arm64 sul PC (il NAS ha 2 GB di RAM) -> docker save | ssh nas docker load -> compose up sul NAS.
#   FE: build con VITE_API_BASE_URL=https://api.brugno.it -> Cloudflare Pages (progetto ce-campo-web).
# Prerequisiti: host `nas` in ~/.ssh/config, server/.env.staging, CLOUDFLARE_API_TOKEN in .env.tools.
# Uso: tools/deploy-staging.sh [be|fe|all]   (default all)
set -eu
cd "$(dirname "$0")/.."

WHAT=${1:-all}
R=/share/CACHEDEV1_DATA/ce-campo-staging
D=/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker
NAS_ENV="export DOCKER_CONFIG=$R/.docker;"
COMPOSE="$D compose -p ce-campo-staging -f docker-compose.yml -f docker-compose.staging.yml --env-file server/.env --profile spid --profile spid-test --profile tunnel"
CF_ACCOUNT=e1d4f3a7c761e4b828ece8b9f07fa613

if [ "$WHAT" = be ] || [ "$WHAT" = all ]; then
  echo "== build arm64 (api, spid-express-app)"
  COMPOSE_BAKE=false DOCKER_DEFAULT_PLATFORM=linux/arm64 \
    docker compose -p ce-campo-staging -f docker-compose.yml --env-file server/.env.staging --profile spid \
    build api spid-express-app
  echo "== trasferimento immagini"
  # Via Cloudflare Access la connessione puo' cadere su trasferimenti lunghi: keepalive, un'immagine per volta, 3 tentativi.
  for img in ce-campo-staging-api:latest ce-campo-staging-spid-express-app:latest; do
    n=0
    until docker save "$img" | gzip -1 | ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=8 nas "$D load"; do
      n=$((n + 1)); [ "$n" -ge 3 ] && { echo "trasferimento di $img fallito"; exit 1; }; echo "nuovo tentativo ($n) per $img"; sleep 5
    done
  done
  echo "== file di deploy"
  ssh nas "mkdir -p $R/server $R/spid-adapter/spid-testenv $R/.docker && chmod 700 $R/server"
  scp -q docker-compose.yml docker-compose.staging.yml "nas:$R/"
  scp -q server/.env.staging "nas:$R/server/.env"
  scp -q spid-adapter/spid-testenv/config.yaml spid-adapter/spid-testenv/users.json "nas:$R/spid-adapter/spid-testenv/"
  ssh nas "chmod 600 $R/server/.env"
  # spid-testenv2 (cecampo/spid-testenv2:1.1.0) si costruisce una volta sola sul NAS: vedi docs/04.
  echo "== avvio"
  ssh nas "$NAS_ENV cd $R && $COMPOSE up -d --no-build && $D image prune -f >/dev/null"
  # L'api fa le migrazioni prima di ascoltare: fino ad allora Cloudflare risponde 502/530.
  i=0
  until curl -fsS -o /dev/null https://api.brugno.it/healthz; do
    i=$((i + 1)); [ "$i" -ge 30 ] && { echo "healthz KO dopo 90 s"; exit 1; }; sleep 3
  done
  echo "healthz ok"
fi

if [ "$WHAT" = fe ] || [ "$WHAT" = all ]; then
  echo "== build web"
  (cd web && VITE_API_BASE_URL=https://api.brugno.it npx vite build)
  echo "== Cloudflare Pages"
  CLOUDFLARE_API_TOKEN=$(grep -E '^CLOUDFLARE_API_TOKEN=' .env.tools | cut -d= -f2- | tr -d '\r"'"'"' ') \
  CLOUDFLARE_ACCOUNT_ID=$CF_ACCOUNT \
    npx --yes wrangler@4.45.0 pages deploy web/dist --project-name ce-campo-web --branch main --commit-dirty=true
fi
