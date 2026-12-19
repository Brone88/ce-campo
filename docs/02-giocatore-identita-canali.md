# 02 · Giocatore: identità, accesso e canali

## 0. Ambito, fonti, precedenza

**Ambito.** Tutto ciò che riguarda l'account del giocatore prima e fuori dalla prenotazione:
accesso e recupero (UC25), registrazione e verifiche (UC26), gate di accesso alla prenotazione (UC01),
account e canali (UC24), collegamento WhatsApp e Telegram.

**Fonti condensate** (originali in `docs/archivio/`, non modificati):

- REG: registrazione, verifica identità, canali (UX-01…UX-10, §7-§8, §20, §23);
- TG: Telegram account linking, production hardening;
- WAZ: linking WhatsApp (il contenuto è Telnyx; Wazzup non esiste più);
- Casi d'uso: UC 01, UC 24, UC 25, UC 26 (`05-mappa-schermate.md`).

**Precedenza.** `docs/00-decisioni.md` > questo documento > documenti archiviati.

**Fuori ambito** (non sono descritti qui): Pass, wallet, crediti, budget, Wazzup. Prova e piani del giocatore sono nella sez. 4.1 (D61).

**Nome dell'agente e del servizio.** Nel prodotto sono due variabili d'ambiente, `AGENT_NAME` (oggi «Il Joker»; in questi documenti è sempre scritto come segnaposto)
e `BRAND_SERVICE_NAME` (oggi «C'è Campo»), lette dal FE a runtime da `GET /api/config`. Nel copy si scrivono
`{agentName}` e `{serviceName}`; nessuna occorrenza letterale nel codice o nei template. Il testo del catalogo resta
parola per parola, con il solo nome sostituito dal placeholder.

**Forme del nome dell'agente.** Il nome può cominciare con un articolo («Il Joker», «La Volpe», «L'Oracolo»), quindi il testo non scrive mai «a {agentName}» o «di {agentName}»: sceglie il placeholder adatto alla posizione. `agentForms(name, gender)` (`packages/shared/src/agent-name.ts`) le ricava dal nome; il genere si legge dall'articolo (Il/Lo/I/Gli maschile, La/Le femminile) e, se manca o è ambiguo (L') o assente (nome proprio), da `AGENT_GENDER` (`m` | `f`, predefinito `f` nel codice, `m` in `brand.defaults.json`). Il server le espone sull'oggetto `brand` (`brand.alAgent`, …) e `GET /api/config` aggiunge `brand.agentGender`; il web le inietta tutte in `useCopy`.

| Segnaposto | «Il Joker» | «Ada» (senza articolo) | Posizione |
|---|---|---|---|
| `{agentName}` | Il Joker | Ada | inizio frase, etichette (anche in maiuscolo: «CONSUMI {agentName}») |
| `{agentNameMid}` | il Joker | Ada | a metà frase («sono {agentNameMid}», «Contatta {agentNameMid}») |
| `{alAgent}` | al Joker | a Ada | «Scrivi {alAgent}» |
| `{delAgent}` | del Joker | di Ada | «Impostazioni {delAgent}» |
| `{conAgent}` | con il Joker | con Ada | «Chat {conAgent}» |
| `{agentO}` | o | a | desinenza: «attiv{agentO}», «riuscit{agentO}» |

La frase vocale e il prompt Telnyx usano `{{agent_name}}` (invariato) e `{{agent_name_mid}}`.

---

## 1. Accesso (UC25)

Gli stati di accesso sono separati dal flusso di prenotazione. La navigazione mobile resta quella persistente
(Prenota / Storico / Account).

### 1.1 Metodi

| Metodo | Disponibilità | Note |
|---|---|---|
| Email e password | sempre | password con argon2, riga in `auth_methods` |
| Google | **solo se `GOOGLE_OAUTH_CLIENT_ID` è configurato** | senza la variabile il pulsante non compare |
| Passkey (WebAuthn) | sempre; RP da `WEBAUTHN_RP_ID` | proposta facoltativa dopo il primo accesso (REG UX-01A) |

Regole comuni (REG UX-01, UX-01B, UX-01C):

- L'email non produce mai duplicati. Se l'email esiste e Google attesta la casella (`email_verified` più Gmail
  o Workspace con `hd`), Google viene collegato all'account esistente al primo accesso (decisione 2026-11-06,
  ticket Trello #15). Se l'email dell'account non era ancora verificata, la password viene tolta e le sessioni
  aperte chiuse: chi l'ha scelta non ha mai provato la casella (potrebbe aver pre-registrato un'email altrui);
  si ricrea da «Recupera l'accesso». Altrimenti l'accesso è rifiutato con un messaggio e si accede con email e
  password.
- Google è identificato dal suo `sub`, non dalla sola email. La risposta Google è validata dal backend
  (audience, scadenza, legame con il tentativo). Nome e immagine di Google sono dati di profilo, non una
  verifica anagrafica.
- Email Google: verificata senza OTP solo per Gmail o Workspace con `hd` attestato. In ogni altro caso si usa
  l'OTP di §2.1.
- Passkey: la conferma compare solo dopo il salvataggio riuscito. Non verifica l'email e non dà identità
  SPID/CIE. Nessun dato biometrico lascia il dispositivo. La proposta ha «Attiva passkey» e «Più tardi», non
  blocca l'onboarding e non ricompare a ogni visita dopo essere stata rimandata.
- Non si può rimuovere l'ultimo metodo di accesso senza un'alternativa utilizzabile. Collegare, rimuovere o
  modificare un metodo richiede una conferma con un metodo già affidabile, salvo il collegamento automatico di
  Google al primo accesso (sopra).
- Per chi nasce con Google non si mostra una password inesistente.
- Gli accessi successivi non ripetono OTP o SPID/CIE.

### 1.2 Schermate (copy del design verbatim)

**UC25 · Stato 1 · «Bentornato in campo.»**
Campi: «Email» (`luca@example.com`), «Password» (`••••••••••`). Link secondario:
«Password dimenticata? Recupera l'accesso.»

**UC25 · Stato 2 · «Recupera l'accesso»**
Testo: «Ti invieremo un link per scegliere una nuova password.» Campo «Email».
Conferma: «Controlla la tua email. Se il link non è più valido, ric…» (testo troncato nell'outline;
`TODO(copy:38:496)`, da completare con il mockup, senza inventare).
Errore sotto «Email» se l'email non è registrata: «Nessun account con questa email.» (decisione dell'utente,
non previsto dal design; `TODO(copy:app)`).

**UC25 · Stato 3 · «Controlla i dati»**
Testo: «Email o password non corrette. Riprova oppure recupera l'a…» (troncato; `TODO(copy:38:510)`).
Il messaggio è generico: non rivela se l'email esiste.

Errori di «Continua con Google» (il backend rimanda a `/accedi?error=<codice>`; non previsti dal design, `TODO(copy:app)`),
mostrati nel riquadro d'errore sopra il modulo: «Esiste già un account con questa email. Accedi con email e
password.» (`google_email_exists`); «Accesso con Google non riuscito. Riprova o accedi con email e password.»
(ogni altro `google_*`).

