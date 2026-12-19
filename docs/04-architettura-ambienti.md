# 04 · Architettura e ambienti

**Versione:** 2026-11-03. Questo documento è il contratto tecnico per tutti i task di sviluppo. Il codice è lo stesso in ogni ambiente: cambia solo la configurazione (D20).

## 1. Struttura del repo

```
ce-campo/
  package.json · pnpm-workspace.yaml · tsconfig.base.json
  packages/shared/      @cecampo/shared — schemi zod, tipi API, enum di dominio, client API tipizzato.
                        Nessuna dipendenza da DOM o Node: deve essere riusabile da React Native.
  server/               @cecampo/server — Node 22, Express 5, TypeScript (tsx in dev, tsc in build)
    src/config/env.ts   unico parse zod di process.env; espone `env` e `features`
    src/db/             Drizzle (schema.ts, migrations/), seed del listino, reset.ts (solo dev e staging)
    src/domain/         search · availability · arbitration · booking · delegation (= «Segna disponibile», D44) · slot-state · overwrite · conflict · notify
    src/agent/          orchestratore OpenAI + tool di dominio + widget
    src/channels/       telegram · whatsapp · voice · linking · verify (OTP) · templates · dispatcher (outbox)
    src/http/           sessioni, auth (requireUser/requireRole/requireAdmin), SSE, Web Push, rate limit
    src/metering/       OperationContext, wrapper dei provider, listino (vedi 07)
    src/routes/         api/* · gestore/* · admin/* · webhooks/* · identity/*
    src/agent/          orchestratore OpenAI (testo: PWA, WhatsApp, Telegram), tool di dominio, widget — D17
    src/jobs/           pg-boss: timeout delle verifiche → fallback (coda `check-fallback`), richieste di spostamento senza risposta → chiamata di ripiego (coda `change-request-fallback` + `sweepDueChangeRequestFallbacks` nello sweep al minuto), retry chiamate (l'outbox la consuma channels/dispatcher), sweep al minuto con conflitti scaduti, più una coda a parte per la pulizia della sessione all'orario della partita (`agent/cleanup.ts`, `01` §8.1)
    src/scripts/        script da riga di comando (telegram-set-webhook)
    Dockerfile
  web/                  @cecampo/web — Vite, React 19, TS, React Router, TanStack Query, vite-plugin-pwa (injectManifest)
    Dockerfile · Caddyfile
  landing/              landing statica senza build (copia di fe/ su master, che Pages pubblica); l'unico URL fisso è apiBase in config.js:
                        URL dell'app, nome dell'agente, prezzi e giorni di prova arrivano da GET /api/landing/config,
                        il modulo di adesione delle strutture invia a POST /api/landing/adesione (email, nessun salvataggio; Trello #73, #131)
  spid-adapter/         italia/spid-express @59d20f0 vendorizzato, configurato da env (modifiche locali in LOCAL-CHANGES.patch)
  docker-compose.yml · docker-compose.dev.yml
```

## 2. Ambienti

La «demo» è il flusso vero mostrato al gestore, non un insieme di schermate simulate. Nessun provider è simulato e gli strumenti demo non esistono, nemmeno in dev: anche in locale servono le chiavi vere.

