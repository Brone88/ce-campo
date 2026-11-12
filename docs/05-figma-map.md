# 05 · Mappa Figma ↔ regole ↔ implementazione

Generato da `tools/figma/build_map.py` sul metadata `docs/figma/metadata-29-223.xml` (file `7K9SRPcHIBd1wB2kBSV2gw`, canvas `29:223`).
Testi completi: `docs/figma/copy.json`. Regole: `01`–`03`, `00-decisioni.md`.
Le schermate «Sites mobile» vanno rese in stile Tavole (D7). L'admin è su un'altra pagina Figma più `riferimenti/mockup-site` (vedi `06-admin.md`).

## UC 01 · Giocatore · Accesso alla prenotazione · `31:241`

- **Route PWA:** /prenota (chat home); gate «Completa il tuo accesso»
- **Regola:** 02 §3 gate; 01 §1
- **Backend:** GET /api/me, GET /api/config

| Nodo | Schermata | Tipo |
|---|---|---|
| `31:247` | 01 / Ciao Luca, giochiamo? | Tavola |
| `31:273` | 02 / Completa il tuo accesso | Tavola |

## UC 02 · Giocatore · Richiesta in chat e voce · `33:231`

- **Route PWA:** /prenota chat + dettatura
- **Regola:** 01 §2.2
- **Backend:** POST /api/chat, POST /api/chat/transcribe

| Nodo | Schermata | Tipo |
|---|---|---|
| `33:237` | 01 / Una partita, due parole. | Tavola |
| `33:264` | 02 / Detta a Orietta | Tavola |
| `71:1199` | Sites mobile · Chat giocatore | Sites → stile Tavole |

## UC 03 · Giocatore · Riepilogo e modalità · `33:292`

- **Route PWA:** /prenota/riepilogo (FEATURE_SEARCH_RECAP)
- **Regola:** 01 §2.2; D3
- **Backend:** POST /api/searches/preview, POST /api/searches, PUT /api/me/prefs

| Nodo | Schermata | Tipo |
|---|---|---|
| `51:481` | 01 / Prima di partire | Tavola |
| `51:530` | 02 / Vuoi fare prima? | Tavola |

## UC 04 · Giocatore · Ricerca con modulo · `33:342`

- **Route PWA:** /prenota/modulo
- **Regola:** 01 §2
- **Backend:** GET /api/catalog, POST /api/searches/preview

| Nodo | Schermata | Tipo |
|---|---|---|
| `51:566` | 01 / Scegli la tua partita | Tavola |

## UC 05 · Giocatore · Risultati progressivi · `33:401`

- **Route PWA:** /prenota/ricerca/:id
- **Regola:** 01 §4–5
- **Backend:** GET /api/searches/:id, SSE /api/events

| Nodo | Schermata | Tipo |
|---|---|---|
| `51:619` | 01 / Sto verificando… | Tavola |
| `51:651` | 02 / Un’alternativa è libera | Tavola |

## UC 06 · Caso A · Prima scelta automatica · `33:470`

- **Route PWA:** /prenota/ricerca/:id · /gestore (notifica)
- **Regola:** 01 §5.1 punto 1, §6
- **Backend:** arbitraggio dominio

| Nodo | Schermata | Tipo |
|---|---|---|
| `33:476` | 01 / Il tuo preferito è tuo. | Tavola |
| `33:500` | 02 / Prenotazione effettuata | Tavola |

## UC 07 · Caso B · Stessa prima scelta e FIFO · `33:533`

- **Route PWA:** /prenota/ricerca/:id
- **Regola:** 01 §5.1 FIFO
- **Backend:** arbitraggio dominio

| Nodo | Schermata | Tipo |
|---|---|---|
| `33:539` | 01 / Luca · richiesta 14:58 | Tavola |
| `33:561` | 02 / Marco · richiesta 15:01 | Tavola |

## UC 08 · Caso C · Alternative in scelta manuale · `33:588`

- **Route PWA:** /prenota/ricerca/:id
- **Regola:** 01 §5.1 punto 3, §5.3
- **Backend:** POST /api/searches/:id/options/:optionId/accept|decline