> L'outline di UC25 non mostra testi per «Continua con Google» né per la passkey. Sono pulsanti secondari
> sotto il modulo; le etichette si prendono dal mockup o da REG («Continua con Google», «Accedi più
> velocemente», «Attiva passkey», «Più tardi»), segnando `TODO(copy)` se il mockup non le ha.

### 1.3 Recupero password: link, non OTP

Il recupero password usa un **link via email** (UC25). È una funzione diversa dalla verifica email, che
resta OTP (§2.1). Non c'è conflitto.

- `POST /api/auth/password/forgot` risponde 404 `email_not_found` se l'email non è registrata, altrimenti invia il link. Motivo: la registrazione rivela già le email esistenti (409 `email_in_use`); il rate limit `strict` resta.
- Il link contiene un token casuale (32 byte, Base64URL); si salva solo l'hash SHA-256.
- Il token è monouso, vale 60 minuti e un nuovo invio invalida i precedenti. Lo scopo del token è separato
  da quello dell'OTP.
- `POST /api/auth/password/reset` imposta la nuova password, chiude le altre sessioni e non verifica l'email
  se non lo era già.
- Anche chi ha solo Google riceve il link: scegliendo la nuova password attiva email e password, perché il link
  prova il controllo della casella (decisione del 2026-11-06, ticket Trello #9).
- Se tutti i metodi sono indisponibili esiste un recupero assistito, la cui procedura operativa è da definire
  (REG UX-01C). Un indirizzo email dichiarato non basta mai a collegare un metodo.

---

## 2. Registrazione e verifiche (UC26)

### 2.1 Registrazione

**UC26 · Stato 1 · «La tua prossima partita.»**
Campi: «Nome» (`Luca Rossi`), «Email» (`luca@example.com`), «Password» (placeholder «Scegli una password»).
Consenso: «Accetta termini e informativa privacy per creare l'accou…» (troncato; `TODO(copy:38:548)`).

Il campo è «Nome»; lo «username» di REG è superato. Il consenso a termini e informativa è obbligatorio e
`consentAt` + versione dei testi si salvano sull'utente.

### 2.2 Le tre verifiche

**UC26 · Stato 2 · «Verifica il tuo profilo»**: un elenco di tre passi numerati.

| # | Titolo | Sottotitolo | Meccanismo |
|---|---|---|---|
| 1 | «Email verificata» | l'indirizzo (`luca@example.com`) | OTP via Resend |
| 2 | «Conferma il telefono» | «Inserisci il codice ricevuto» | OTP via Telnyx Verify |
| 3 | «Verifica identità» | «Completa SPID o CIE» | SPID o CIE |

Sotto l'elenco: campo «Codice» (`— — — — — —`) e il messaggio «Codice errato o scaduto? Puoi richiederne un altro.»

**1. Email, OTP via Resend** (REG UX-02)

- Codice di 6 cifre, valido 10 minuti, massimo 5 tentativi, 60 secondi di attesa fra un invio e l'altro,
  uso singolo. Pulsante di reinvio.
- Il codice è legato a utente, indirizzo e finalità (`email_verify`). Un reinvio o la correzione
  dell'indirizzo invalida i codici precedenti. Si salva solo l'hash.
- Persistente su DB (`verifications`), non in memoria come nella demo precedente.
- Cambiare l'email (D68): il vecchio indirizzo resta valido e verificato finché il nuovo non è confermato con il codice.

**2. Telefono, OTP via Telnyx Verify** (REG UX-03/04)

- Numero in formato E.164 normalizzato; distinguere «inserito» da «verificato». Lo stato diventa verificato
  solo alla conferma del codice, non quando Telnyx accetta l'invio.
- Un numero già verificato su un altro account è rifiutato senza rivelare quale.
- Limiti ai tentativi di invio e verifica. Il cambio numero richiede la conferma d'identità e una nuova verifica (D68).
- L'OTP telefonico resta necessario anche con SPID/CIE: i due requisiti hanno scopi diversi (possesso del
  recapito e identità personale).
- Il telefono verificato **non** collega WhatsApp (§6.1).
- Il dialog OTP è lo stesso componente in onboarding e in Account.

**3. Identità, SPID o CIE** (REG §7)

- Due opzioni equivalenti che producono lo **stesso stato** `identityVerified`. Ne basta una; il metodo
  (`SPID` o `CIE`) è solo un dettaglio informativo. Chi ha fatto SPID non deve rifare CIE e viceversa.
- Il codice fiscale **non** si conserva in chiaro. Si salva soltanto `HMAC(codiceFiscale, SPID_IDENTITY_SECRET)`
  come raccordo fra SPID e CIE e per l'unicità della persona. Nessun altro attributo non necessario, niente
  dati identificativi nei log o nel FE.
- Un hash già associato a un altro account è un conflitto: nessuna riassegnazione, recupero controllato.
- Il flusso SPID passa da `spid-adapter` (`SPID_BACKEND_URL`, `SPID_COMPLETE_URL`, `SPID_IDP_ENTITY_ID`);
  il ritorno è `/identity/spid/complete`, che collega l'identità alla **sessione utente** e rimanda al FE.
  Annullamento, errore o sessione scaduta riportano al wizard senza falsa verifica.
- La CIE segue lo stesso contratto con `method = CIE`. Non c'è nessun adapter CIE nel repo e il percorso simulato
  è stato rimosso (D13 bis): finché non esiste un adapter, il pulsante CIE non compare.
- Non usare ID transitori di sessione come identificativi permanenti.

**Salta (wizard).** Nel wizard di registrazione (`/verifiche`) il pulsante «Salta» si abilita appena il telefono è verificato
e porta a `/prenota`: email e identità si possono completare dopo, e vengono richieste quando si prenota (il gate
del §2.3 resta invariato). Dall'account (`/account/verifiche`, con il menu) l'elenco dei tre passi non ha «Salta» e
non mostra mai lo Stato 3 (F10 in `docs/00-decisioni.md`). Se la ricerca è stata interrotta da `verification_required`,
a verifiche complete si torna al modulo compilato.

**UC26 · Stato 3 · «Sei pronto a prenotare.»**
Testo: «Email, telefono e identità verificati. Racconta a Oriett…» → «Racconta a {agentName}…» (troncato;
`TODO(copy:38:602)`). Pulsante di ingresso alla chat.

### 2.3 Gate di prenotazione (UC01 Stato 2)

Il giocatore **può sempre parlare** con l'agente: chiedere informazioni, preparare una ricerca. Non può
**inviare una richiesta di prenotazione** (avviare la ricerca) finché non ha tutte e tre le verifiche
(`emailVerified && phoneVerified && identityVerified`).

