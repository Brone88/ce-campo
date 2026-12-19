# 05 · Mappa schermate ↔ regole ↔ implementazione

Per ogni caso d'uso: route della PWA, regola di riferimento (`01`–`03`, `00-decisioni.md`) e API. L'admin è descritto in `06-admin.md`.

## UC 01 · Giocatore · Accesso alla prenotazione

- **Route PWA:** /prenota (chat home); gate «Completa il tuo accesso»
- **Regola:** 02 §3 gate; 01 §1
- **Backend:** GET /api/me, GET /api/config

- 01 / Che partita organizziamo?
- 02 / Completa il tuo accesso

## Manutenzione (D59, Trello #130)

Con la manutenzione del ruolo accesa, al posto di ogni route protetta del ruolo (`RequireAccess`) e della sua registrazione (`/registrati` per il giocatore, `/gestore/registrazione` per il gestore) compare la **pagina di manutenzione** (`MaintenancePage`): intestazione, illustrazione, titolo e testo (`maintenance.player.*` / `maintenance.gestore.*`), nessun pulsante. Lo stato viene da `GET /api/status` (pubblico, riletto ogni 30 secondi e a ogni `503 maintenance`): la pagina si riapre da sola. Restano accessibili landing, termini, privacy, `/accedi` e l'admin.

## UC 02 · Giocatore · Richiesta in chat e voce