| Nodo | Schermata | Tipo |
|---|---|---|
| `51:684` | 01 / Andrea · 3ª scelta | Tavola |
| `51:710` | 02 / Marco · 2ª scelta | Tavola |
| `51:736` | 03 / Continuo a cercare | Tavola |

## UC 09 · Caso D · Conferme simultanee · `34:296`

- **Route PWA:** /prenota/ricerca/:id
- **Regola:** 01 §5.2
- **Backend:** commit atomico (EXCLUDE gist)

| Nodo | Schermata | Tipo |
|---|---|---|
| `34:302` | 01 / Andrea · conferma riuscita | Tavola |
| `34:326` | 02 / Marco · disponibilità cambiata | Tavola |

## UC 10 · Giocatore · Nessuna disponibilità · `34:354`

- **Route PWA:** /prenota/ricerca/:id
- **Regola:** 01 §4.6
- **Backend:** —

| Nodo | Schermata | Tipo |
|---|---|---|
| `34:360` | 01 / Per ora nessun campo | Tavola |

## UC 11 · Giocatore · Cambiare una ricerca · `34:392`

- **Route PWA:** /prenota (chat)
- **Regola:** 01 §2.2; D6
- **Backend:** POST /api/searches/:id/cancel

| Nodo | Schermata | Tipo |
|---|---|---|
| `34:398` | 01 / Vuoi cambiare orario? | Tavola |
| `34:425` | 02 / Ricerca interrotta | Tavola |

## UC 12 · Giocatore · Dettaglio e storico · `34:450`

- **Route PWA:** /storico, /storico/:bookingId
- **Regola:** 01 §5.3
- **Backend:** GET /api/bookings, GET /api/bookings/:id

| Nodo | Schermata | Tipo |
|---|---|---|
| `34:456` | 01 / Prenotazione confermata | Tavola |
| `34:503` | 02 / Le tue partite | Tavola |
| `71:1265` | Sites mobile · Storico | Sites → stile Tavole |

## UC 13 · Gestore · Verifica anonima · `35:332`

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §2
- **Backend:** GET /api/gestore/checks

| Nodo | Schermata | Tipo |
|---|---|---|
| `35:338` | 01 / Il tuo segretario digitale | Tavola |

## UC 14 · Gestore · Sì alla disponibilità · `35:371`

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §2
- **Backend:** POST /api/gestore/checks/:id/answer

| Nodo | Schermata | Tipo |
|---|---|---|
| `35:377` | 01 / Disponibilità registrata | Tavola |
| `35:411` | 02 / Dalla verifica alla prenotazione | Tavola |

## UC 15 · Gestore · No e intervallo occupato · `35:443`

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §2
- **Backend:** POST /api/gestore/checks/:id/answer {no, busyFrom, busyTo, reason}

| Nodo | Schermata | Tipo |
|---|---|---|
| `35:449` | 01 / Capito, aggiorniamo. | Tavola |
| `35:487` | 02 / Calendario aggiornato | Tavola |

## UC 16 · Caso E1 · Occupazione esterna tempestiva · `35:515`

- **Route PWA:** /gestore (chat) + giocatore
- **Regola:** 03 §3; 01 §4.7
- **Backend:** POST /api/gestore/external-events

| Nodo | Schermata | Tipo |
|---|---|---|
| `35:521` | 01 / Una telefonata, aggiornato. | Tavola |
| `35:556` | 02 / Registrato e condiviso | Tavola |
| `35:585` | 03 / Giocatore · risultato aggiornato | Tavola |

## UC 17 · Conflitto · Segnalazione e consenso · `36:387`

- **Route PWA:** /gestore/prenotazioni/:id/variazione · /storico/:id
- **Regola:** 03 §7; 01 §8
- **Backend:** POST /api/bookings/:id/conflict, POST /api/bookings/:id/alternatives/:optionId/accept

| Nodo | Schermata | Tipo |
|---|---|---|
| `51:766` | 01 / Che cosa è cambiato? | Tavola |
| `51:801` | 02 / Problema segnalato | Tavola |
| `51:843` | 03 / Problema segnalato dalla struttura | Tavola |
| `51:867` | 04 / Valuta l’alternativa | Tavola |