- **UC01 · Stato 1**, giocatore pronto: menu «Chat / Calendario» (#30, D58); a chat vuota lo stato vuoto (#83) con
  l'illustrazione del libro mastro, occhiello «TU PENSA A GIOCARE», titolo «Che partita organizziamo?» e
  «Dimmi quando e dove. Ordiniamo i tuoi campi preferiti e li verifichiamo tutti insieme.», che sparisce
  appena il giocatore invia un messaggio e torna dopo «Nuova chat»; senza stato vuoto resta un h1 visibile solo
  agli screen reader, «Chat con {agentName}»; niente azioni rapide; composer «Scrivi a {agentName}…».
  **Scheda fissata (D54, #125):** in cima alla chat, sotto intestazione e menu, c'è l'ultima pratica di cui si è
  parlato: la ricerca attiva (anche avviata dal Calendario) oppure l'ultima prenotazione citata (non da un elenco) se
  prenotata o con problema segnalato e futura (se l'ultima citata è chiusa o annullata, vale la ricerca attiva). Barra chiusa di 56px con stato, titolo e freccia; aperta mostra le
  schede vive senza pulsanti di decisione, ognuna un collegamento alla ricerca o alla prenotazione (nessun pulsante sotto). Quando la pratica si
  chiude, o un'altra diventa l'ultima, esce. Nella cronologia, per ogni scheda (`booking:<id>`, solo per le schede di prenotazione vere: non per le proposte di un altro campo dopo un problema, o
  `search:<id>:<struttura>`) solo l'ultima occorrenza può restare intera; le precedenti, e anche l'ultima, di qualsiasi pratica (fissata o no) salvo una scelta ancora possibile, diventano righe di riferimento con lo stato di adesso («Vedi lo stato aggiornato»; con la verifica in corso una fascia leggera scorre sullo sfondo, `--motion-shimmer`). Restano intere le
  schede con pulsanti ancora usabili, quelle evento (motivo, domanda, campo di testo, conseguenze) e
  la scheda di accesso e «Prima di partire» (sempre intera, anche dopo la risposta). Gli elenchi di due o più prenotazioni sono righe a fisarmonica (il tocco apre la scheda intera sotto la riga, più righe insieme) e non fissano nulla. Le schede di prenotazione leggono lo stato da `["bookings"]`: un
  annullamento dalla pagina si vede anche in chat. Solo il giocatore che può prenotare; la chat del gestore non cambia.
- **UC01 · Stato 2**, giocatore non verificato: titolo «Completa il tuo accesso»; testo «Puoi parlare con
  {agentName}. Per inviare una prenotazione c…» (troncato; `TODO(copy:31:281)`); card di stato `Risultato /
  pending`; azione «Completa le verifiche»; composer «Chiedi informazioni a {agentName}…».
- «Completa le verifiche» apre il wizard con i soli passi mancanti. Non si ripetono passi già completati.
- Il wizard è un componente unico, riusato da registrazione, Account → Dati e sicurezza e gate di prenotazione.
- **Il rientro dalla verifica non invia nulla.** La bozza (preferenze già raccolte) viene conservata e il
  giocatore la riprende e la autorizza di sua mano (REG §4, §23: «Sessione scaduta: nuovo accesso e bozza
  ripresa, mai invio automatico»).
- Il controllo dei requisiti è **centralizzato nel backend**: `POST /api/searches` risponde `403
  verification_required` con l'elenco di ciò che manca. Lo stesso controllo vale per chat, Telegram e WhatsApp:
  nessun canale implementa condizioni proprie.

---

## 3. Account (UC24)

**UC24 · «Il tuo account»**, sottotitolo `Nome · Identità verificata` (es. «Bruno Aquino · Identità verificata»).

| Voce | Sottotitolo | Contenuto |
|---|---|---|
| Preferenze campi | «Ordine, esclusioni e modalità di prenotazione» | ordine globale, esclusioni, modalità auto (rimando a `01-flusso-prenotazione.md`, raggio 0-48 km) |
| La tua posizione | «Roma, Monteverde» | indirizzo abituale e raggio massimo: la schermata salva posizione e raggio insieme («Salva posizione predefinita») |
| Come ti contattiamo | «WhatsApp · canale principale» | apre la schermata Canali (§4) |
| Dati e sicurezza | «Profilo e verifiche» | profilo, stato di email/telefono/identità, metodi di accesso (Google, passkey, password), uscita |

- Email, telefono e identità sono mostrati come tre verifiche **separate**. Per l'identità si può mostrare il
  metodo usato (SPID o CIE).
- **Cambio di telefono ed email (D68):** «Cambia» accanto al recapito verificato → conferma d'identità (password, o codice
  sull'email attuale per chi ha solo Google; se quell'email non è verificata, conferma con Google) → nuovo recapito → codice. Le stesse regole valgono per il gestore.
- Non c'è una lista «Preferiti campi» nell'Account: la ricerca si precompila dall'ultima selezione compatibile.
- «Dati e sicurezza» gestisce anche Google (collega / scollega), passkey (nome, data di creazione, ultimo uso,
  aggiungi / rimuovi) ed email e password.
- Il blocco «Esplora il prototipo» (cambio ruolo) è stato rimosso insieme agli strumenti demo (D20). La voce
  «Note di progetto» **va rimossa** (`docs/00-decisioni.md`).

**Nessun wallet, credito, bonus o ricarica per il giocatore.** Decisione vincolante: il giocatore non ha
saldo né consumi nell'app. La voce «Crediti e ricariche» di REG §20 è eliminata e l'unicità del bonus
iniziale (REG §7.3) non esiste. Il progetto futuro è in `docs/futuro/` (WAL, BUD).

---

## 4. Canali del giocatore (UC24 «Canali giocatore»)

**Schermata «LE TUE COMUNICAZIONI»**: titolo «Il tuo agente, dove vuoi tu.» e sottotitolo «Scegli il tuo canale
preferito per gli aggiornamenti.» Tre card:

| Canale | Stato | Azione |
|---|---|---|
| WhatsApp | «Collegato», badge «✓ Canale principale» | (è già il principale) |
| Telegram | «Da collegare» | «Collega Telegram» |
| Email | «Collegato» | «Usa come principale» |

Regole:

- Esiste **un solo canale principale** (`channel_links.is_primary`, unico per utente). Cambiarlo vale per le
  notifiche successive e non modifica snapshot né autorizzazioni già registrate.
- **Gli avvisi di una ricerca restano nel canale da cui è partita (D66).** Se la ricerca nasce in una chat
  WhatsApp o Telegram che non è il principale, opzioni, conferma, problemi e spostamenti di quella ricerca e della
  sua prenotazione arrivano lì (e nella sua cronologia), non sul principale. Se quel canale non è più collegato
  vale il principale. Gli avvisi di piano vanno sempre sul principale.
- **Stato della ricerca su Telegram (D70).** Per una ricerca avviata dalla chat Telegram il server manda, dopo la risposta
  dell'agente, un solo messaggio con una riga per struttura e lo modifica sul posto a ogni cambio, fino alla chiusura.
  Un primo invio non riuscito per un errore temporaneo si ritenta finché c'è una struttura in attesa.
  WhatsApp e PWA non lo hanno; gli avvisi di D66 restano com'erano.
- Un canale è selezionabile come principale **solo se è collegato**. Prima compare l'azione di collegamento.
- Il canale email si collega da solo, non principale, quando l'email diventa verificata (D69). Prima la card dice
  «Da verificare» e porta a «Dati e sicurezza». «Collega Email» compare solo a chi ha scollegato il canale. Le risposte per email non fanno parte della demo:
  l'email invia comunicazioni, non è una chat con l'agente.
- Scollegare un canale (con conferma) non cancella account, storico o altri canali. Se si scollega il
  principale, il primo canale collegato rimasto diventa principale.
- Il cambio del telefono scollega WhatsApp (D68); al cambio dell'email il canale Email passa al nuovo indirizzo e
  resta principale se lo era (D69). Telegram resta.
- **Web Push è sempre attivo, in aggiunta al canale principale** (unica eccezione, D53: le verifiche e le richieste di
  spostamento al gestore con canale principale WhatsApp o Telegram vanno prima in push, e il messaggio parte solo se
  nessun dispositivo conferma la ricezione entro `GESTORE_PUSH_ACK_SECONDS`). Non è una card e non compare in UC24. Il
  permesso del browser si chiede **all'avvio della prima ricerca** (non al login) e la subscription è salvata
  in `push_subscriptions`. Se il permesso è negato, le notifiche continuano sul canale principale e nella PWA
  via SSE. Per il **gestore** le push si attivano da Account → Canali e notifiche → «Questo dispositivo» (D4, D42) e
  la subscription del browser si toglie al logout; il giocatore non cambia.
- **Nessuna telefonata al giocatore** (D14), con un'unica eccezione (D29, S7): la chiamata di ripiego per una richiesta di spostamento del gestore a cui non ha risposto (09-21, sul suo telefono). La voce Telnyx è riservata alle strutture. Se un canale non è
  raggiungibile si usano la PWA e le alternative già autorizzate, senza cascata.
- I contatti del gestore usano binding separati; un collegamento giocatore non completa mai un binding
  struttura e viceversa. Il gestore è comunque un `user` e riusa gli stessi servizi di link.

---

### 4.1 Piani e canali (D61, Trello #115; pagamenti reali D62, Trello #116)

- Il giocatore ha un piano: **prova** (giorni decisi dall'admin), poi **Free** o **Completo** (a pagamento con Stripe, D62). **WhatsApp è disponibile solo in prova e nel Completo**; Free usa app, push e Telegram (`GET /api/me/plan`, `plan: trial|free|paid`, `whatsappIncluded`).
- Con piano Free la card WhatsApp dei canali mostra «Compreso nel piano Completo» e «Vedi i piani» (`/account/piano`) al posto del collegamento; se WhatsApp era già collegato, il collegamento resta ma senza «Collegato» né «Usa come principale». L'API espone `planExcluded`, separato da `available`.
- Il codice di collegamento WhatsApp e le API di collegamento e di scelta del principale rispondono **403 `plan_required`** a un giocatore Free. Un messaggio WhatsApp in ingresso da Free riceve un testo fisso con i link; l'uscita non si risolve mai su WhatsApp.
- **Fine della prova** (giro orario): Free con un solo avviso finale; se il principale era WhatsApp diventa Telegram (se collegato) o l'app, senza revocare il collegamento. L'avviso è libero su WhatsApp con la finestra di 24 ore aperta; a finestra chiusa parte comunque su WhatsApp con il template `player_trial_ended` (proposto come Utility, Marketing se Meta lo rifiuta: il codice non dipende dalla categoria; senza bottoni: nome, servizio, nuovo canale, link al piano; `TELNYX_WA_TEMPLATE_TRIAL_ENDED`) se è configurato, altrimenti sul nuovo principale; push sempre.

- **Pagamento reale (D62).** «Passa a Completo» apre **Stripe Checkout** (`POST /api/billing/checkout`, `plan: player`); «Gestisci pagamento e ricevute», «Riattiva il rinnovo» e «Aggiorna il pagamento» aprono il portale (`POST /api/billing/portal`). Si torna su `/account/piano?esito=ok|annullato`. Il piano cambia quando arriva il **webhook** di Stripe: abbonamento attivo (anche `past_due`: Stripe riprova, l'accesso resta e la pagina mostra «Aggiorna il pagamento») = Completo; abbonamento terminato = Free, con WhatsApp declassato come a fine prova e un avviso (push e canale principale; su WhatsApp solo con la finestra di 24 ore aperta). Pagare durante la prova la chiude. Il mancato pagamento manda un avviso per fattura; un cambio di prezzo dell'admin vale dal rinnovo successivo, con un avviso. `GET /api/me/plan` espone `billing: {available, subscription: {status, currentPeriodEnd, cancelAtPeriodEnd} | null}`. Senza chiavi Stripe `available` è `false` e i piani restano manuali.

## 5. Linking Telegram

Codice da riusare e persistere: `server/services/telegram-link.js` (`createLink`, `completeLink`, `getLink`,
`findUserByTelegramId`, oggi con `Map` in memoria) e `server/routes/telegram.js`.

### 5.1 Stati e flusso

`pending → claimed → completed`, con uscite `expired` e `cancelled`.

1. **Richiesta.** La PWA autenticata chiama `POST /api/me/channels/telegram/link`. Il backend ricava `userId`
   dalla sessione (mai dal client), rifiuta se esiste un link attivo, invalida le richieste precedenti, genera
   `crypto.randomBytes(32)` in Base64URL, salva solo l'hash SHA-256 e risponde
   `{ status: "pending", url: "https://t.me/<bot>?start=TOKEN", expiresInSeconds: 600 }`.
2. **Claim.** L'utente apre il deep link e preme Avvia; Telegram invia `/start TOKEN` al webhook. Il webhook:
   verifica `X-Telegram-Bot-Api-Secret-Token`, accetta solo chat private, prende l'ID da `message.from.id`
   (mai dal testo), cerca per hash una richiesta valida, controlla che quell'ID Telegram non sia già di un
   altro utente e porta la richiesta a `claimed`. **Non crea il link definitivo.** Risposta del bot:
   «Richiesta ricevuta! Torna su {serviceName} per confermare il collegamento.» Il comando è intercettato
   prima dell'orchestratore.
3. **Conferma nella PWA.** `GET /api/me/channels/telegram/link` restituisce `claimed` con nome o `@username`.
   La PWA chiede «Collega questo account Telegram?» con «Conferma collegamento» e «Annulla».
   `POST /api/me/channels/telegram/link/confirm` ricontrolla sessione, scadenza e conflitti, crea il link e
   porta la richiesta a `completed`, in transazione e senza chiamate esterne all'interno.
4. **Attivazione.** La PWA mostra «Telegram collegato»; il bot può inviare un messaggio di benvenuto, ma la
   conferma non dipende dal suo successo.

### 5.2 Demo = produzione

In ogni ambiente **la conferma nella PWA è obbligatoria**: niente scorciatoia che salti
`claimed → completed`. Senza `TELEGRAM_BOT_TOKEN` il canale Telegram non compare nella UI (non viene simulato).
Gli endpoint `/demo/telegram/*` con `X-Demo-Secret` non esistono più; `TELEGRAM_LINK_REQUIRE_CONFIRMATION`
resta sempre `true`.

### 5.3 Sicurezza

- Token: 10 minuti (`TELEGRAM_LINK_TTL_SECONDS=600`), mai nei log né nelle risposte di stato, invalidato da
  conferma, annullamento o nuova richiesta. Rate limit su generazione e richieste.
- Un soggetto che ottiene il link può fare il claim ma non completare: serve la sessione del proprietario,
  che vede quale account sta per collegare e può annullare.
- Concorrenza: aggiornamenti condizionali e indici univoci parziali sui link attivi, `(provider, user_id)` e
  `(provider, service_channel_id, external_user_id)`. Coperti: doppia generazione, due account sullo stesso
  link, doppio clic sulla conferma, webhook duplicati (dedupe per `update_id`), conferma alla scadenza.
- Disconnessione: `DELETE /api/me/channels/telegram` con conferma; disattiva il link, invalida le richieste
  pendenti, scrive l'audit. Non cancella prenotazioni né altri canali.
- Gli ID Telegram sono stringhe.

---

## 6. Linking WhatsApp (Telnyx)

Codice da riusare e persistere: `server/services/whatsapp-link.js` (`createLink`, `completeLink`,
`findUserByWhatsApp`, oggi in memoria) e la route Telnyx esistente. Wazzup è eliminato.

### 6.1 Challenge

1. La PWA autenticata chiama `POST /api/me/channels/whatsapp/link`. Il server applica rate limit, controlla i
   conflitti, **invalida le challenge pendenti** e restituisce il codice una sola volta.
2. Il codice ha formato `DM-WA-…` (prefisso fisso; il suffisso è casuale, da RNG crittografico, Base32 di
   almeno 16 caratteri raggruppati). Il prefisso `DM-WA-` è un identificatore tecnico e non è copy visibile.
3. Vale **10 minuti**. Si salva solo `code_hash` (HMAC con segreto server). Il controllo di `expires_at` è
   sempre esplicito: un eventuale TTL del DB serve solo alla pulizia.
4. La risposta include il link `wa.me/<numero business>?text=<codice>` con il testo precompilato. Aprire il
   link **non** completa il processo: serve l'invio del messaggio.
5. Il telefono verificato con Telnyx Verify **non** collega WhatsApp.

### 6.2 Webhook inbound

1. Verifica della firma **Ed25519** sul raw body (`telnyx-signature-ed25519`, `telnyx-timestamp`, chiave
   `TELNYX_PUBLIC_KEY`) con controllo anti-replay. Nessun fallback senza autenticazione. Il modulo di verifica
   è uno solo, condiviso con voce e Verify.
2. Controllo del numero business destinatario e normalizzazione del mittente in E.164. Nome o testo non
   autorizzano nulla.
3. **Dedupe** per `event_id` e per messaggio logico: lo stesso messaggio può arrivare da due feed con ID
   evento diversi e non deve produrre due effetti.
4. Gli `echo`, gli stati di consegna e il lifecycle non avviano mai l'agente.
5. Se il testo corrisponde a una challenge, il comando è intercettato **prima dell'agente**. Si verificano
   hash, scadenza, stato e account. In un'unica transazione si crea il link e si consuma la challenge; un
   retry dà lo stesso esito e nessun nuovo link.
6. Il codice non va mai all'agente, ai log o alla reportistica.
7. Stati: `pending → used | expired | revoked`. Link già attivo per lo stesso utente: esito idempotente. Link
   di un altro utente: conflitto, nessuna riassegnazione.
8. La conferma al giocatore parte dall'outbox; se fallisce, il link resta valido. La PWA legge lo stato
   persistente (`GET /api/me/channels/whatsapp/link`) e mostra «Collegato».

**Manutenzione (D59, Trello #130).** Con la manutenzione dei giocatori accesa, un messaggio WhatsApp o Telegram (testo o tocco su un bottone) di un giocatore collegato riceve un testo fisso («{serviceName} è in manutenzione: per ora non posso risponderti. Le tue prenotazioni restano valide. Riprova tra poco.») prima di qualunque tocco, campo scritto o agente; lo stesso un mittente sconosciuto (vale come giocatore), al posto dell'invito a collegare l'account. Il codice di collegamento resta gestito. La finestra di 24 ore si apre come sempre. Le notifiche in uscita continuano.

### 6.3 Invio e finestra di 24 ore

- Invio con l'API WhatsApp di Telnyx (`POST /v2/messages/whatsapp`), chiave solo server. `queued` non prova
  la consegna; dopo un timeout si riconcilia prima di reinviare.
- Fuori dalla finestra di assistenza di 24 ore sono ammessi solo i **template approvati** e i consensi
  applicabili. Se non esiste un invio consentito, la decisione resta nella PWA (e nel Web Push) e la ricerca
  non resta bloccata in attesa. Nessun invio libero forzato fuori finestra.
- La finestra è tracciata per numero in `channel_links.last_inbound_at` (D36), aggiornata solo dai messaggi
  ricevuti dal contatto. Il dispatcher invia il messaggio libero se l'ultimo messaggio ricevuto è più recente di
  24 ore meno `WA_WINDOW_MARGIN_MINUTES` (default 15), il template approvato altrimenti o se la data non c'è.
- Disconnessione: `DELETE /api/me/channels/whatsapp`, stessa semantica di Telegram. Un provider disconnesso
  (trasporto) è uno stato diverso da un link revocato.
- Template dei giocatori: gli avvisi avviati da noi partono come template Meta approvati (Utility, `it`) quando la variabile è impostata, con gli stessi dati del messaggio di sessione; senza variabile parte il messaggio di sessione. `prenotazione_confermata` (`TELNYX_WA_TEMPLATE_BOOKED`, `player.booked`, nessun bottone); `campo_disponibile` (`TELNYX_WA_TEMPLATE_OPTION`, `player.option_available`): «Sì, prenota» prenota quella proposta, «No, continua» la rifiuta; `proposta_orario_alternativo` (`TELNYX_WA_TEMPLATE_OPTION_ALTERNATIVE`, `player.option_available` con `alternativeTo`, Trello #126; Utility, nessun bottone, si risponde scrivendo sì/no; corpo «Aggiornamento sulla tua ricerca: alle {{1}}, l'orario che avevi chiesto, la struttura non ha campi liberi e propone un altro orario. Campo: {{2}} Orario proposto: {{3}} Il campo non è ancora prenotato. Rispondi sì per prenotarlo oppure no per continuare la ricerca.»; senza variabile vale il modello delle opzioni); `problema_prenotazione` (`TELNYX_WA_TEMPLATE_CONFLICT`, `player.conflict` con alternative, motivo = testo scritto dal gestore, altrimenti «Già occupato» / «Altro»): «Sì, cerca» chiede le alternative, «No, grazie» annulla la prenotazione (il corpo del template Meta non contiene la frase «Se rispondi no, la prenotazione viene annullata.»: l'annullamento è confermato dalla risposta di sessione «Prenotazione annullata. Vuoi riprovare con un altro orario?»); `prenotazione_annullata` (`TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED`, `player.conflict` senza alternative: la prenotazione è già annullata, nessun bottone); `comunicazione_prenotazione` (`TELNYX_WA_TEMPLATE_BOOKING_NOTE`, `player.booking_note`: avviso della struttura che non annulla la prenotazione; Utility, nessun bottone; corpo «Comunicazione della struttura per la prenotazione {{1}}. Campo: {{2}} Quando: {{3}} Messaggio: {{4}} La prenotazione resta valida. Per variazioni rispondi a questo messaggio.»; senza variabile, o se Meta rifiuta il template, una volta il messaggio di sessione); `nessuna_disponibilita` (`TELNYX_WA_TEMPLATE_EXHAUSTED`, `player.search_exhausted`): «Sì, riproviamo» riparte con l'agente. **Da S8 (D30) i bottoni citati qui valgono solo per i template storici ancora approvati con bottoni; i template nuovi (`esito_ricerca_campo_v2`, `problema_prenotazione_v2`, `nessuna_disponibilita_v2`, `prenotazione_annullata_v2`) non ne hanno e si risponde scrivendo. Fanno eccezione (Trello #93, fase 2b, D30) i template fuori finestra che pongono una domanda sì/no: `prenotazione_annullata_riprova` (`TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY`, chiave `conflictCancelledRetry`: «Sì, cerca» esegue `retry_search`, «No, grazie» `retry_skip`; payload `prt:<bookingId>:y|n`, validi finché l'offerta è aperta e la prenotazione è del giocatore) e `richiesta_spostamento_giocatore_nota` (`TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER`, chiave `moveRequestPlayer`, 6 variabili con il messaggio come sesta, «nessuna» se manca; env vuota = nessun template, mai quello del gestore, vale il messaggio di sessione: «Sì, va bene» accetta, «No, resta così» rifiuta; payload `pmv:<requestId>:y|n`, validi finché la richiesta è della struttura, in attesa e sulla prenotazione del giocatore). Il tocco su «Sì, va bene» è la conferma di `moveans:<id>:accept`. I payload partono solo se la chiave è in `TELNYX_WA_TEMPLATE_BUTTON_KEYS` (non nel predefinito: si aggiunge dopo l'approvazione di Meta); un tocco fuori sede risponde «Questa proposta non è più attiva.»** Il tocco di un bottone è una risposta dell'utente all'agente (stesso turno di un messaggio scritto, con controllo che la proposta sia sua) e, dove c'è un comando, lo esegue in modo deterministico con chiave di idempotenza `wa:btn:<messageId>`. Il «Motivo» del problema segnalato (`problema_prenotazione`, `prenotazione_annullata`) è sempre il testo scritto dal gestore; «Altro» arriva sempre accompagnato dal suo testo, mai da solo.
- Annullamento della struttura (Trello #79/#80, D27): `player.conflict` con stage `cancelled` usa il template `prenotazione_annullata` (`TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED`, codice, luogo, slot, motivo; nessun bottone). Il testo di sessione aggiunge «Vuoi che cerchi un altro campo alla stessa ora? Rispondimi sì.» se la ricerca d'origine aveva altre strutture; a finestra aperta è un solo messaggio libero che la contiene già; a finestra chiusa la porta solo il template con la domanda nel corpo (`TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY`), mentre il template a corpo fisso parte senza offerta (resta in pagina; la cronologia della chat non la registra e il «sì» non arma `retry_search`). Con il template a corpo fisso la frase segue come messaggio di sessione solo se il messaggio libero a finestra aperta è stato rifiutato (D36). Nella cronologia della chat l'avviso registra un'azione «sì» silenziosa: un «sì» scritto fa chiamare {alAgent} `retry_search` (nuova ricerca, stesso orario, strutture d'origine meno quella). Nella PWA la scheda ha «Cerca un altro campo» / «No, grazie».
- Annullamento del giocatore (Trello #79, D26): il giocatore annulla dalla pagina della prenotazione o {conAgent} (scheda con «Annulla la prenotazione» / «No, la tengo», solo dopo conferma esplicita; risposta «Prenotazione annullata. Ho avvisato la struttura.»). Al **gestore** arriva `gestore.booking_cancelled`: template Utility `annullamento_prenotazione` (`TELNYX_WA_TEMPLATE_BOOKING_CANCELLED`, nessun bottone; parametri codice, luogo, slot, giocatore), con template rifiutato un messaggio di sessione («Prenotazione annullata dal giocatore {code} / Campo / Quando / Giocatore / L'orario è di nuovo disponibile in calendario.») e poi la cascata WhatsApp → Telegram → email. Se il gestore ha il **telefono** come canale principale non resta solo nella PWA: riceve una **chiamata informativa** (`call_mode = booking_cancelled`, senza tool) con lo stesso ritardo minimo e le stesse richiamate dell'avviso di prenotazione, ma dentro le fasce di chiamata della struttura. Il giocatore non è mai chiamato, **salvo** per lo spostamento chiesto dal gestore: riceve `player.move_request` (template `richiesta_spostamento`, nessun bottone; WhatsApp/Telegram/PWA con push; si risponde con «sì»/«no» scritti, dalla pagina o a voce) e, se tace per `GESTORE_CHECK_FALLBACK_MINUTES`, una **chiamata** sul suo telefono (09-21 Europe/Rome, richiamate come per il gestore, mai oltre la scadenza); le richieste del giocatore verso la struttura non cambiano. Se la proposta gli era arrivata e la struttura la ritira, il nuovo orario non è più libero o la proposta scade senza risposta, riceve `player.move_result` (`requestedBy: "gestore"`, esiti `withdrawn` / `unavailable` / `expired`; template `esito_spostamento`, nella PWA le azioni «Accetta lo spostamento» / «Rifiuta» di quella proposta non valgono più): la prenotazione resta com'è.

---

### 6.4 Contesto della chat del giocatore (S4)

- Ogni avviso al giocatore (`player.booked`, `option_available`, `search_exhausted`, `conflict`, `booking_note`) entra nella cronologia della **PWA** e della chat **WhatsApp/Telegram su cui è davvero arrivato** (la chat si crea se manca). Anche `player.option_lost` si registra: nota per il modello e `lastNotice`, ritiro delle azioni «sì»/«no» di quella proposta, nessun nuovo messaggio nella PWA. Il modello lo vede come memoria della conversazione OpenAI (solo dentro l'operazione del dispatcher) oppure come nota.
- `scope.lastNotice` dice a cosa risponde il prossimo messaggio. Sui canali testuali le azioni silenziose rendono valido un «sì»/«no» scritto senza bottoni: `option_available` → `option_accept` / `option_decline` (il «sì» è la conferma esplicita), `conflict` con alternative (righe esistenti) → `alt_request` / `alt_decline`, offerta «cerca un altro campo» → `retry_search`.
- **Senza bottoni in uscita (S8, D30):** i messaggi al giocatore non hanno bottoni e si risponde scrivendo. Testi di sessione, colloquiali e in prima persona (D37): opzione trovata «Ho trovato un campo libero!» e «Lo prenotiamo? Dimmi sì, oppure no e continuo a cercare.»; problema con alternative «Dimmi sì o no.»; opzione scaduta «Se vuoi che cerchi ancora, scrivimelo.»; nessuna disponibilità «Non ho trovato campi liberi per la tua ricerca, purtroppo. Se vuoi riproviamo con un altro orario: scrivimelo.»; annullamento della struttura «Dimmi sì e parto.» (con il template `prenotazione_annullata_v2`, `TELNYX_WA_TEMPLATE_CONFLICT_CANCELLED_RETRY`, la domanda è nel corpo e non segue altro messaggio; con l'env vuota resta `prenotazione_annullata` più il messaggio di sessione). Nell'email gli inviti a rispondere diventano «Apri l'app per …». La chiave `check` parte sempre con i suoi bottoni; `TELNYX_WA_TEMPLATE_BUTTON_KEYS` vuoto = nessuna chiave; un template rifiutato con i payload è ritentato una volta senza. `TELNYX_WA_TEMPLATE_BUTTON_KEYS` (predefinito `check,notice,option,conflict,exhausted`) elenca i template ancora approvati con bottoni: solo per quelle chiavi si inviano i payload `pop:`/`pcf:`/`pex:`; quando l'env punta al template nuovo senza bottoni si toglie la chiave. Gli handler dei tocchi restano per i messaggi già consegnati. Il «sì»/«no» scritto funziona per tutti i casi tramite le azioni silenziose. Le scelte nei messaggi della chat (schede, alternative, annullamento) non hanno numeri: si risponde a parole e il codice esegue solo forme esatte (un «sì»/«no» secco su una sola azione fresca, l'etichetta intera, il solo nome della scheda, un ordinale esatto); un «no» che annulla vuole «no», «no grazie» o l'etichetta; il resto va al modello. Dopo «non più disponibile» le altre schede si scelgono solo per nome. Vedi D37.
- Il prompt elenca le prenotazioni attive o appena iniziate (max 5: codice, luogo, orario, stato, avvisi della struttura, offerta di un altro campo) e la riga «Ultimo avviso in questa chat». Gli strumenti sulle prenotazioni senza codice usano la prenotazione dell'ultimo avviso (meno di 48 ore), poi l'unica candidata, poi chiedono quale.

### 6.4b Una sola memoria per tutti i canali (Trello #160, D76)

- {agentNameMid} ha **una memoria per persona e ruolo**, usata da app, WhatsApp e Telegram (una sola conversazione OpenAI, tabella `agent_memories`). I messaggi visibili, la bozza, il riepilogo, i pulsanti e le azioni restano di ogni chat: una richiesta iniziata su WhatsApp si può continuare nell'app, ma un riepilogo o una proposta mostrati su un canale **non valgono su un altro**; un «sì» vale solo nella chat in cui è stata fatta la domanda. Altrove {agentNameMid} ricostruisce i dati dalla memoria e mostra un riepilogo nuovo.
- Quando la persona cambia canale entra nella memoria un breve segno di sistema («Da qui la persona scrive da WhatsApp»): «quella sopra» e «la seconda» valgono solo per ciò che è stato mostrato dopo l'ultimo segno. La prima volta si registra soltanto il canale.
- I turni della stessa persona su canali diversi si mettono in fila (uno alla volta): un messaggio su un canale aspetta la fine del turno in corso sull'altro.
- **Note per il modello**: quelle generali (esiti di azioni, avvisi) le legge una volta sola il primo turno col modello, da qualunque chat; quelle legate a una chat (conferma di annullamento armata, «Segnala variazione», motivo chiesto dopo «Altro», «c'era in sospeso», ciò che un avviso dice solo per quel canale) le legge solo quella. Un avviso arrivato su due canali compare nelle due cronologie ma entra una sola volta nella memoria (`notice_keys`).
- **`/nuova`** (comando o pulsante dell'app) azzera la memoria per tutti i canali; i messaggi si cancellano solo nella chat in cui è chiesto. La conferma lo dice.
- Un numero WhatsApp o una chat Telegram ricollegati a un altro account: la chat passa al nuovo, con messaggi e stato vuoti; la memoria di ciascuno resta sua. Il recupero di un account non verificato (D74) azzera la memoria e svuota le chat, anche di ciò che scrive un turno ancora in corso in quel momento.
- Se la conversazione OpenAI non esiste più (404) o è rimasta con una chiamata di strumento senza risposta, la memoria si butta e il turno si ritenta una sola volta con una conversazione nuova (mai se uno strumento è già stato eseguito). Se il turno finisce per giri esauriti, i risultati degli ultimi strumenti si salvano nella conversazione.
- Le telefonate (voce su ElevenLabs) hanno una memoria propria e restano fuori.

### 6.5 Pulizia della chat all'orario della partita (S5)

All'orario di una partita (prenotazione o ricerca finita senza prenotazione) {agentNameMid} dimentica quella sessione: le azioni in sospeso e le proposte di quella partita escono sempre dalle chat del giocatore; memoria e note si azzerano quando tutte le chat della persona sono quiete (D76; 15 minuti senza attività), altrimenti al primo sweep utile. La cronologia della PWA si svuota come con `/nuova` solo se il giocatore non ha altro di attivo (nessuna ricerca in corso, nessuna prenotazione futura attiva). Su WhatsApp/Telegram i messaggi nel telefono restano: si cancellano la nostra copia e la memoria. Dettaglio in `01-flusso-prenotazione.md` §8.1.

## 7. Modello dati e API (contratto)

### 7.1 Tabelle (Postgres, Drizzle)

| Tabella | Campi principali |
|---|---|
| `users` | `id`, `role` (`player` \| `gestore`), `name`, `email` (unica, minuscola), `email_verified_at`, `phone_e164`, `phone_verified_at`, `identity_verified_at`, `identity_method` (`SPID` \| `CIE`), `identity_hash`, `terms_accepted_at`, `terms_version`, `created_at` |
| `auth_methods` | `id`, `user_id`, `type` (`password` \| `google` \| `passkey`), `password_hash` (argon2), `google_sub`, `credential_id`, `public_key`, `counter`, `transports`, `label`, `created_at`, `last_used_at`. Indici unici su `google_sub` e `credential_id` |
| `sessions` | `id` (hash del cookie), `user_id`, `created_at`, `expires_at`, `last_seen_at`, `user_agent` |
| `verifications` | `id`, `user_id`, `kind` (`email_otp` \| `phone_otp` \| `identity` \| `password_reset` \| `webauthn_challenge`), `target`, `code_hash`, `attempts`, `max_attempts`, `expires_at`, `consumed_at`, `last_sent_at`, `method`, `meta` |
| `channel_links` | `id`, `user_id`, `provider` (`telegram` \| `whatsapp` \| `email`), `status`, `external_user_id`, `chat_id`, `service_channel_id`, `is_primary`, `linked_at`, `revoked_at`. Unici parziali sui link `active`: `(provider, user_id)` e `(provider, service_channel_id, external_user_id)`; unico parziale su `(user_id) WHERE is_primary` |
| `channel_link_requests` | `id`, `user_id`, `provider`, `status` (`pending` \| `claimed` \| `completed` \| `expired` \| `cancelled`; per WhatsApp `used`/`revoked`), `token_hash` o `code_hash`, `claimed_external_id`, `claimed_display`, `expires_at`, `consumed_at`, `attempt_count` |
| `push_subscriptions` | `id`, `user_id`, `endpoint` (unico), `p256dh`, `auth`, `user_agent`, `created_at`, `last_ok_at`, `last_alert_sent_at`, `last_ack_at` (D53: ultima push da confermare inviata e ultima confermata dal dispositivo) |
| `channel_events` | dedupe e audit: `provider`, `event_id` (unico per provider), `received_at`, `kind` |

`identityVerified` è derivato da `identity_verified_at IS NOT NULL`. `identity_hash` è
`HMAC-SHA256(codiceFiscale, SPID_IDENTITY_SECRET)` con indice unico. Nessun codice, token o numero completo nei
log; gli audit registrano solo l'evento e un motivo sintetico.

### 7.2 Endpoint

Tutti sotto `/api`, sessione via cookie `HttpOnly` con `SameSite` da `COOKIE_SAMESITE`; CSRF per le mutazioni;
rate limit su ogni invio e verifica di codice.

**Sessione e profilo**

- `GET /api/config`: nomi di brand e agente, flag (`googleEnabled`, `FEATURE_*`), `APP_MODE` (dev, staging, production).
- `GET /api/me`: profilo e flag `emailVerified`, `phoneVerified`, `identityVerified`, `identityMethod`,
  `canBook`, canali collegati, metodi di accesso.
- `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout`

**Password**

- `POST /api/auth/password/forgot` · `POST /api/auth/password/reset` (link, §1.3)

**Verifica email e telefono (OTP)**

- `POST /api/auth/email/otp/request` · `POST /api/auth/email/otp/verify`
- `POST /api/auth/phone/otp/request` · `POST /api/auth/phone/otp/verify`

**Identità**

- `GET /identity/spid/start` · `GET /identity/spid/complete` (ritorno dall'adapter)
- Percorso CIE con lo stesso contratto: `/identity/cie/start`, `/identity/cie/complete`.

**Google e passkey**

- `GET /api/auth/google/start` · `GET /api/auth/google/callback` (montati solo se `GOOGLE_OAUTH_CLIENT_ID`)
- `POST /api/auth/passkey/register/options` · `POST /api/auth/passkey/register/verify`
- `POST /api/auth/passkey/login/options` · `POST /api/auth/passkey/login/verify`
- `GET /api/me/auth-methods` · `DELETE /api/me/auth-methods/:id`

**Canali**

- `GET /api/me/channels`: stato dei tre canali e canale principale.
- `PUT /api/me/channels/primary`: `{ provider }`; rifiuta se il canale non è collegato.
- `POST /api/me/channels/telegram/link` · `GET …/telegram/link` · `POST …/telegram/link/confirm` ·
  `POST …/telegram/link/cancel` · `DELETE /api/me/channels/telegram`
- `POST /api/me/channels/whatsapp/link` · `GET …/whatsapp/link` · `DELETE /api/me/channels/whatsapp`
- `POST /api/me/push-subscriptions` · `DELETE /api/me/push-subscriptions` (corpo `{ endpoint }`)
- `POST /api/me/push-subscriptions/status` (corpo `{ endpoint }`): `{ known, stale, lastAlertSentAt, lastAckAt }` (D53).
- `POST /api/push/ack?t=<token>` (senza cookie, sempre 204): conferma di ricezione dal service worker (D53).
- `POST /api/gestore/alerts/ack?kind=check|move&id=` (sessione del gestore): conferma dalla pagina visibile (D53).

**Webhook**

- `POST /webhooks/telegram` (secret header, dedupe `update_id`)
- `POST /webhooks/telnyx-whatsapp` (firma Ed25519, dedupe)

### 7.3 Variabili d'ambiente coinvolte

`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`, `WEBAUTHN_RP_ID`, `SESSION_SECRET`, `COOKIE_DOMAIN`,
`COOKIE_SAMESITE`, `RESEND_*`, `TELNYX_*` (Verify, WhatsApp, `TELNYX_PUBLIC_KEY`), `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_LINK_TTL_SECONDS`, `SPID_*`
(`SPID_IDENTITY_SECRET`, `SPID_BACKEND_URL`, `SPID_COMPLETE_URL`, `SPID_IDP_ENTITY_ID`),
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `GESTORE_PUSH_ACK_SECONDS` (D53). Le chiavi dei provider obbligatori servono in ogni
ambiente (elenco in `04-architettura-ambienti.md`); Telegram e Google sono facoltativi e, senza variabili, il
canale o il pulsante non compare. Nessun provider è simulato.

---

## 8. Criteri di accettazione

**Accesso e recupero**
- [ ] Login con email e password; errore generico «Controlla i dati» che non rivela l'esistenza dell'email.
- [ ] «Continua con Google» compare solo con `GOOGLE_OAUTH_CLIENT_ID`; con una email già esistente non crea un
      duplicato né fonde in automatico.
- [ ] Registrazione e login con passkey; nessun dato biometrico salvato; l'ultimo metodo non è rimovibile.
- [ ] «Password dimenticata?» invia un **link**; token monouso, scadenza 60 minuti, risposta identica per
      email inesistente.

**Verifiche**
- [ ] OTP email: 6 cifre, 10 minuti, 5 tentativi, 60 s fra i reinvii, uso singolo, reinvio che invalida il
      precedente; persistito su DB.
- [ ] OTP telefono via Telnyx Verify; `phoneVerified` solo dopo conferma del codice; numero duplicato rifiutato.
- [ ] SPID o CIE producono lo stesso `identityVerified`; ne basta uno; salvato solo l'HMAC del codice fiscale.
- [ ] Lo stesso codice fiscale su un secondo account è un conflitto.
- [ ] Un utente senza tutte e tre le verifiche vede «Completa il tuo accesso», può chattare e riceve `403
      verification_required` su `POST /api/searches` da qualunque canale.
- [ ] Il rientro dal wizard **non** invia alcuna richiesta; la bozza è conservata.
- [ ] Il wizard non ripete i passi completati.

**Account**
- [ ] Le quattro voci di UC24 con i testi del design; nessun wallet, credito o bonus; «Note di progetto» assente.
- [ ] Email, telefono e identità visibili come tre stati distinti.

**Canali**
- [ ] I tre canali con gli stati «Collegato» / «Da collegare»; un solo principale; «Usa come principale»
      disponibile solo per i canali collegati.
- [ ] Web Push attivo in aggiunta; permesso richiesto all'avvio della prima ricerca; nessuna card in UC24.
- [ ] Nessuna chiamata telefonica al giocatore in alcun percorso, tranne il ripiego di una richiesta di spostamento del gestore rimasta senza risposta (D29, S7).
- [ ] Telegram: `pending → claimed → completed`; senza conferma nella PWA il link non diventa attivo, anche
      in qualunque ambiente; token scaduto o già usato rifiutato; un ID Telegram già collegato ad altri è conflitto.
- [ ] WhatsApp: challenge `DM-WA-…` valida 10 minuti, salvata come hash, nuova challenge che invalida la
      precedente; link `wa.me` con testo precompilato; il link si crea solo dopo l'inbound firmato.
- [ ] Webhook Telnyx: firma Ed25519 invalida respinta; evento duplicato = un solo effetto; echo e stati non
      avviano l'agente; il codice non arriva all'agente né ai log.
- [ ] Fuori dalla finestra di 24 ore si usano solo template; senza invio consentito la decisione resta nella PWA.
- [ ] Disconnessione di un canale: nessuna perdita di account, storico o altri canali.
- [ ] `server/services/telegram-link.js` e `whatsapp-link.js` persistono su DB e superano i test di
      concorrenza (doppia generazione, doppio clic, duplicati).
- [ ] Cambiando `AGENT_NAME` e `BRAND_SERVICE_NAME`, i messaggi del bot, i template WA e il copy cambiano senza
      rebuild del FE.