- **Route PWA:** /prenota chat + dettatura (pulsante microfono accanto all'invio nel composer, anche nelle chat del gestore; tornata il 2026-12-19, Trello #158, vedi F9 in `00-decisioni.md`)
- **Regola:** 01 §2.2
- **Backend:** POST /api/chat, POST /api/chat/transcribe
- **Pratica fissata (D54, #125):** sotto l'intestazione e il menu «Chat / Calendario», fuori dall'area che scorre, la
  barra «Chat / Stato fissato» mostra l'ultima ricerca o prenotazione di cui si è parlato (al posto del pulsante
  «Ricerca in corso»). Le schede già mostrate nella cronologia, di qualsiasi pratica, diventano righe «Chat / Riferimento», salvo una scelta ancora possibile (pulsanti usabili); «Prima di partire» resta sempre intera. Un elenco di due o più prenotazioni è una fisarmonica di righe «Chat / Riferimento» con chevron: il tocco apre la scheda intera sotto la riga e la richiude, più righe aperte insieme, tutte chiuse all'inizio.

- 01 / Una partita, due parole.
- 02 / Detta {alAgent}
- Chat giocatore

## UC 03 · Giocatore · Riepilogo e modalità

- **Route PWA:** solo chat (/prenota/riepilogo reindirizza a /prenota/calendario, D58)
- **Regola:** 01 §2.2; D3
- **Backend:** POST /api/searches/preview, POST /api/searches

- 01 / Prima di partire
- 02 / Vuoi fare prima?

## UC 04 · Giocatore · Calendario di una struttura (D58)

- **Route PWA:** /prenota/calendario (/prenota/modulo reindirizza qui)
- **Regola:** 01 §2; D58, D67
- **Backend:** GET /api/player/structures, GET /api/player/structures/:id/calendar (`week` o `firstAvailable=true`, D67), POST /api/searches (`structureId`)
- Select formato e struttura (in ordine di preferenza), settimana lunedì–domenica per formato con due stati (D67): Disponibile si tocca,
  conferma e prenota subito (ricerca one to one); gli altri chip sono grigi e non si toccano. Si apre sul primo giorno
  con disponibilità (fino a 4 settimane). Calendario spento dal gestore: solo il messaggio.

## UC 05 · Giocatore · Risultati progressivi

- **Route PWA:** barra fissata in /prenota e /prenota/calendario; dettaglio /prenota/ricerca/:id (D60)
- **Regola:** 01 §4–5; D54, D60
- **Backend:** GET /api/searches/:id, POST /api/searches/:id/options/:optionId/accept|decline, POST /api/searches/:id/cancel, SSE /api/events
- **Barra fissata (D54, D60):** condivisa da Chat e Calendario, una sotto l'altra se più pratiche, una sola aperta. Aperta:
  schede delle opzioni con «Sì, prenota» / «No, continua», nota «disponibile non significa riservato», «Interrompi la ricerca».
- **Ricerca dal Calendario in chat (D60):** il server scrive in chat le schede della ricerca viva appena creata (POST /api/searches → `recordFormSearch`), che diventano la riga «Verifica in corso».
- **Ricerca avviata da Telegram (D70):** un messaggio di stato con una riga per struttura, modificato sul posto fino alla chiusura (al posto delle schede in attesa).
- **Dettaglio della ricerca (D60, /prenota/ricerca/:id):** in qualunque stato; dalla scheda senza pulsanti della barra, dalle righe di riferimento, dallo Storico e dai push; «Torna alle tue partite»; stessi pulsanti della barra; finita in prenotazione → /storico/:id.

- 01 / Sto verificando…
- 02 / Un’alternativa è libera

## UC 06 · Caso A · Prima scelta automatica

- **Route PWA:** barra fissata · /prenota/ricerca/:id (D60) · /gestore (notifica)
- **Regola:** 01 §5.1 punto 1, §6
- **Backend:** arbitraggio dominio

- 01 / Il tuo preferito è tuo.
- 02 / Prenotazione effettuata

## UC 07 · Caso B · Stessa prima scelta e FIFO

- **Route PWA:** barra fissata · /prenota/ricerca/:id (D60)
- **Regola:** 01 §5.1 FIFO
- **Backend:** arbitraggio dominio

- 01 / Luca · richiesta 14:58
- 02 / Marco · richiesta 15:01

## UC 08 · Caso C · Alternative in scelta manuale

- **Route PWA:** barra fissata · /prenota/ricerca/:id (D60)
- **Regola:** 01 §5.1 punto 3, §5.3
- **Backend:** POST /api/searches/:id/options/:optionId/accept|decline

- 01 / Andrea · 3ª scelta
- 02 / Marco · 2ª scelta
- 03 / Continuo a cercare

## UC 09 · Caso D · Conferme simultanee

- **Route PWA:** barra fissata · /prenota/ricerca/:id (D60)
- **Regola:** 01 §5.2
- **Backend:** commit atomico (EXCLUDE gist)

- 01 / Andrea · conferma riuscita
- 02 / Marco · disponibilità cambiata

## UC 10 · Giocatore · Nessuna disponibilità

- **Route PWA:** barra fissata · /prenota/ricerca/:id (D60)
- **Regola:** 01 §4.6
- **Backend:** —

- 01 / Per ora nessun campo

## UC 11 · Giocatore · Cambiare una ricerca

- **Route PWA:** /prenota (chat)
- **Regola:** 01 §2.2; D6
- **Backend:** POST /api/searches/:id/cancel

- 01 / Vuoi cambiare orario?
- 02 / Ricerca interrotta

## UC 12 · Giocatore · Dettaglio e storico

- **Route PWA:** /storico, /storico/:bookingId
- **Regola:** 01 §5.3; 01 §8 (annullamento del giocatore, D26)
- **Backend:** GET /api/bookings, GET /api/bookings/:id, POST /api/bookings/:id/cancel (header `idempotency-key`; 404 `not_found`, 403 `forbidden` se non è sua, 409 `not_active` / `already_started`)
- **Azioni su `BOOKED` non ancora iniziata**, in ordine: «Apri indicazioni» (primary), «Organizza un'altra partita» (secondary), «Annulla la prenotazione» (tertiary). L'ultima apre in pagina «Annullando liberi il campo e la struttura viene avvisata.» con «Conferma annullamento» (primary) e «Indietro» (tertiary); a fine corsa toast «Prenotazione annullata.» e la pagina mostra `CANCELLED` con «Hai annullato questa prenotazione.». Errori: «La partita è già iniziata.», «Questa prenotazione non è più attiva.». Iniziata la partita l'azione sparisce. Realtime: `booking.updated`.

- 01 / Prenotazione confermata
- 02 / Le tue partite
- Storico

## UC 12 bis · Giocatore · Annullare la prenotazione {conAgent}

- **Canale:** chat (PWA, WhatsApp, Telegram)
- **Regola:** 01 §8 (annullamento del giocatore); D26
- **Comandi:** strumento `cancel_booking` (codice, oppure l'unica prenotazione attiva non ancora iniziata, altrimenti `which_booking`), azioni `p_booking_cancel` («Annulla la prenotazione», chiave di autorizzazione `cancel:<bookingId>`) e `p_booking_keep` («No, la tengo»)
- {agentName} mostra la scheda della prenotazione e chiede conferma; annulla solo dopo il tocco o un «sì» esplicito e risponde «Prenotazione annullata. Ho avvisato la struttura.». Le azioni e le proposte su quella prenotazione escono da tutte le chat del giocatore.

## UC 13 · Gestore · Verifica anonima

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §2
- **Backend:** GET /api/gestore/checks

- 01 / Che variazione segniamo?

## UC 14 · Gestore · Sì alla disponibilità

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §2
- **Backend:** POST /api/gestore/checks/:id/answer

- 01 / Disponibilità registrata
- 02 / Dalla verifica alla prenotazione

## UC 15 · Gestore · No e intervallo occupato

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §2
- **Backend:** POST /api/gestore/checks/:id/answer {no, busyFrom, busyTo, reason}

- 01 / Capito, aggiorniamo.
- 02 / Calendario aggiornato

## UC 16 · Caso E1 · Occupazione esterna tempestiva

- **Route PWA:** /gestore (chat) + giocatore
- **Regola:** 03 §3; 01 §4.7
- **Backend:** POST /api/gestore/external-events/batch (dal calendario, più intervalli in una sola operazione); POST /api/gestore/external-events

- 01 / Una telefonata, aggiornato.
- 02 / Registrato e condiviso
- 03 / Giocatore · risultato aggiornato

## UC 17 · Conflitto · Segnalazione e consenso

- **Route PWA:** /gestore/prenotazioni/:id/variazione · /gestore/prenotazioni/:id/variazione/annulla · /storico/:id
- **Regola:** 03 §7; 01 §8
- **Backend:** POST /api/bookings/:id/conflict (annulla subito, D27), POST /api/bookings/:id/retry-search («Cerca un altro campo»: `{ status: started | already_started, searchId }`; 403 non proprietario, 409 `not_offered` / `booking_started` / `active_search_exists`, 422 verifiche o formato), per le righe esistenti POST /api/bookings/:id/alternatives/:optionId/accept e POST /api/bookings/:id/alternatives/decline
- **Pagina del giocatore (prenotazione annullata dalla struttura):** «Annullata dalla struttura: {motivo}.» e, se offerto (`retrySearchAvailable`), il pulsante secondario «Cerca un altro campo» che porta alla pagina della nuova ricerca.

- 01 / Che cosa è cambiato?
- 02 / Problema segnalato
- 03 / Problema segnalato dalla struttura
- 04 / Valuta l’alternativa

## UC 18 · Gestore · Chat, Calendario, Account

- **Route PWA:** /gestore, /gestore/calendario, /gestore/account
- **Regola:** 03 §6, §9
- **Desktop (D41):** navigazione a sinistra da 1024px; chat fissa a destra da 1280px, tranne su /gestore/verifiche e con il telefono non verificato; con la chat fissa /gestore porta a /gestore/calendario e il menu non ha «Chat» — `web/src/components/Screen/`, `web/src/pages/gestore/ChatDockLayout.tsx`, `ChatDock.tsx`; pagine dell'Account su più colonne da 1024px (`.cols` / `.colsGrid` in `web/src/pages/gestore/Gestore.module.css`, soglie sulla larghezza utile del contenuto, `--width-card` in `web/src/styles/tokens.css`)
- **Backend:** GET /api/gestore/calendar

- Chat gestore
- Calendario
- Account gestore

## UC 19 · Gestore · Liberare un campo esterno

- **Route PWA:** /gestore (chat)
- **Regola:** 03 §3
- **Backend:** DELETE /api/gestore/external-events/:id (per una ricorrenza anche `?series=from`, UC 33, D48)

- 01 / Una disdetta, un nuovo spazio.
- 02 / Ritorno al Calendario con il toast «Campo di nuovo disponibile»

## UC 20 · Gestore · Prenotazione e origine

- **Route PWA:** /gestore/prenotazioni/:id, /gestore/eventi/:id; in alto «Torna al calendario»; nel dettaglio evento una liberazione o riapertura riporta direttamente al Calendario con l'esito in un toast
- **Regola:** 03 §3–4
- **Backend:** GET /api/gestore/bookings/:id

- 01 / Prenotazione effettuata
- 02 / Evento esterno

## UC 21 · Gestore · Notifiche sul canale scelto

- **Route PWA:** template WhatsApp/Telegram
- **Regola:** 03 §4
- **Backend:** outbox notifiche

- 01 / Prenotazione effettuata
- 02 / Prenotazione effettuata

## UC 22 · Gestore · Prova e abbonamento

- **Route PWA:** /gestore/account/abbonamento
- **Regola:** 03 §8; D1, D61
- **Backend:** GET/PUT /api/gestore/service-state (contatore consumi rimosso: D19); giro orario `plans-sweep` (ending a 3 giorni, expired)
- **Card di prova:** `TrialNotice` (in cima ad Account; nella chat, `useTrialStrip`, striscia sotto l'intestazione sopra le barre fissate; solo sotto i 1024px; da 1024px `SidebarPlan` in fondo alla sidebar del gestore, non più nella chat fissa), estesa a expired e past_due; link all'abbonamento

- setup
- trial
- ending
- active
- expired

## UC 23 · Sistema · Deduplica e sovrapposizioni

- **Route PWA:** —
- **Regola:** 01 §4.4, §5.2
- **Backend:** single-flight + EXCLUDE gist

- 01 / Una verifica per tutti
- 02 / Orario sovrapposto

## UC 24 · Giocatore · Account e canali

- **Route PWA:** /account, /account/canali, /account/piano
- **Regola:** 02 §4–6; D61
- **Backend:** /api/me/channels/*, GET /api/me/plan

- Account giocatore (riga «Il tuo piano» verso `/account/piano`, tra «Come ti contattiamo» e «Dati e sicurezza»)
- Canali giocatore (card WhatsApp «Compreso nel piano Completo» con Free)

### Il tuo piano (D61, Trello #115)

- Il tuo piano — `web/src/pages/player/Plan.tsx` (`/account/piano`); testi `player.plan.*` in `web/src/copy/app.ts`. Card del piano attuale con badge e misuratore `PlanMeter` (`web/src/components/PlanMeter/`: tempo di prova trascorso o utilizzo di oggi, sempre in percentuale), card Free, card Completo con prezzo IVA inclusa e un solo bottone (pagamento simulato fino a #116)
- Striscia del piano in chat — `web/src/pages/player/PlanNotice.tsx` (`usePlanNotice`), slot `notice` di `ChatView`/`Screen` di `Home.tsx`: sotto l'intestazione, sopra le barre fissate, solo sopra soglia: prova negli ultimi 3 giorni, Free da 70% (resta a 100%), past_due; Completo niente. Il misuratore si aggiorna a fine turno

### La tua posizione

- La tua posizione — `web/src/pages/player/Position.tsx` (`/account/posizione`); testi in `web/src/copy/app.ts`

### Dati e sicurezza (D68, Trello #151 e #152)

- Giocatore `/account/verifiche` (`web/src/pages/player/Verify.tsx`), gestore `/gestore/account/sicurezza` (`web/src/pages/gestore/Security.tsx`); flusso condiviso in `web/src/components/ContactChange/`
- **Backend:** POST /api/auth/reauth/password, /api/auth/reauth/otp/request, /api/auth/reauth/otp/verify, GET /api/auth/google/start?reauth=1 (senza password e con email non verificata; ritorno con `?conferma=ok`, `altro-account` o `errore`), poi /api/auth/email/otp/* e /api/auth/phone/otp/* (gestore: /api/gestore/phone/otp/*)

### Elimina account

Aggiunge anche la sezione «Gestione account» in fondo all'Account giocatore e gestore.

- Elimina account · giocatore (sezione «Gestione account» + dialog «Conferma eliminazione») — `web/src/components/AccountDeletion/` in `pages/player/Account.tsx`
- Richiesta inviata · giocatore — pagina pubblica `/account/eliminato?ruolo=giocatore`
- Elimina account · gestore — `web/src/components/AccountDeletion/` in `pages/gestore/Account.tsx`
- Richiesta inviata · gestore — `/account/eliminato?ruolo=gestore`

Testi in `web/src/copy/app.ts` (`account.delete.*`). Backend: `DELETE /api/me`.

### Notifiche gestore

- Notifiche · Calendario con dettaglio verifica · Pagina della prenotazione — `web/src/pages/gestore/Notifications.tsx` (`/gestore/notifiche`), `Bell.tsx` (campanella in `AppHeader` con il numero delle verifiche, delle richieste di spostamento in attesa e delle prenotazioni nuove non viste, `useMoveRequests` e `useNewBookings` in `checks.ts`; da 1024px apre un menu a tendina con `NotificationsList`, e `/gestore/notifiche` porta al Calendario), `NotificationDetail.tsx` e `CheckAnswer.tsx` in `Calendar.tsx` (`/gestore/calendario?verifica=`; `?prenotazione=` rimanda alla pagina della prenotazione, per le push già consegnate): card sotto 1024px, dialog da 1024px (D21). Le prenotazioni effettuate delle Notifiche e la loro push portano a `/gestore/prenotazioni/<id>` (Trello #120). `NotificationsList.tsx` ha la sezione «Richieste di spostamento», tra verifiche e prenotazioni, nascosta se vuota; da montata segna lette le prenotazioni nuove (`POST /api/gestore/bookings/seen`), che restano con l'etichetta «Nuova» e in cima finché è aperta (Trello #119). `MoveRequestCard.tsx` contiene `MoveCard` (il contenuto del dialog in diretta), `moveRangeText` (orari della riga) e `useMoveAnswer`, la risposta condivisa col banner di UC38. `LiveChecks.tsx` (montato in `ChatDockLayout`): il dialog in diretta di una nuova verifica e, dopo le verifiche, di una richiesta di spostamento del giocatore, in coda una alla volta (D42). `CheckAnswer.tsx` (la risposta a una verifica, con la domanda `question` solo nel primo passo e nella scelta del campo: nel passo «No» ci sono il titolo «Intervallo occupato», il testo, orari, motivi «Prenotazione esterna» / «Altro» / «Chiusura» con la nota, e «Annulla» che riporta alla domanda azzerando i valori; D56, #125). `DevicePush.tsx` in `Channels.tsx` (`/gestore/account/canali`): «Questo dispositivo» (D4). Verifiche e prenotazioni affiancate con uno schermo di almeno 1280px e almeno 900px utili (D41). Testi in `web/src/copy/app.ts` (`gestore.notifiche.*`, `gestore.calendar.*`)

### Notifiche giocatore

- Notifiche (Da decidere · Annullate dalla struttura) — `web/src/pages/player/Notifications.tsx` (`/notifiche`), `PlayerBell.tsx` (campanella in `AppHeader`), `usePlayerNotices.ts` (stato derivato da `GET /api/bookings` e dalla ricerca attiva, nessuna API nuova; D31). «Da decidere»: campo da autorizzare (→ `/prenota/ricerca/:id`), richiesta di spostamento della struttura con `MOVE_REQUESTS` (→ `/storico/:id`), problema segnalato dalla struttura (→ `/storico/:id`); sezione a parte, senza pallino: prenotazioni annullate con «Cerca un altro campo» disponibile; testi in `web/src/copy/app.ts` (`player.notifiche.*`)

## UC 17 bis · Variazione · Selettore e avviso al giocatore

- **Route PWA:** /gestore/prenotazioni/:id/variazione (selettore «Che cosa è cambiato?», due azioni secondary: «Avvisa il giocatore» e «Annulla la prenotazione») · /gestore/prenotazioni/:id/variazione/avviso · dettaglio gestore (sezione «Avvisi inviati») · /storico/:id (sezione «Comunicazioni dalla struttura»)
- **Regola:** 03 §7; 01 §8; D25
- **Backend:** POST /api/gestore/bookings/:id/notes, DELETE /api/gestore/bookings/:id/notes/:noteId; evento `booking.updated`

- 01 / Che cosa è cambiato?
- 02 / Avvisa il giocatore (Messaggio, con l'icona info «La prenotazione resta valida. Il giocatore riceve il messaggio.» · «Invia avviso» · «Avviso inviato.»)
- 03 / Avvisi inviati (gestore) e Comunicazioni dalla struttura (giocatore)

## UC 25 · Giocatore · Accesso e recupero

- **Route PWA:** /accedi, /recupera
- **Regola:** 02 §1
- **Backend:** /api/auth/login, /api/auth/password/*, /api/auth/passkey/*, /api/auth/google/*

- 01 / Bentornato in campo.
- 02 / Recupera l’accesso
- 03 / Controlla i dati

## UC 26 · Giocatore · Registrazione e verifiche

- **Route PWA:** /registrati, /verifiche (wizard, senza menu, con «Salta»), /account/verifiche (con menu, senza «Salta»; F10)
- **Regola:** 02 §2; D68 (cambio di telefono ed email, solo da /account/verifiche)
- **Backend:** /api/auth/register, /api/auth/email/otp/*, /api/auth/phone/otp/*, /api/auth/reauth/*, /identity/spid/*

- 01 / La tua prossima partita.
- 02 / Verifica il tuo profilo
- 03 / Sei pronto a prenotare.

## UC 27 · Gestore · Registrazione, indirizzo e campi

- **Route PWA:** /gestore/registrazione, /gestore/account/struttura, /gestore/account/campi
- **Regola:** 03 §1
- **Backend:** /api/gestore/register, /api/gestore/structure, /api/gestore/fields

- Campi
- Dati struttura
- Registrazione
- OTP
- Modifica campo

## UC 28 · Gestore · Revoca delega (tolto, Trello #103)

Non esiste più: le deleghe sono sostituite da «Segna disponibile» (UC31-UC33, D44). `POST /api/gestore/delegations/:id/revoke` risponde 409 `not_supported`.

## UC 29 · Giocatore · Preferenze globali

- **Route PWA:** /account/preferenze
- **Regola:** 01 §2.1
- **Backend:** GET/PUT /api/me/prefs

- 01 / Le mie preferenze
- 02 / Come vuoi prenotare di solito?
- 03 / La prima scelta effettiva

## UC 30 · Giocatore · Automatica e disponibilità immediata

- **Route PWA:** barra fissata · /prenota/ricerca/:id (D60)
- **Regola:** 01 §0.6, §0.14
- **Backend:** arbitraggio dominio

- 01 / Prenotato: Arena Sport
- 02 / Il primo della tua ricerca
- 03 / Disponibile subito

## UC 31 · Gestore · Segna disponibile, una sola mezz'ora o un intervallo

- **Route PWA:** /gestore/calendario
- **Regola:** 03 §6, D44, D50 (qualsiasi intervallo alla mezz'ora, anche una sola cella; estremo non allineato: `not_half_hour`)
- **Backend:** POST /api/gestore/delegations/preview e POST /api/gestore/delegations {single, overwrite, previewToken} (nome tenuto per compatibilità)

- 01 / Mezz'ora selezionata
- 02 / Segna disponibile (con prenotazioni: «Sei sicuro? Ci sono dei campi prenotati negli orari selezionati.»)
- 03 / Orari segnati disponibili

## UC 32 · Gestore · Segna disponibile, più intervalli e collisioni

- **Route PWA:** /gestore/calendario
- **Regola:** 03 §6, D44, D50 (intervalli per giorno alla mezz'ora; conteggi in mezz'ore con `includedMinutes`/`excludedMinutes`)
- **Backend:** POST /api/gestore/delegations/preview|{multi, overwrite, previewToken}

- 01 / Segna disponibile
- 02 / Orari segnati disponibili

## UC 33 · Gestore · Nuova ricorrenza

- **Route PWA:** /gestore/calendario/ricorrenza
- **Regola:** 03 §6 e §3.2, D44 (Disponibile: non sovrascrive, massimo 400 giorni), D48 (occupazione e chiusura)
- **Backend:** POST /api/gestore/delegations/preview|{recurring} (Disponibile); POST /api/gestore/recurring-events/preview e POST /api/gestore/recurring-events (Occupazione esterna, Chiusura; 201 `{seriesId, created, cancelledBookingIds, preview}`)
- **Link:** nel Calendario «Nuova ricorrenza» (ex «Apri una ricorrenza»)
- **Tipo** (prima di «Campo», predefinito «Disponibile»): «Cosa succede in questi orari?» con «Disponibile», «Occupazione esterna», «Chiusura»; InfoTip della scelta
- **Occupazione esterna:** Campo, Giorni, Orario, Periodo, Eccezioni, «Nota (facoltativo)» (segnaposto «Scuola calcio»)
- **Chiusura:** come sopra, più «Che cosa chiudi?» («Solo {campo}» / «Tutta la struttura», solo con più campi, con InfoTip) e «Motivo (facoltativo)» (segnaposto «Ferie», InfoTip «Può comparire come motivo ai giocatori che cercano questo orario.»)
- **Invio:** «Controlla le occorrenze» per ogni tipo
- **Riepilogo ricorrenza (Occupazione, Chiusura):** «Occorrenze nel periodo» («{n} giorni · {da}–{a}»), «Occorrenze da segnare occupate» / «… chiuse» (con «Tutta la struttura»: «Su tutti i campi della struttura»), «Saltate» con i soli motivi non zero («Date escluse», «Già passate», «Già occupate o chiuse», «Spostamento in corso», «Con prenotazioni»); InfoTip «La ricorrenza non si rinnova da sola. Puoi toglierla dal dettaglio di una occorrenza.»
- **Prenotazioni:** elenco «Prenotazioni in questi orari» (solo se ce ne sono), scelta «Cosa fai con queste prenotazioni?»: «Salta questi orari» (predefinita) / «Annulla le prenotazioni»; con la seconda un avviso «Sei sicuro? …» (occupazione: con il motivo «Decisione della struttura»; chiusura: senza motivo nell'avviso). 409 `preview_changed`: «Le prenotazioni sono cambiate. Conferma di nuovo.»
- **Bottoni:** «Conferma ricorrenza» (disabilitato se nulla è incluso), «Modifica eccezioni»
- **Toast:** «Ricorrenza salvata.» · «Ricorrenza salvata. 1 prenotazione annullata.» · «Ricorrenza salvata. {n} prenotazioni annullate.»
- **Errori:** «Nessuna occorrenza da segnare.» (`nothing_to_set`), periodo oltre 400 giorni (`period_too_long`)
- **Dettaglio evento di una ricorrenza** (vedi anche UC 19): badge «Ricorrenza»; «Quali occorrenze?» «Solo questa» (predefinita) / «Da questa in poi» (InfoTip «Le occorrenze già passate restano nel calendario.»), nella card di rilascio e nel dialog di riapertura; bottoni «Libera da questa in poi» / «Rendi disponibile da questa in poi»; esito «Occorrenze liberate» / «Occorrenze di nuovo disponibili». Backend: DELETE /api/gestore/external-events/:id?open=1&series=from, POST /api/gestore/closures/reopen `{series: "from", seriesId}`
- **Fuori scope:** ricorrenze di occupazione o chiusura da chat e voce

- 01 / Nuova ricorrenza
- 02 / Riepilogo ricorrenza

## UC 34 · Gestore · Canali verificati e fallback

- **Route PWA:** /gestore/account/canali
- **Regola:** 03 §5; D2, D2 bis
- **Backend:** GET/PUT /api/gestore/channels, PUT /api/gestore/call-windows

- Canali
- Orari chiamate

## UC 35 · Gestore · Telefonata e mancata risposta

- **Route PWA:** — (telefonata)
- **Regola:** 03 §4–5
- **Backend:** job retry chiamata Telnyx

- 01 / {agentName} ti informa
- 02 / Nessuna risposta

## UC 36 · Calendario · Settimana e selezione

- **Route PWA:** /gestore/calendario
- **Regola:** 03 §6
- **Barra di selezione (D50):** compare solo con una selezione; lettura «{giorno} · {da}–{a}» (un tratto continuo) o «Selezione: 4 h 30 min», «Annulla selezione», «Segna disponibile», «Segna chiuso», «Registra occupazione esterna» (o «Visualizza» per un solo evento). Fissa in basso sotto i 1280px, dove sotto i 1024px prende il posto del campo messaggio; in cima alla colonna destra con uno schermo di almeno 1280px e almeno 900px utili (con la chat fissa da circa 1550px)
- **Chiusura (#118):** «Segna chiuso» apre il dialogo «Chiudi il campo» / «Chiudi la struttura» con «Che cosa chiudi?»: «Solo {campo}» (predefinito, il campo in vista) o «Tutta la struttura»; l'anteprima delle prenotazioni segue la scelta; con un solo campo attivo nessuna scelta (03 §3.1)
- **Selezione:** si tocca una mezz'ora; un evento (prenotazione, occupazione, chiusura, spostamento in attesa) si sceglie intero, anche se già finito; l'intestazione del giorno sceglie il giorno intero e una mezz'ora lo esclude; trascinando (mouse, o dito e penna dopo una pressione lunga) si sceglie un rettangolo di giorni × mezz'ore con gli eventi toccati interi, e Maiusc+frecce aggiungono da tastiera (D55); con un solo evento, «Visualizza» apre la prenotazione o l'evento (03 §6)
- **Legenda a 7 voci:** … Da verificare, ✓ Disponibile, ● C'è Campo, ↗ Esterno, × Chiuso, ! Problema, ⇄ Spostamento in attesa (D45); nessun «Ritaglio» (D50); i blocchi «⇄» sono selezionabili
- **Celle da mezz'ora (D50, Trello #123):** una settimana di celle da 30 minuti con una linea a ogni ora e gli orari scritti sotto la linea; il tempo libero è una cella per volta (Disponibile solo se coperta per intero), un evento è un blocco solo con gli orari veri che segna ogni cella che tocca; niente asse proporzionale, niente «Ritaglio», niente scorrimento interno, niente toast «Il calendario è cambiato…»
- **Backend:** GET /api/gestore/calendar

- 01 / Una settimana in campo
- 02 / Selezione da tastiera

## UC 37 · Giocatore · Sposta la partita

- **Route PWA:** /storico/:bookingId/sposta (con `MOVE_REQUESTS` acceso)
- **Regola:** 01 §8 (spostamento con consenso); D29
- **Backend:** POST /api/bookings/:id/move-requests `{startAt, note?}` (header `idempotency-key`), POST /api/move-requests/:id/cancel; la vista della prenotazione porta `moveRequest`; eventi `booking.updated`, `calendar.updated`
- Dal dettaglio di una prenotazione `BOOKED` non iniziata: azione secondaria «Sposta la partita» dopo «Apri indicazioni». Titolo «Sposta la partita»; campi «Giorno» e «Ora» (partono dall'orario attuale) e «Messaggio per la struttura» (facoltativo, 300 caratteri); nota «La richiesta va alla struttura. Finché non risponde la prenotazione resta com'è.»; comando «Invia richiesta». Errori: «Quell'orario non è libero.», «C'è già una richiesta in attesa.». Esito: «Richiesta inviata.» e ritorno al dettaglio.
- {conAgent}: strumento `request_move` (data e ora), proposta «Invia richiesta» (chiave `move:<proposalId>`), risposta «Richiesta inviata. Ti avviso appena risponde.».
- Richiesta in attesa: «Hai chiesto di spostare a {slot}. In attesa della struttura.» e «Ritira la richiesta» (terziario); l'azione «Sposta la partita» non c'è finché la richiesta è aperta.

- 01 / Dettaglio con «Sposta la partita»
- 02 / Giorno · Ora · Messaggio per la struttura · «Invia richiesta»
- 03 / Richiesta in attesa · «Ritira la richiesta»

## UC 38 · Gestore · Risponde alla richiesta di spostamento

- **Route PWA:** /gestore/prenotazioni/:id (banner sopra «Segnala variazione»)
- **Regola:** 01 §8; 03 §4; D29
- **Backend:** POST /api/move-requests/:id/answer `{answer: accept|decline, reason?}`; GET /api/gestore/move-requests (elenco delle richieste in attesa, per campanella e dialog); eventi `move.requested` (push al gestore se il portale non è visibile) e `move.updated` (la richiesta ha lasciato `pending`)
- **Dialog in diretta (D42):** nella coda di `LiveChecks.tsx`, dopo le verifiche: titolo «Richiesta di spostamento», «{name} chiede di spostare a {slot}.», «Nuovo prezzo: {price}» se cambia, «Accetta lo spostamento» e «Rifiuta». X, Esc o clic fuori lasciano la richiesta nella campanella. Non si apre sulla pagina della prenotazione stessa; `move.updated` lo chiude.
- Banner: «Il giocatore chiede di spostare a {slot}.» (più il campo nuovo se cambia, «Nuovo prezzo: {prezzo}» se cambia e «Messaggio: {testo}»); badge «Spostamento richiesto» (giocatore) o «Spostamento proposto» (gestore) sulla prenotazione, «Accetta lo spostamento» (primario) e «Rifiuta» (secondario); toast «Spostamento accettato.» / «Richiesta rifiutata.» / «Quell'orario non è più libero.».
- {conAgent} (WhatsApp, Telegram, PWA): «Rispondimi sì o no.» sull'avviso al gestore, «Ti va bene? Dimmi sì o no.» a quello del giocatore (D37; sui canali di testo le scelte non hanno numeri e si risolvono a parole solo se la risposta è inequivocabile, altrimenti decide il modello); strumento `answer_move_request`, accettare solo dopo il «sì» (chiave `moveans:<requestId>:accept`).
- Calendario: il nuovo orario compare come evento «Spostamento in attesa · #CODICE» (stato «⇄ Spostamento in attesa», D45), senza «Modifica evento» né «Gestisci disdetta»; «Visualizza» e il link «Vai alla prenotazione» in `EventDetail.tsx` portano alla prenotazione. Lo slot di origine mostra «⇄» e il badge.

- 01 / Banner con «Accetta lo spostamento» e «Rifiuta»
- 02 / Calendario con il blocco «Spostamento in attesa»

## UC 39 · Gestore · Propone un altro orario

- **Route PWA:** /gestore/prenotazioni/:id/variazione/sposta (con `MOVE_REQUESTS`; terza voce del selettore, tra «Avvisa il giocatore» e «Annulla la prenotazione»)
- **Regola:** 01 §8 (S7); D29
- **Backend:** POST /api/gestore/bookings/:id/move-requests `{startAt, fieldId?, note?, oldSlot?, onDecline?}` (`onDecline`: `keep` | `cancel`, assente = `keep`), POST /api/move-requests/:id/cancel
- Titolo «Proponi un altro orario»; «Giorno», «Ora», «Campo» (radio, solo con più campi dello stesso formato), «Se il giocatore rifiuta» (radio: «La prenotazione viene annullata», preselezionata, o «La prenotazione resta com'è»; spiegazione nell'icona info: «Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione resta com'è.», con l'annullamento «Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione viene annullata. Se non risponde, resta com'è.»), «Se il giocatore accetta, cosa succede all'orario attuale? (facoltativo)» (con l'annullamento «Se il giocatore accetta o rifiuta, cosa succede all'orario attuale? (facoltativo)», l'esito vale anche al rifiuto; radio: «Occupato da terzi», «Chiuso», «Torna disponibile»; nessuna scelta di partenza, toccare di nuovo la scelta la toglie; senza scelta il vecchio orario torna «Da verificare», eccezione voluta a D44, 2026-12-06). Nella stessa scheda, sotto le scelte, il campo annidato: «Motivo» con «Chiuso» (obbligatorio, errore «Scrivi un motivo.», aiuto «Può comparire come motivo ai giocatori che cercano questo orario.») o «Nota sull'orario attuale» con «Occupato da terzi» (facoltativa); nessun campo con «Torna disponibile». Spiegazione nell'icona info (tooltip sopra i 1024px, bottom sheet sotto): «Se non scegli, dopo lo spostamento l'orario attuale torna «Da verificare». Con «Torna disponibile», {agentName} potrà prenotare l'orario attuale subito dopo lo spostamento.» (con l'annullamento «… dopo lo spostamento o l'annullamento …», in entrambi i punti). «Messaggio per il giocatore» (facoltativo, 300); «Invia richiesta». Dettaglio: «Hai proposto {slot}. In attesa della risposta del giocatore.» e «Ritira la proposta», con «Se il giocatore rifiuta» e l'esito dell'orario attuale. Rifiuto che annulla: D46.
- {conAgent}: `request_move` (data, ora, campo, `on_decline`: lo chiede lui; `old_slot_outcome` facoltativo, mai chiesto: la scheda senza esito non mostra la riga dell'orario attuale), proposta «Invia richiesta» (`move:<proposalId>`).

## UC 40 · Giocatore · Risponde alla richiesta della struttura

- **Route PWA:** /storico/:bookingId (banner)
- **Regola:** 01 §8 (S7); D29, D14 (eccezione: chiamata)
- **Backend:** POST /api/move-requests/:id/answer `{answer, reason?}`; tool vocale `answer-move-request` (attore giocatore)
- Banner «La struttura chiede di spostare la partita a {slot}[ · {campo}][ · {prezzo}].» con messaggio, «Accetta lo spostamento» (primario) e «Rifiuta». {conAgent}: «sì»/«no» all'avviso, strumento `answer_move_request` (accettare solo dopo il «sì», `moveans:<requestId>:accept`). Se non risponde: chiamata sul suo telefono (09-21). Se la struttura ritira la proposta, il nuovo orario non è più libero o la proposta scade, il banner sparisce e l'avviso «Esito dello spostamento» dice che la prenotazione resta com'è. Con il rifiuto che annulla (D46, #111): nota «Se rifiuti, la prenotazione viene annullata.», «Rifiuta e annulla la prenotazione» (al posto di «Rifiuta», vale come conferma) e toast «Prenotazione annullata.»; in chat «Sì, va bene» / «No, annulla» (diretto) e il «no» scritto o toccato su WhatsApp chiede «Confermi?» con «Sì, annulla»; a voce `confirmed: true`.

## Componenti

- Chat / {agentName}
- Chat / Giocatore
- Chat / Stato fissato (D54, #125): barra chiusa di `--height-pinned` (56px), `data-state` pending (tratteggiata) /
  available / booked (bordo 2px) / conflict; occhiello di stato (`aria-live`), titolo su una riga con ellissi,
  `chevron-down`; aperta, pannello fino a 55dvh e mai oltre lo spazio libero (la conversazione resta visibile per almeno `--height-chat-min`, 120px, o il 15% dello schermo) con le schede vive, ognuna un collegamento alla ricerca o alla prenotazione
  (nome per chi non vede «Apri la ricerca» / «Visualizza prenotazione»; nessun pulsante sotto). Si chiude con il tocco, Esc o l'invio di un messaggio.
- Chat / Riferimento (D54, #125): un pulsante per messaggio e pratica, con una riga per scheda (nome, stato di adesso; con la verifica in corso una fascia leggera scorre sullo sfondo, `--motion-shimmer`);
  vale per ogni scheda senza una scelta ancora possibile; il tocco apre la scheda fissata o, se la pratica non è più fissata, la ricerca o la prenotazione.
- Risultato / pending
- Risultato / available
- Risultato / booked
- Risultato / unavailable
- Risultato / lost
- Risultato / external
- Risultato / conflict

## Admin · Giocatori e piani (D61, Trello #115)

- **Route PWA:** /admin/giocatori
- **Regola:** 06 §17; D61
- **Backend:** GET /admin/api/players, PUT /admin/api/players/:id/plan

- Giocatori — `web/src/pages/admin/AdminPlayers.tsx`: ricerca per nome, email o telefono; colonne Giocatore, Contatti, Piano, Fine prova, Cambia piano (select che salva al cambio, audit `player.plan_changed`). Voce di menu tra «Strutture» e «Report consumi»
