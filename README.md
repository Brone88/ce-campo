# C'è Campo

PWA React e backend Node/Postgres in Docker. Le specifiche sono in [`docs/`](docs/README.md): si parte da `00-decisioni.md`. Ambienti, variabili, Cloudflare e webhook sono in [`docs/04-architettura-ambienti.md`](docs/04-architettura-ambienti.md).

Il codice è lo stesso in dev, staging e produzione; cambia solo `APP_MODE` e la configurazione. Non ci sono utenti, dati o provider finti: anche in locale servono le chiavi vere.

## Dev (locale)

```bash
corepack pnpm install
cp server/.env.example server/.env      # compila le variabili obbligatorie, con APP_MODE=dev
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres api   # api :3000, tsx watch
corepack pnpm --filter @cecampo/web dev                                             # PWA :5173
```

Senza `APP_MODE` e senza le variabili obbligatorie l'api non parte, e il messaggio le nomina. L'elenco è nella sezione 4 di `docs/04-architettura-ambienti.md`.

Il database parte vuoto e il listino prezzi si carica da solo all'avvio. Il primo accesso è l'admin (`ADMIN_EMAIL`, `ADMIN_PASSWORD` e il codice TOTP di `ADMIN_TOTP_SECRET`), che registra le strutture dal wizard.

Dopo una modifica a `server/.env` il container va ricreato, perché `restart` non rilegge `env_file`: `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --force-recreate api`.

## Staging e produzione

Il FE sta su Cloudflare Pages (`app.<dominio>`), l'API dietro un tunnel Cloudflare (`api.<dominio>`):

```bash
docker compose --env-file server/.env --profile tunnel up -d --build   # aggiungere --profile spid per SPID testenv
```

Gli esempi di configurazione sono `server/.env.staging.example` e `server/.env.production.example`. Setup di Cloudflare, webhook da registrare, reset del database e checklist prima dell'incontro col gestore: `docs/04-architettura-ambienti.md`. Il profilo `web` (Caddy) serve PWA e API sulla stessa origine ed è facoltativo.

## Test

```bash
corepack pnpm -r typecheck
corepack pnpm -r test          # i test del server usano il database separato cecampo_test
```

## Strumenti

- `python -I tools/figma/build_copy.py`: rigenera `docs/figma/copy.json`.
- `python -I tools/figma/build_map.py`: rigenera `docs/05-figma-map.md`.
- `python tools/brand/gen_app_icon.py --png`: rigenera l'icona master (`docs/brand/app-icon.svg` + `-1024.png`); con `--pwa` anche icone PWA, favicon, badge push, logo email e `docs/brand/bimi.svg`.
