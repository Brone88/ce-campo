# C'è Campo — guida rapida per Claude

Monorepo pnpm (usa `corepack pnpm`, Node ≥ 22):

- `server/` — API (tsx, drizzle, vitest): `src/agent`, `channels`, `domain`, `routes`, `jobs`, `metering`, `db`.
- `web/` — PWA Vite + React (vitest): `src/pages`, `components`, `admin`, `copy`, `styles/tokens.css`.
- `packages/shared/` — tipi condivisi. Altri: `landing/`, `spid-adapter/`.
- `tools/deploy-staging.sh` — deploy su staging.

## Comandi

- Test server: `corepack pnpm --filter @cecampo/server test -- <file>`.
- Test web: `cd web && npx vitest run <file> --maxWorkers=2`.
- Prima i soli file toccati; la suite completa una volta sola, prima del deploy.
- Typecheck: `corepack pnpm typecheck`.

## Documentazione (`docs/`)

I documenti sono grandi (fino a ~100 KB): **non leggerli interi**. Parti da
`docs/README.md` (indice), poi cerca con Grep il titolo di sezione o il codice
della decisione (es. `D54`) e leggi solo quel tratto con offset/limit.

- `00-decisioni.md` — registro delle decisioni Dnn; vince sugli altri documenti.
- `01`–`07` — regole consolidate per area; `05-mappa-schermate.md` collega
  caso d'uso → route → regola → API.
- `archivio/` — solo storico: non leggerlo salvo richiesta.

## Modo di lavorare

- Una card Trello per sessione.
- Revisione Fable: un solo passaggio a fine card, con le regole di arresto della
  memoria `fable-advisor-on-every-change`.