| | dev | staging | production |
|---|---|---|---|
| `APP_MODE` | `dev` | `staging` | `production` |
| FE | Vite sulla macchina di sviluppo (`:5173`) | Cloudflare Pages, `https://campi.brugno.it` (dominio personalizzato) | Cloudflare Pages |
| API, Postgres, SPID | docker sulla macchina di sviluppo | NAS dietro il tunnel Cloudflare: `https://api.brugno.it` (e `https://spid-test.brugno.it`) | VPS dietro cloudflared |
| `TRUST_PROXY` | vuoto | `1` (cloudflared davanti all'api) | `1` |
| SPID | `spid-testenv2` locale | `spid-testenv2` esposto da `spid-test.brugno.it` | IdP reali: serve l'accreditamento AgID o un aggregatore |
| File env | `server/.env` (da `.env.example`) | `server/.env` sul NAS (da `.env.staging.example`) | `server/.env` sul server (da `.env.production.example`) |
| Webhook in ingresso | nessuno, salvo un tunnel temporaneo | tutti su `api.<dominio>` | tutti su `api.<dominio>` |

Il file `.env` vero non va mai nel repo.

**Validazione all'avvio.** Senza `APP_MODE` il server non parte. Le variabili obbligatorie sono le stesse in tutti e tre gli ambienti e il messaggio d'errore nomina quelle mancanti.

In `production`, inoltre:

- `PUBLIC_BASE_URL` e `WEB_BASE_URL` devono essere `https`;
- `SESSION_SECRET` deve avere almeno 32 byte;
- `SPID_IDP_ENTITY_ID` non può essere l'IdP di test (`xx_testenv2`);
- `SPID_TESTENV_URL` e `SPID_VALIDATOR_URL` non devono essere impostate: renderebbero fidato un IdP di test;
- `TRUST_PROXY` deve essere un numero di hop (1-9) o un elenco di subnet, mai assente, `true` o `false`;
- `ADMIN_PASSWORD` deve avere almeno 16 caratteri, `TELNYX_TOOLS_SECRET` e `SPID_INTERNAL_SECRET` almeno 24;
- `COOKIE_SAMESITE` non può essere `none`.

Il messaggio d'errore nomina la variabile, mai il valore.

## 3. Servizi Docker

| Servizio | Immagine | Profilo | Note |
|---|---|---|---|
| `postgres` | `postgres:16-alpine` | sempre | volume `pgdata`; healthcheck `pg_isready`; password da `POSTGRES_PASSWORD`; sta su `db-network`, raggiungibile solo da `api` |
| `api` | build `server/` | sempre | `env_file: server/.env`; porta `${PORT:-3000}`, pubblicata solo in dev (su `127.0.0.1`); healthcheck `/healthz`; migrazioni all'avvio (sotto `pg_advisory_lock`) e seed del listino |
| `web` | build `web/` (Caddy) | `web` | **opzionale**: PWA e API sulla stessa origine. Non è il percorso di staging o produzione |
| `spid-express-app`, `redis` | vedi sotto | `spid` | `spid-express-app` riceve solo le variabili SPID necessarie e gira come utente `node` |
| `spid-testenv2` | vedi sotto | `spid-test` | IdP di test: solo dev e staging |
| `cloudflared` | `cloudflare/cloudflared:2026.10.7` | `tunnel` | `tunnel run --token ${CLOUDFLARE_TUNNEL_TOKEN}`; non dipende da `web`, serve solo l'api |

`docker-compose.yml` da solo è la base di produzione: nessuna porta di `api` e IdP di test sull'host, nessuna password predefinita, nessun IdP di test fidato. Porte (solo `127.0.0.1`) e default di sviluppo stanno in `docker-compose.dev.yml`. I log dei container ruotano (`json-file`, 3 file da 10 MB).

**Avvio in dev (locale)**

```bash
pnpm install
cp server/.env.example server/.env        # compila le variabili obbligatorie (sezione 4)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up postgres api   # api con tsx watch, bind mount
pnpm --filter @cecampo/web dev                                                    # Vite, proxy verso localhost:3000
# con SPID e IdP di test (l'adapter riceve le variabili solo da --env-file)
docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file server/.env --profile spid --profile spid-test up
```

**Avvio in staging (NAS)**

Il NAS è un QNAP **arm64 con 2 GB di RAM**. Le immagini `api` e `spid-express-app` si costruiscono sul PC per arm64 e si caricano sul NAS; non si compilano lì. Un comando solo fa tutto: build arm64, `docker save | ssh nas docker load`, copia di compose e `server/.env.staging` (sul NAS diventa `server/.env`), `up -d --no-build`, poi build del FE e deploy su Pages.

```bash
tools/deploy-staging.sh          # all | be | fe
```

Sul NAS:

- **Dove sta:** `/share/CACHEDEV1_DATA/ce-campo-staging`, nome di progetto `ce-campo-staging`.
- **Docker:** il binario è `/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker`, che in SSH non è nel `PATH`. Va impostato `DOCKER_CONFIG=/share/CACHEDEV1_DATA/ce-campo-staging/.docker`, perché la home di `Br1` non è scrivibile.
- **Override:** `docker-compose.staging.yml` rende obbligatoria `POSTGRES_PASSWORD`, fa fidare l'adapter dell'IdP di test e dà a `cloudflared` i resolver `1.1.1.1`. Il DNS interno di Docker sul QNAP non risolve i record SRV del tunnel.
- **Tunnel:** è dedicato, `ce-campo-staging`. Le regole di ingresso sono configurate in Cloudflare: `api.brugno.it` → `http://api:3000`, `spid-test.brugno.it` → `https://spid-testenv2:8088` (No TLS Verify).
- **IdP di test:** l'immagine pubblicata `italia/spid-testenv2:1.1.0` esiste solo per amd64, e in emulazione QEMU la sua build va in crash. Si costruisce **una volta sola, sul NAS**: si estrae il sorgente del tag 1.1.0 con il Dockerfile del `dockerfile_inline` di `docker-compose.yml`, poi `tar czf - . | ssh nas "DOCKER_CONFIG=… docker build -t cecampo/spid-testenv2:1.1.0 -"`. Sul NAS non c'è `git`.

```bash
# comandi a mano sul NAS (ssh nas)
cd /share/CACHEDEV1_DATA/ce-campo-staging && export DOCKER_CONFIG=$PWD/.docker
D=/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker
$D compose -p ce-campo-staging -f docker-compose.yml -f docker-compose.staging.yml --env-file server/.env \
  --profile spid --profile spid-test --profile tunnel ps          # oppure logs -f api, up -d --no-build, down
```

In staging compose gira **sempre** con `--env-file server/.env` (anche per `down`, `logs`, `ps`): l'interpolazione `${VAR}` di `docker-compose.yml` legge solo la shell e il `.env` alla radice del repo, non `server/.env`. Senza `--env-file` compose si ferma subito, perché l'override di staging esige `POSTGRES_PASSWORD`. In `docker-compose.yml` invece non si può usare `${VAR:?}`: compose valuta ogni file per intero, anche per i profili inattivi, e si fermerebbero i comandi di dev. Lì la password vuota fa fallire la creazione del database. `entrypoint.sh` di `spid-express-app` si ferma se mancano `SPID_INTERNAL_SECRET` o `PUBLIC_BASE_URL`.

**Postgres.** Il default `cecampo` della password vale solo in dev (`docker-compose.dev.yml`). In staging e produzione si imposta `POSTGRES_PASSWORD` (variabile di compose, letta con `--env-file`) prima del primo avvio: il volume `pgdata` ricorda la password con cui è stato creato. `POSTGRES_PASSWORD` deve essere URL-safe (solo lettere e cifre, es. `openssl rand -hex 24`): compose la interpola così com'è dentro `DATABASE_URL`, e caratteri come `@`, `:`, `/` o `#` la romperebbero.

**SPID in Docker**

- `spid-express-app` riceve solo le variabili elencate in `docker-compose.yml`, prese da `--env-file` (mai l'intero `server/.env`): `SPID_INTERNAL_SECRET`, `PUBLIC_BASE_URL`, `SPID_COMPLETE_URL` (default dell'adapter `${PUBLIC_BASE_URL}/identity/spid/complete`) e `SPID_BACKEND_URL` (default `http://backend:3000`). `ORG_URL` (`${PUBLIC_BASE_URL}/spid`) lo ricava `entrypoint.sh`, che si ferma se mancano `SPID_INTERNAL_SECRET` o `PUBLIC_BASE_URL`. Il container parte con `node dist/example.js`; per sviluppare con nodemon e debug si sovrascrive il comando con `yarn dev`.
- Il certificato dell'SP si genera una sola volta, al primo avvio (`spid-adapter/entrypoint.sh`), e resta nel volume `spid-certs`. Non cambia a ogni build. Per rigenerarlo: `docker compose down`, poi `docker volume rm <progetto>_spid-certs`.
- `spid-testenv2` parte da `spid-adapter/spid-testenv/config.yaml`, usato come modello: all'avvio `base_url` e `hostname` si sostituiscono con `SPID_TESTENV_BASE_URL` e `SPID_TESTENV_HOSTNAME`. Se sono vuoti restano i valori del file (dev). In staging: `SPID_TESTENV_BASE_URL=https://spid-test.brugno.it`, `SPID_TESTENV_HOSTNAME=spid-test.brugno.it`.
- Chiave e certificato dell'IdP di test (`idp.key`, `idp.crt`) si generano al primo avvio e restano nel volume `spid-idp-conf` (montato su `/app/conf`): il certificato non cambia tra `down` e `up`. `config.yaml` è riscritto dal modello a ogni avvio. Per rigenerarli: `docker compose down`, poi `docker volume rm <progetto>_spid-idp-conf` (e va riletto il metadata dell'IdP lato SP).
- Il metadata dell'SP si legge dentro Docker (`http://spid-express-app:3000/metadata`) e non passa dal tunnel.
- Nell'altra direzione, l'SP legge il metadata dell'IdP di test da `SPID_TESTENV_URL`, una sola volta all'avvio. Il valore deve coincidere con l'entityID dell'IdP, cioè `SPID_TESTENV_BASE_URL`, altrimenti `/spid/login?entityID=xx_testenv2` risponde 505.
  - Senza `SPID_TESTENV_URL` l'adapter non conosce nessun IdP di test. La passano solo gli override: `docker-compose.dev.yml` (default `https://spid-testenv2:8088`) e `docker-compose.staging.yml`, gli stessi che disattivano la verifica TLS. Lo stesso vale per `SPID_VALIDATOR_URL` e per `SPID_CIE_URL` (metadata CIE di preproduzione, non passata da compose).
  - In staging vale `https://spid-test.brugno.it` e la lettura passa dal tunnel. `entrypoint.sh` aspetta fino a 90 s che l'IdP risponda.
  - Se dopo un riavvio `/spid/login` risponde ancora 505, riavvia `spid-express-app`.