## UC 18 · Gestore · Chat, Calendario, Account · `36:491`

- **Route PWA:** /gestore, /gestore/calendario, /gestore/account
- **Regola:** 03 §6, §9
- **Backend:** GET /api/gestore/calendar

| Nodo | Schermata | Tipo |
|---|---|---|
| `70:512` | Sites mobile · Chat gestore | Sites → stile Tavole |
| `70:576` | Sites mobile · Calendario | Sites → stile Tavole |
| `70:679` | Sites mobile · Account gestore | Sites → stile Tavole |

## UC 19 · Gestore · Liberare un campo esterno · `36:607`

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §3
- **Backend:** DELETE /api/gestore/external-events/:id

| Nodo | Schermata | Tipo |
|---|---|---|
| `36:613` | 01 / Una disdetta, un nuovo spazio. | Tavola |
| `36:643` | 02 / Campo di nuovo libero | Tavola |

## UC 20 · Gestore · Prenotazione e origine · `36:671`

- **Route PWA:** /gestore/prenotazioni/:id, /gestore/eventi/:id
- **Regola:** 03 §3–4
- **Backend:** GET /api/gestore/bookings/:id

| Nodo | Schermata | Tipo |
|---|---|---|
| `52:495` | 01 / Prenotazione effettuata | Tavola |
| `52:539` | 02 / Evento esterno | Tavola |

## UC 21 · Gestore · Notifiche sul canale scelto · `37:424`

- **Route PWA:** template WhatsApp/Telegram
- **Regola:** 03 §4
- **Backend:** outbox notifiche

| Nodo | Schermata | Tipo |
|---|---|---|
| `52:579` | 01 / Prenotazione effettuata | Tavola |
| `52:597` | 02 / Prenotazione effettuata | Tavola |

## UC 22 · Gestore · Prova e abbonamento · `37:500`

- **Route PWA:** /gestore/account/abbonamento
- **Regola:** 03 §8; D1
- **Backend:** GET/PUT /api/gestore/service-state (contatore consumi rimosso: D19)

| Nodo | Schermata | Tipo |
|---|---|---|
| `71:512` | Sites mobile · setup | Sites → stile Tavole |
| `71:573` | Sites mobile · trial | Sites → stile Tavole |
| `71:639` | Sites mobile · ending | Sites → stile Tavole |
| `71:707` | Sites mobile · active | Sites → stile Tavole |
| `71:767` | Sites mobile · expired | Sites → stile Tavole |

## UC 23 · Sistema · Deduplica e sovrapposizioni · `37:594`

- **Route PWA:** —
- **Regola:** 01 §4.4, §5.2
- **Backend:** single-flight + EXCLUDE gist

| Nodo | Schermata | Tipo |
|---|---|---|
| `37:600` | 01 / Una verifica per tutti | Tavola |
| `37:629` | 02 / Orario sovrapposto | Tavola |

## UC 24 · Giocatore · Account e canali · `37:653`