- **Proxy `/spid`** (`routes/identity/spid.ts`): passano solo `GET /login`, `GET /metadata`, `POST /acs` e `POST /logout`, con un limite per IP (120 ogni 10 minuti). `/login` vale solo con l'`entityID` configurato e il cookie del tentativo; la query si ricostruisce da zero. Cookie e credenziali dell'utente non arrivano all'adapter.
- **Legame fra esito e tentativo:** il proxy aggiunge a `/login` un `RelayState` ricavato dal cookie del tentativo, l'IdP lo restituisce, l'adapter lo riporta al backend e `/identity/spid/complete` accetta l'esito solo se coincide. API e adapter vanno quindi aggiornati insieme.
- **Errori SPID:** l'adapter rimanda a `/identity/spid/complete` senza esito, che torna alla web app con `identity=error`.

## 4. Variabili d'ambiente (`server/.env`)

Le variabili si leggono una sola volta in `config/env.ts`.

**Obbligatorie in ogni ambiente**

| Gruppo | Variabili |
|---|---|
| App | `APP_MODE` (dev, staging, production), `SESSION_SECRET`, `PUBLIC_BASE_URL`, `WEB_BASE_URL` |
| Admin | `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_TOTP_SECRET` |
| OpenAI | `OPENAI_API_KEY` |
| Email | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` |
| Telnyx | `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `TELNYX_CALLER_NUMBER`, `TELNYX_VERIFY_PROFILE_ID`, `TELNYX_WHATSAPP_MESSAGING_PROFILE_ID`, `TELNYX_WHATSAPP_NUMBER`, `TELNYX_WA_TEMPLATE_CHECK`, `TELNYX_WA_TEMPLATE_NOTICE`, `TELNYX_WA_TEMPLATE_TRIAL_ENDED` (template `player_trial_ended`, Utility, senza bottoni: fine della prova del giocatore, con WhatsApp non più principale; vuoto = solo messaggio di sessione a finestra aperta, altrimenti avviso sul nuovo canale principale), `TELNYX_WA_TEMPLATE_BOOKING_CANCELLED` (template `annullamento_prenotazione`, il giocatore ha annullato: avviso al gestore; vuoto = messaggio di sessione), `TELNYX_WA_TEMPLATE_MOVE_REQUEST` (template `richiesta_spostamento`, o `richiesta_spostamento_gestore_nota` (6 variabili, la sesta è il messaggio, «nessuna» se manca) con i bottoni «Sì, accetto» / «No, rifiuto» se la chiave `moveRequest` è in `TELNYX_WA_TEMPLATE_BUTTON_KEYS`, il giocatore chiede di spostare la partita: avviso al gestore; vuoto = messaggio di sessione), `TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER` (template `richiesta_spostamento_giocatore_nota`, 6 variabili, la struttura chiede di spostare la partita: avviso al giocatore, con i bottoni «Sì, va bene» / «No, resta così» se la chiave `moveRequestPlayer` è elencata; vuoto = nessun template, mai quello del gestore (`TELNYX_WA_TEMPLATE_MOVE_REQUEST`): vale il messaggio di sessione), `TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY` (template `prenotazione_annullata_riprova` con i bottoni «Sì, cerca» / «No, grazie» se la chiave `conflictCancelledRetry` è elencata; vuoto = `prenotazione_annullata` senza offerta), `TELNYX_WA_TEMPLATE_MOVE_RESULT` (template `esito_spostamento`, esito dello spostamento: al richiedente, e al giocatore anche per la proposta della struttura ritirata, non più possibile o scaduta; vuoto = messaggio di sessione). Il corpo fisso del template Meta deve restare generico, mai «la tua richiesta», perché serve anche alle proposte della struttura. Corpo approvato: «Esito della richiesta di spostamento per la prenotazione {{1}}. Esito: {{2}} Campo: {{3}} Orario della prenotazione: {{4}} Per altre variazioni rispondi a questo messaggio.» (parametri: codice, esito, campo, orario attuale della prenotazione; esempio «#A1B2C3», «spostamento accettato», «Campo 2 - Padel Club Roma», «sabato 28 novembre alle 19:30»), `TELNYX_WA_TEMPLATE_BOOKING_NOTE` (template `comunicazione_prenotazione`, avviso del gestore sulla prenotazione; vuoto = messaggio di sessione), `TELNYX_WA_TEMPLATE_BUTTON_KEYS` (CSV, predefinito `check,notice,option,conflict,exhausted`: chiavi dei template approvati con bottoni quick reply; solo per queste si inviano i payload; si toglie la chiave quando la sua env punta al template senza bottoni; chiavi note oltre al predefinito: `conflictCancelledRetry`, `moveRequest`, `moveRequestPlayer`, da aggiungere solo dopo l'approvazione di Meta dei template con i bottoni), `TELNYX_WA_TEMPLATE_LANG`, `TELNYX_VOICE_APP_ID`, `TELNYX_ASSISTANT_ID`, `TELNYX_INBOUND_NUMBER` |
| Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Identità | `SPID_INTERNAL_SECRET`, `SPID_IDENTITY_SECRET` |
| Tool Telnyx | `TELNYX_TOOLS_SECRET` (Bearer dei tre tool dell'assistente) |
| Voce ElevenLabs (facoltativa, spike #98, `docs/elevenlabs-agent.md`) | `VOICE_ENGINE` (`telnyx` predefinito \| `elevenlabs`), `ELEVENLABS_SIP_URI`, `ELEVENLABS_SIP_USERNAME`, `ELEVENLABS_SIP_PASSWORD`, `ELEVENLABS_INIT_SECRET`, `ELEVENLABS_WEBHOOK_SECRET`, `ELEVENLABS_AGENT_ID` (e `ELEVENLABS_API_KEY`, solo per `corepack pnpm run elevenlabs:sync`) |

**Facoltative**

| Gruppo | Variabili | Senza |
|---|---|---|
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_BOT_USERNAME` | il canale non compare nella UI |
| Google | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | il pulsante non compare |
| Stripe (D62) | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (servono **entrambe**; flag `features.providers.stripe`) | i pagamenti dei piani non esistono: `billing.available` è `false` e i piani restano manuali (admin o scadenza) |
| Geocoding | `PHOTON_URL` (default `https://photon.komoot.io`) | istanza pubblica di Photon |
| Telnyx | `TELNYX_INBOUND_WHITELIST` | tutti i numeri in ingresso |
| Telnyx | `TELNYX_OUTBOUND_VOICE_PROFILE_ID` | il limite di chiamate in contemporanea delle Impostazioni admin non viene impostato su Telnyx |
| Server | `PORT`, `CORS_ORIGINS`, `TRUST_PROXY`, `COOKIE_DOMAIN`, `COOKIE_SAMESITE`, `DATABASE_URL`, `WEBAUTHN_RP_ID`, `SPID_BACKEND_URL`, `SPID_COMPLETE_URL`, `SPID_IDP_ENTITY_ID`, `SPID_TESTENV_URL` e `SPID_VALIDATOR_URL` (vietate in production) | default |
| Brand | `AGENT_NAME` (può avere l'articolo: «Il Joker»), `AGENT_GENDER` (`m` oppure `f`: genere del nome se non comincia con un articolo; da `AGENT_NAME` si ricavano le forme «al», «del», «con il»… vedi docs/02 §20), `BRAND_SERVICE_NAME`, `BRAND_COMPANY_NAME`, `BRAND_TAGLINE`, `BRAND_POWERED_BY` | default |
| Gestore | `GESTORE_CHECK_FALLBACK_MINUTES`, `GESTORE_FIELD_CHOICE_MINUTES`, `PHONE_RETRY_INTERVAL_MIN`, `PHONE_RETRY_MAX`, `PHONE_CONCURRENT_CALLS`, `PHONE_BUSY_DEFER_SEC` | default; modificabili da Admin → Impostazioni (`06-admin.md` sez. 16) |
| Prenotazione | `MOVE_REQUESTS` | `off` (on: richieste di spostamento della partita dal giocatore alla struttura, D29; off: endpoint `disabled`, strumenti dell'agente e azioni web nascosti; `/api/config` espone `features.moveRequests`) |
| Report | `PRICE_LIST_FILE`, `CREDITS_PER_EUR`, `GESTORE_TRIAL_CREDITS`, `REPORT_MARKUP`, `REPORT_CONVERSATION_IDLE_MIN`, `REPORT_RETENTION_DAYS` | default |
| OpenAI | `OPENAI_DELEGATION_MODEL`, `OPENAI_TRANSCRIBE_MODEL` | default |
| Agente | `AGENT_TURNS_PER_HOUR`, `AGENT_TURNS_PER_DAY` | `60`, `200` (turni col modello per account, tutti i canali); modificabili da Admin → Impostazioni |
| Compose | `CLOUDFLARE_TUNNEL_TOKEN`, `POSTGRES_PASSWORD`, `WEB_PORT`, `SPID_TESTENV_BASE_URL`, `SPID_TESTENV_HOSTNAME` | |
| Test | `TEST_DATABASE_URL` | `cecampo_test` locale |

Variabili del frontend (build): solo `VITE_API_BASE_URL` (vuota significa stessa origine, come in dev con il proxy di Vite). Brand, flag e chiave VAPID pubblica **non** sono variabili di build: si leggono a runtime da `GET /api/config`. Il manifest lo genera il server (`GET /manifest.webmanifest`) con URL assoluti su `WEB_BASE_URL`; il FE lo carica da `${VITE_API_BASE_URL}/manifest.webmanifest`.

## 5. Convenzioni per tutti i task

1. **Testi:** il testo visibile sta in un catalogo `web/src/copy/it.ts`. Nessuna stringa visibile scritta direttamente nei componenti. I nomi diventano `{agentName}`/`{serviceName}`. Per le voci `TODO(copy:<id>)` vedi `00-decisioni.md` §3.
2. **Nessun letterale** del nome dell'agente (né attuale né precedente) o del servizio in `server/src` e `web/src`: testi, prompt, template dei messaggi e frase di apertura vocale usano `env.brand`.
3. **CSS:** si applicano le regole di `~/.claude/CLAUDE.md`.
   - Altezza fissa solo sul contenitore; i figli usano `height:100%` o `align-self:stretch`.
   - Icone con `width` e `aspect-ratio:1`; glifi con `font-size` e `line-height:1`.
   - Flex solo quando ci sono nodi figli da posizionare.
   - Riempimenti di stato (disabled, error, hover) solo sul contenitore.
   - Niente radius ripetuto dentro `overflow:hidden`.
   - Centratura verticale del testo con lo strut `::after`, non con `line-height`.
   - Le misure di un design sono un input, non vanno trascritte così come sono.
4. **Token visivi:** variabili CSS su `:root` in `web/src/styles/tokens.css`, ricavate da `landing/styles.css` (`#f6f6ef`, `#15352b`, `#123c2e`, `#d4ef7c`, `#718b3e`, `#e9edde`, …) e da `docs/riferimenti/mockup-site/revision25.css`/`flow.css`.
5. **Provider:** ogni chiamata esterna passa dal wrapper in `src/metering/` (vedi 07) e richiede un `OperationContext`.
6. **Segreti:** confronti con `crypto.timingSafeEqual`; firma Ed25519 di Telnyx verificata in un solo modulo `channels/telnyx-signature.ts`.
7. **Test:** vitest. I test di dominio usano un Postgres reale (`TEST_DATABASE_URL` oppure testcontainers).

## 6. Dominio: invarianti tecniche

- `bookings.period tstzrange` con `EXCLUDE USING gist (field_id WITH =, period WITH &&) WHERE (status IN ('BOOKED','CONFLICT_REPORTED'))`. Richiede l'estensione `btree_gist`.
- `bookings.search_id UNIQUE`: al massimo un booking per ricerca.
- `searches`: indice unico parziale su `(user_id) WHERE status IN ('SEARCHING','OPTIONS_AVAILABLE')`, per avere una sola ricerca attiva (`NO_AVAILABILITY`, `COMPLETED` e `CANCELLED` sono fuori dall'indice: liberano il posto).
- `availability_checks`: indice unico parziale su `(field_id, start_at) WHERE status = 'CHECKING'`, per il single-flight.
- Arbitraggio dentro una transazione con `pg_advisory_xact_lock(hashtext(field_id || start_at))`.
- `slot_states.version` incrementata a ogni evento. Le risposte con versione superata vengono ignorate.
- Ogni comando esterno (click, webhook, callback) porta una `idempotency_key` salvata in `idempotency_keys`.

## 7. Realtime

- `GET /api/events`: SSE per sessione. Eventi `search.updated`, `option.updated`, `booking.committed`, `check.created`, `check.updated` (`{structureId, checkId}`: una verifica è stata risposta, annullata, è scaduta o è stata eliminata con la struttura, oppure ha ricevuto un «Sì» con il campo da scegliere; un solo evento per cambio di stato, solo ai gestori della struttura della verifica; i vecchi client lo ignorano), `calendar.updated`, `chat.message`, `notice.updated`, `move.requested` (`{structureId, requestId}`: il giocatore ha chiesto di spostare la partita; solo alla struttura, push al gestore se il portale non è visibile), `move.updated` (`{structureId, requestId}`: una richiesta ha lasciato `pending`, per accettazione, rifiuto, ritiro, scadenza o chiusura con la prenotazione; solo alla struttura, chiude il dialog e aggiorna la campanella; i vecchi client lo ignorano), `booking.updated` (`{bookingId, structureId, userId|null}`: una prenotazione è cambiata, per ora per un avviso; arriva al giocatore della prenotazione e alla struttura, nessun push). Il client invalida le query di TanStack Query. `GET /api/events?tab=<uuid>` associa la connessione a una scheda (facoltativo).
- `POST /api/events/presence?tab=<uuid>&visible=1|0` (senza body, autenticato, con limite di richieste e protezione Origin): la scheda dichiara se il portale è visibile; vale 45 secondi, solo per una connessione aperta dello stesso utente e della stessa scheda (altrimenti 409), e la chiusura di una vecchia connessione non cancella lo stato di quella nuova con lo stesso id. Il web lo chiama all'apertura del canale, al cambio di visibilità e ogni 20 secondi se visibile; `pagehide` usa `sendBeacon` (porta i cookie; passa la protezione Origin perché la richiesta parte dall'origine del web, che è consentita). Se il server risponde 404/405 il web smette di chiamarlo. Lo stato sta in memoria con le connessioni SSE: funziona con **un solo processo API**.
- **Conferma di ricezione delle push del gestore (Trello #113, D53):** le push di `check.created` e `move.requested` portano `ack` e, per ogni iscrizione, un `ackUrl` assoluto (`PUBLIC_BASE_URL/api/push/ack?t=<token>`, token HMAC su `SESSION_SECRET`, 1 ora). Dopo `showNotification` il service worker (`web/src/swAck.ts`, chiamato da `sw.ts`) fa un `POST` cross-origin «semplice» (`credentials: omit`, `keepalive`, nessun corpo né intestazioni: niente preflight, niente cookie), con un secondo tentativo dopo circa 2 secondi su errore; il server risponde sempre 204 (limite di richieste 120/minuto) e scrive `payload.pushAckAt` sulla riga dell'outbox ancora in coda e `push_subscriptions.last_ack_at` (anche oltre l'ora del token, fino a 7 giorni, solo per il dispositivo). La pagina visibile conferma con `POST /api/gestore/alerts/ack?kind=check|move&id=` (sessione, solo per le strutture del gestore): il dialog della verifica quando si apre, la richiesta di spostamento alla ricezione di `move.requested` con il portale visibile. Il dispatcher (un solo processo API: lo stato di presenza è in memoria) usa la stessa presenza (`isPortalVisible`) e le iscrizioni non «da controllare» per decidere se trattenere WhatsApp/Telegram (`pushReachable`); l'invio riuscito scrive `last_alert_sent_at`.
- `GET /api/gestore/move-requests` (Trello #108): richieste di spostamento `pending` del giocatore su prenotazioni `BOOKED` non iniziate, non scadute (stesso criterio di `requestLapsed`), nelle strutture del gestore; ordinate per inizio della prenotazione, massimo 100 più `total`. Campi: id, bookingId, code, playerName, structureId, structureName, fieldId, fieldName, toFieldId, toFieldName, orari attuali e nuovi, `priceCents` attuale, `toPriceCents`, note, `expiresAt`. Il calendario (`GET /api/gestore/calendar` e admin) porta `moveHold` sui blocchi e `movePending` sugli slot prenotati (D45).
- `GET /api/gestore/checks` per quelle in attesa esclude gli orari già iniziati e ha il campo facoltativo `total` (l'elenco resta limitato a 100); `GET /api/gestore/checks/:id` legge una verifica in ogni stato con gli stessi permessi.
- Web Push (`web-push`): per le **verifiche** (`check.created`) parte se la verifica è ancora `CHECKING` e non iniziata (riletta prima e subito prima di ogni invio) e il portale non risulta **visibile** su nessun dispositivo del gestore (connessione sconosciuta, senza id di scheda, dato scaduto o riavviato valgono «non visibile»); per `move.requested` e `booking.committed` (non `silent`) al gestore con lo stesso criterio (portale non visibile, `isVisible`; un'app in background riceve la push anche con l'SSE aperto); tutte le push del gestore hanno `urgency: "high"` (`WEB_PUSH_OPTIONS`); più le notifiche al giocatore (opzioni «Vuoi prenotare?» e altre) dal dispatcher. L'URL delle push di verifica è `/gestore/calendario?verifica=<id>`. Al clic il service worker (`web/src/sw.ts`, logica in `swClick.ts`) sceglie una finestra dell'app e le manda `{ type: "open-url", id, url }`; con la conferma `open-url-ack` la pagina naviga nell'app senza ricaricare, altrimenti dopo 1,5 secondi si naviga o si apre una finestra come prima. L'iscrizione del gestore si toglie al logout (D4).

## 8. Cloudflare

**DNS.** La zona del dominio sta su Cloudflare: il tunnel con hostname pubblico lo richiede.

| Hostname | Cosa | Dove punta |
|---|---|---|
| `app.<dominio>` (staging: `campi.brugno.it`) | FE | progetto Cloudflare Pages, dominio personalizzato |
| `api.<dominio>` (staging: `api.brugno.it`) | API | tunnel, `http://api:3000` |
| `spid-test.<dominio>` (staging: `spid-test.brugno.it`) | IdP di test (solo staging) | tunnel, `https://spid-testenv2:8088` con «No TLS Verify» (l'IdP di test serve già HTTPS con un certificato proprio) |

**Pages**

| Impostazione | Valore |
|---|---|
| Build command | `pnpm --filter @cecampo/web build` |
| Output | `web/dist` |
| Variabile | `VITE_API_BASE_URL=https://api.<dominio>` |

`web/public/_headers` (no-cache su `/sw.js` e `/index.html`, immutabile su `/assets/*`, intestazioni di sicurezza) arriva con la build. La CSP applicata è minima (`frame-ancestors`, `base-uri`, `object-src`); quella completa è in `Content-Security-Policy-Report-Only`: si applica dopo aver controllato in console che le schermate con accesso non diano violazioni. L'API manda le sue intestazioni da `app.ts` (CSP `default-src 'none'`). Il fallback SPA è quello predefinito di Pages: non c'è un `404.html` alla radice, quindi i percorsi sconosciuti ricevono `index.html`. Non serve un `_redirects`, e non va aggiunto: con `/* /index.html 200` anche un file di `/assets/` mancante riceveva `index.html` con stato 200 e la cache immutabile, e restava in cache (edge e browser) come se fosse il JS (Trello #133). `web/public/assets/404.html` fa rispondere `404` ai soli asset mancanti; Pages non applica `_headers` alle 404 (`Cache-Control: no-store`), quindi la 404 non resta in cache. Il file è escluso dal precache del service worker. Il Caddyfile dell'immagine Docker segue la stessa regola. Il service worker (`web/src/sw.ts`) scarica il precache con cache `reload`, rifiuta l'HTML al posto di un `.js`/`.css` e all'attivazione riscarica le voci di `/assets/` salvate come HTML (`swAssetGuard.ts`). **L'admin non è una PWA:** da `/admin` il service worker non si registra (`swUpdate.ts`), i chunk `assets/Admin*` sono fuori dal precache e `/admin` è nella denylist della navigazione, quindi le pagine dell'admin vanno sempre in rete.

**Tunnel.** Si crea da Zero Trust, sezione Tunnels. Il token va in `CLOUDFLARE_TUNNEL_TOKEN` e gli hostname pubblici si configurano nella dashboard, non in compose. Con il tunnel davanti all'api il server vede un solo proxy: `TRUST_PROXY=1`.

**Cookie.** FE e API stanno sotto lo stesso dominio padre (staging: `campi.brugno.it` e `api.brugno.it` sotto `brugno.it`), quindi il cookie di sessione è first-party. L'URL di anteprima `*.pages.dev` **non** va usato per il login: è un'altra registrable domain rispetto all'API, il cookie diventerebbe cross-site e non verrebbe inviato. Si usa sempre il dominio personalizzato.


| Variabile | Valore |
|---|---|
| `COOKIE_SAMESITE` | `lax` (default) |
| `COOKIE_DOMAIN` | vuoto |
| `CORS_ORIGINS` | l'origine della landing (staging: `https://landing.brugno.it`), che chiama `/api/landing/*` senza cookie; l'origine di `WEB_BASE_URL` è sempre ammessa (le voci aggiuntive sono normalizzate a `schema://host[:porta]`) |
| `WEB_BASE_URL` | `https://app.<dominio>` |
| `PUBLIC_BASE_URL` | `https://api.<dominio>` |

**Topologia di produzione.** Per ora è quella di staging: FE su Pages, API su una VPS dietro cloudflared (`TRUST_PROXY=1`). Se si sceglie Caddy con TLS diretto, cambia `TRUST_PROXY` e serve un override che pubblichi la porta dell'api su `127.0.0.1` (la base non pubblica porte). Avvio: `docker compose --env-file server/.env --profile tunnel up -d --build`, con il solo `docker-compose.yml`.

**Prima di accendere SPID in produzione.** Il profilo `spid` non va avviato in produzione finché `spid-adapter` non è sostituito con librerie mantenute: oggi usa `passport-saml` 1.2.0, `xml-crypto` 1.4.0 e `xmldom` 0.1 su Node 10, che verificano le firme SAML e non ricevono più correzioni. I controlli già presenti (avvio rifiutato con un IdP di test, proxy `/spid` ristretto, esito legato al tentativo, adapter isolato) riducono l'esposizione ma non correggono quelle librerie.

## 9. Webhook da registrare

Gli URL partono tutti da `PUBLIC_BASE_URL` (`https://api.<dominio>`).

| Servizio | Dove si configura | URL |
|---|---|---|
| Telnyx Voice App | Voice App `TELNYX_VOICE_APP_ID` | `/webhooks/telnyx/voice/inbound` |
| Telnyx WhatsApp | messaging profile `TELNYX_WHATSAPP_MESSAGING_PROFILE_ID` | `/webhooks/telnyx-whatsapp` |
| Telnyx Assistant, variabili dinamiche | Assistant `TELNYX_ASSISTANT_ID`, webhook di inizializzazione | `/webhooks/telnyx/assistant/init` |
| Telnyx Assistant, 3 tool | Assistant, sezione Tools | `/webhooks/telnyx/assistant/tools/record-structure-response`, `.../report-conflict`, `.../record-external-event` |
| ElevenLabs (solo con `VOICE_ENGINE=elevenlabs`) | script `elevenlabs:sync`, non a mano | `/webhooks/elevenlabs/init` (Bearer `ELEVENLABS_INIT_SECRET`), `/webhooks/elevenlabs/post-call` (firma HMAC) |
| Telegram | script, non a mano | `/webhooks/telegram` |
| Google OAuth | Google Cloud, redirect autorizzato | `https://api.<dominio>/api/auth/google/callback` |
| Stripe (D62) | Dashboard Stripe → Sviluppatori → Webhook; il segreto di firma `whsec_…` va in `STRIPE_WEBHOOK_SECRET` | `/webhooks/stripe` |

- **Tool dell'assistente:** header `Authorization: Bearer <TELNYX_TOOLS_SECRET>` e `x-call-token: {{call_token}}`. Schemi e descrizioni sono in `telnyx-assistant-tools.md`. Dal prompt va tolta la variabile `{{demo_mode}}`.
- **Telegram:** `pnpm --filter @cecampo/server telegram:set-webhook` chiama `setWebhook` con `${PUBLIC_BASE_URL}/webhooks/telegram` e `TELEGRAM_WEBHOOK_SECRET`. Va rilanciato quando cambia l'URL. Sul NAS non c'è pnpm: `docker compose exec api npx tsx src/scripts/telegram-set-webhook.ts`.
- **Stripe:** eventi da abilitare: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`. Il corpo è letto grezzo (firma `Stripe-Signature`); firma errata = 400, senza segreto 503. Ogni evento si elabora una sola volta (dedupe in `channel_events`, provider `stripe`). Nel Customer Portal vanno attivate la disdetta a fine periodo e la gestione del metodo di pagamento; nelle impostazioni di Stripe le ricevute via email. In locale: `stripe listen --forward-to localhost:3000/webhooks/stripe`.
- **Firme:** i webhook Telnyx sono verificati con `TELNYX_PUBLIC_KEY` (Ed25519); i non firmati vengono rifiutati.

**Un solo webhook per risorsa.** Ogni Voice App, messaging profile, Assistant e bot Telegram ha **un solo** URL di webhook. Due strade:

| Strada | Effetto |
|---|---|
| Risorse separate per ambiente | Dev e staging ricevono ciascuno i propri eventi. Il numero WhatsApp difficilmente si moltiplica |
| Dev usa le risorse di staging | In dev non arriva niente in ingresso (né WhatsApp, né voce, né Telegram), salvo un tunnel temporaneo puntato a mano |

**Stato al 2026-11-03: dev usa le risorse di staging.** Tutti i webhook, cioè Voice App, messaging profile WhatsApp, Assistant con i suoi 3 tool condivisi e bot Telegram, puntano su `https://api.brugno.it`.

In Telnyx i tool sono **risorse condivise** (`/v2/ai/tools`) collegate all'assistente con `PUT /v2/ai/assistants/{id}/tools/{tool_id}`. Un tool inline con lo stesso nome viene rifiutato come duplicato.

La regola `campi.brugno.it → localhost:3000` del tunnel `fantacalcio-dev` (sul PC) non serve più, perché il DNS di `campi` ora punta a Pages.

## 10. Reset del database di staging

Serve a ripulire il NAS prima di ogni incontro. È uno script, non una route HTTP, e **in `production` rifiuta di partire**.

```bash
# dev, con pnpm
pnpm --filter @cecampo/server db:reset --confirm cecampo
# NAS: l'immagine esegue tsx come utente node, senza pnpm
ssh nas 'DOCKER_CONFIG=/share/CACHEDEV1_DATA/ce-campo-staging/.docker /share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker exec ce-campo-staging-api-1 npx tsx src/db/reset.ts --confirm cecampo'
```

`--confirm` vuole il nome del database. Dopo il reset il listino prezzi si riprende all'avvio dell'api (seed idempotente). Non esistono più utenti o strutture finti: si parte vuoti.

## 11. Checklist «Prima dell'incontro col gestore»

Prova a vuoto su staging, in ordine.

- [ ] `db:reset` sul NAS (sezione 10).
- [ ] Il secret TOTP dell'admin è già nell'app authenticator e il login `/admin` funziona.
- [ ] Un secondo telefono fa da gestore: i suoi contatti (WhatsApp e telefono) sono nella struttura di prova.
- [ ] `GESTORE_CHECK_FALLBACK_MINUTES` basso in staging (es. 2), così il fallback telefonico si vede durante l'incontro. Poi si riporta al valore normale.
- [ ] Prova completa del flusso:
  - creazione della struttura col wizard admin;
  - registrazione giocatore su `https://campi.brugno.it`: OTP email (Resend), OTP telefono (Telnyx Verify), SPID con un utente di `spid-testenv2`;
  - ricerca: la verifica arriva al gestore su WhatsApp; dopo il fallback arriva la chiamata dell'assistente; si risponde SÌ;
  - commit, notifica push al giocatore e notifica di prenotazione al gestore.
- [ ] Safari su iOS: cookie di sessione, installazione della PWA, push.
- [ ] I template WhatsApp (verifica di disponibilità, avviso di prenotazione) sono approvati da Meta.
- [ ] Dopo la prova, di nuovo `db:reset`.

In `production` nessuno può prenotare finché l'accreditamento AgID (o l'aggregatore SPID) non è attivo. È un blocco voluto (D13 bis).