- **Route PWA:** /account, /account/canali
- **Regola:** 02 §4–6
- **Backend:** /api/me/channels/*

| Nodo | Schermata | Tipo |
|---|---|---|
| `71:1073` | Sites mobile · Account giocatore | Sites → stile Tavole |
| `71:1151` | Sites mobile · Canali giocatore | Sites → stile Tavole |

### Aggiunta manuale · La tua posizione · `106:2863`

Frame non presente nel dump `29:223` (letto via MCP il 2026-11-06). Fuori dal generatore `build_map.py`.

| Nodo | Schermata | Implementazione |
|---|---|---|
| `106:2863` | La tua posizione | `web/src/pages/player/Position.tsx` (`/account/posizione`); dump offline `docs/figma/player/position-106-2863.txt`, screenshot `docs/figma/player/png/position-106-2863.png`; testi in `web/src/copy/app.ts` |

### Aggiunta manuale · Elimina account · `126:2641`

Gruppo non presente nel dump `29:223` (letto via REST API il 2026-11-07). Fuori dal generatore `build_map.py`. Aggiunge anche la sezione «Gestione account» in fondo all'Account giocatore e gestore.

| Nodo | Schermata | Implementazione |
|---|---|---|
| `124:2997` | Elimina account · giocatore (sezione «Gestione account» + dialog «Conferma eliminazione») | `web/src/components/AccountDeletion/` in `pages/player/Account.tsx` |
| `124:3091` | Richiesta inviata · giocatore | pagina pubblica `/account/eliminato?ruolo=giocatore` |
| `124:3107` | Elimina account · gestore | `web/src/components/AccountDeletion/` in `pages/gestore/Account.tsx` |
| `124:3199` | Richiesta inviata · gestore | `/account/eliminato?ruolo=gestore` |

Dump offline: `docs/figma/player/account-delete-126-2641.json`, render `docs/figma/player/png/account-delete-126-2641.png`. Testi in `web/src/copy/app.ts` (`account.delete.*`). Backend: `DELETE /api/me`.

### Aggiunta manuale · Notifiche gestore · `137:2867`

Frame non presente nel dump `29:223` (render letto via REST API il 2026-11-12, JSON del nodo non disponibile per quota). Fuori dal generatore `build_map.py`. Stile «Sites mobile» ridisegnato in Tavole con gli stessi testi (D7).

| Nodo | Schermata | Implementazione |
|---|---|---|
| `137:2867` | Notifiche · Calendario con dettaglio verifica · Calendario con dettaglio prenotazione | `web/src/pages/gestore/Notifications.tsx` (`/gestore/notifiche`), `Bell.tsx` (campanella in `AppHeader`), `NotificationDetail.tsx` e `CheckAnswer.tsx` in `Calendar.tsx` (`/gestore/calendario?verifica=` / `?prenotazione=`); render `docs/figma/gestore/png/notifiche-137-2867.png`, spec `docs/figma/gestore/spec-32-notifiche.md`; testi in `web/src/copy/app.ts` (`gestore.notifiche.*`, `gestore.calendar.*`) |

## UC 25 · Giocatore · Accesso e recupero · `38:453`

- **Route PWA:** /accedi, /recupera
- **Regola:** 02 §1
- **Backend:** /api/auth/login, /api/auth/password/*, /api/auth/passkey/*, /api/auth/google/*

| Nodo | Schermata | Tipo |
|---|---|---|
| `38:459` | 01 / Bentornato in campo. | Tavola |
| `38:483` | 02 / Recupera l’accesso | Tavola |
| `38:502` | 03 / Controlla i dati | Tavola |

## UC 26 · Giocatore · Registrazione e verifiche · `38:524`

- **Route PWA:** /registrati, /verifiche (wizard, senza menu, con «Salta»), /account/verifiche (con menu, senza «Salta»; F10)
- **Regola:** 02 §2
- **Backend:** /api/auth/register, /api/auth/email/otp/*, /api/auth/phone/otp/*, /identity/spid/*

| Nodo | Schermata | Tipo |
|---|---|---|
| `38:530` | 01 / La tua prossima partita. | Tavola |
| `38:554` | 02 / Verifica il tuo profilo | Tavola |
| `38:594` | 03 / Sei pronto a prenotare. | Tavola |

## UC 27 · Gestore · Registrazione, indirizzo e campi · `38:610`

- **Route PWA:** /gestore/registrazione, /gestore/account/struttura, /gestore/account/campi
- **Regola:** 03 §1
- **Backend:** /api/gestore/register, /api/gestore/structure, /api/gestore/fields

| Nodo | Schermata | Tipo |
|---|---|---|
| `71:1301` | Sites mobile · Campi | Sites → stile Tavole |
| `71:1380` | Sites mobile · Dati struttura | Sites → stile Tavole |
| `71:1436` | Sites mobile · Registrazione | Sites → stile Tavole |
| `71:1492` | Sites mobile · OTP | Sites → stile Tavole |
| `71:1536` | Sites mobile · Modifica campo | Sites → stile Tavole |

## UC 28 · Gestore · Revoca delega · `38:684`

- **Route PWA:** /gestore (chat), /gestore/calendario
- **Regola:** 03 §6
- **Backend:** POST /api/gestore/delegations/:id/revoke

| Nodo | Schermata | Tipo |
|---|---|---|
| `52:736` | 01 / Riprendi controllo | Tavola |
| `52:781` | 02 / Controllo ripreso | Tavola |

## UC 29 · Giocatore · Preferenze globali · `52:810`

- **Route PWA:** /account/preferenze
- **Regola:** 01 §2.1
- **Backend:** GET/PUT /api/me/prefs

| Nodo | Schermata | Tipo |
|---|---|---|
| `52:816` | 01 / Le mie preferenze | Tavola |
| `52:860` | 02 / Come vuoi prenotare di solito? | Tavola |
| `52:884` | 03 / La prima scelta effettiva | Tavola |

## UC 30 · Giocatore · Automatica e disponibilità immediata · `52:928`

- **Route PWA:** /prenota/ricerca/:id
- **Regola:** 01 §0.6, §0.14
- **Backend:** arbitraggio dominio

| Nodo | Schermata | Tipo |
|---|---|---|
| `52:934` | 01 / Prenotato: Arena Sport | Tavola |
| `52:960` | 02 / Il primo della tua ricerca | Tavola |
| `52:985` | 03 / Disponibile subito | Tavola |

## UC 31 · Gestore · Delega singolo slot · `52:1011`

- **Route PWA:** /gestore/calendario
- **Regola:** 03 §6
- **Backend:** POST /api/gestore/delegations {single}

| Nodo | Schermata | Tipo |
|---|---|---|
| `52:1017` | 01 / Slot selezionato | Tavola |
| `52:1040` | 02 / Stai affidando a Orietta | Tavola |
| `52:1079` | 03 / Delega attiva | Tavola |

## UC 32 · Gestore · Delega multipla e collisioni · `53:517`

- **Route PWA:** /gestore/calendario
- **Regola:** 03 §6
- **Backend:** POST /api/gestore/delegations/preview|{multi}

| Nodo | Schermata | Tipo |
|---|---|---|
| `53:523` | 01 / Affida una fascia | Tavola |
| `53:574` | 02 / Selezione salvata | Tavola |

## UC 33 · Gestore · Deleghe ricorrenti · `53:603`

- **Route PWA:** /gestore/calendario/ricorrenza
- **Regola:** 03 §6
- **Backend:** POST /api/gestore/delegations/preview|{recurring}

| Nodo | Schermata | Tipo |
|---|---|---|
| `53:609` | 01 / Affida una ricorrenza | Tavola |
| `53:639` | 02 / Riepilogo ricorrenza | Tavola |

## UC 34 · Gestore · Canali verificati e fallback · `53:684`

- **Route PWA:** /gestore/account/canali
- **Regola:** 03 §5; D2, D2 bis
- **Backend:** GET/PUT /api/gestore/channels, PUT /api/gestore/call-windows

| Nodo | Schermata | Tipo |
|---|---|---|
| `71:833` | Sites mobile · Canali | Sites → stile Tavole |
| `71:953` | Sites mobile · Orari chiamate | Sites → stile Tavole |

## UC 35 · Gestore · Telefonata e mancata risposta · `53:768`

- **Route PWA:** — (telefonata)
- **Regola:** 03 §4–5
- **Backend:** job retry chiamata Telnyx

| Nodo | Schermata | Tipo |
|---|---|---|
| `53:774` | 01 / Orietta ti informa | Tavola |
| `53:792` | 02 / Nessuna risposta | Tavola |

## UC 36 · Calendario · Settimana e selezione · `54:542`

- **Route PWA:** /gestore/calendario?vista=settimana
- **Regola:** 03 §6
- **Backend:** GET /api/gestore/calendar

| Nodo | Schermata | Tipo |
|---|---|---|
| `54:548` | 01 / Una settimana in campo | Tavola |
| `54:672` | 02 / Selezione da tastiera | Tavola |

## Componenti (symbol)

| Nodo | Componente |
|---|---|
| `29:246` | Chat / Orietta |
| `29:249` | Chat / Giocatore |
| `29:252` | Risultato / pending |
| `29:256` | Risultato / available |
| `29:260` | Risultato / booked |
| `29:264` | Risultato / unavailable |
| `29:268` | Risultato / lost |
| `29:272` | Risultato / external |
| `29:276` | Risultato / conflict |
